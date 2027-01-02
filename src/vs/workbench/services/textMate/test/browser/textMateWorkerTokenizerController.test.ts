/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { constObservable } from '../../../../../base/common/observable.js';
import type { Proxied } from '../../../../../base/common/worker/webWorker.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { LanguageIdCodec } from '../../../../../editor/common/services/languagesRegistry.js';
import { ContiguousMultilineTokensBuilder } from '../../../../../editor/common/tokens/contiguousMultilineTokensBuilder.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TextMateWorkerTokenizerController } from '../../browser/backgroundTokenization/textMateWorkerTokenizerController.js';
import type { TextMateTokenizationWorker } from '../../browser/backgroundTokenization/worker/textMateTokenizationWorker.worker.js';

suite('TextMateWorkerTokenizerController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('rebases tokens and states independently across repeated replies and partial acknowledgements', async () => {
		const model = store.add(createTextModel('a\r\nb\r\nc\r\nd\r\ne\r\nf'));
		const worker = upcastPartial<Proxied<TextMateTokenizationWorker>>({
			$acceptNewModel: async () => { },
			$acceptModelChanged: async () => { },
			$acceptMaxTokenizationLineLength: async () => { },
			$acceptRemovedModel: async () => { },
		});
		const states: number[] = [];
		let tokens: number[] = [];
		const controller = store.add(new TextMateWorkerTokenizerController(model, worker, new LanguageIdCodec(), {
			setEndState: line => states.push(line),
			setTokens: blocks => { tokens = blocks.flatMap(block => block.getLineRange().mapToLineArray(line => line)); },
			setFontInfo: () => { },
			backgroundTokenizationFinished: () => { },
		}, new TestConfigurationService(), constObservable(20000)));

		const initial = model.getVersionId();
		model.applyEdits([
			{ range: new Range(2, 2, 2, 2), text: '\r\nx' },
			{ range: new Range(5, 2, 5, 2), text: '\r\ny' },
		]);
		const afterInsertions = model.getVersionId();
		model.applyEdits([{ range: new Range(3, 1, 4, 1), text: '' }]);

		async function reply(version: number, lineCount: number, expected: number[]) {
			const builder = new ContiguousMultilineTokensBuilder();
			for (let line = 1; line <= lineCount; line++) {
				builder.add(line, new Uint32Array([1, 0]));
			}
			const stateDeltas = Array.from({ length: lineCount }, () => ({ pops: 0, newFrames: [] }));
			await controller.setTokensAndStates(controller.controllerId, version, builder.serialize(), [], [{ startLineNumber: 1, stateDeltas }]);
			assert.deepStrictEqual(tokens, expected);
			assert.deepStrictEqual(states, expected);
			states.length = 0;
		}

		await reply(initial, 6, [1, 4, 7]);
		await reply(initial, 6, [1, 4, 7]);
		await reply(afterInsertions, 8, [1, 2, 4, 5, 6, 7]);
		await reply(model.getVersionId(), 7, [1, 2, 3, 4, 5, 6, 7]);
	});
});
