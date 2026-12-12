/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { resolveLanguageId } from '../../../../browser/parts/editor/editorStatus.js';

suite('Editor status', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('resolves language mode arguments by identifier before alias', () => {
		const languageService: Pick<ILanguageService, 'isRegisteredLanguageId' | 'getLanguageIdByLanguageName'> = {
			isRegisteredLanguageId: languageId => languageId === 'Yaml' || languageId === 'markdown',
			getLanguageIdByLanguageName: languageName => languageName.toLowerCase() === 'yaml' ? 'yaml' : languageName.toLowerCase() === 'markdown' ? 'markdown' : null
		};

		assert.deepStrictEqual([
			resolveLanguageId('Yaml', languageService),
			resolveLanguageId('Markdown', languageService),
			resolveLanguageId('unknown', languageService)
		], ['Yaml', 'markdown', 'unknown']);
	});
});
