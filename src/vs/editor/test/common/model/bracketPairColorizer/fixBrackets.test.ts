/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../common/languages/language.js';
import { ILanguageConfigurationService } from '../../../../common/languages/languageConfigurationRegistry.js';
import { fixBracketsInLine } from '../../../../common/model/bracketPairsTextModelPart/fixBrackets.js';
import { createModelServices, instantiateTextModel } from '../../testTextModel.js';

suite('fixBracketsInLine', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('issue #349372: colorized-only closers keep the previous repair behavior', () => {
		const disposables = store.add(new DisposableStore());
		const instantiationService = createModelServices(disposables);
		const languageService = instantiationService.get(ILanguageService);
		const languageConfigurationService = instantiationService.get(ILanguageConfigurationService);

		const languageId = 'angleColorizedLanguage';
		disposables.add(languageService.registerLanguage({ id: languageId }));
		disposables.add(languageConfigurationService.register(languageId, {
			brackets: [['{', '}'], ['[', ']'], ['(', ')']],
			colorizedBracketPairs: [['{', '}'], ['[', ']'], ['(', ')'], ['<', '>']],
		}));

		const testCases = [
			{ text: 'foo<(T>(arg)', expected: 'foo<(T)>(arg)' },
			{ text: 'foo(bar', expected: 'foo(bar)' },
		];

		const actual = testCases.map(testCase => {
			const model = disposables.add(instantiateTextModel(instantiationService, testCase.text, languageId));
			return fixBracketsInLine(model.tokenization.getLineTokens(1), languageConfigurationService);
		});
		assert.deepStrictEqual(actual, testCases.map(testCase => testCase.expected));
	});
});
