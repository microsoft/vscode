/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { ILanguageConfigurationService } from '../../../../common/languages/languageConfigurationRegistry.js';
import { ITextModel } from '../../../../common/model.js';
import { IEditorWorkerService } from '../../../../common/services/editorWorker.js';
import { SectionHeader } from '../../../../common/services/findSectionHeaders.js';
import { withAsyncTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { SectionHeaderDetector } from '../../browser/sectionHeaders.js';

suite('SectionHeaderDetector', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** The number of section headers before, directly after and some time after the change. */
	function countSectionHeaders(change: (model: ITextModel, languageConfigurationService: ILanguageConfigurationService) => void): Promise<number[]> {
		return runWithFakedTimers({}, async () => {
			const counts: number[] = [];
			await withAsyncTestCodeEditor('// MARK: one', {}, async (editor, _viewModel, instantiationService) => {
				const model = editor.getModel();
				const languageConfigurationService = instantiationService.get(ILanguageConfigurationService);
				for (const languageId of [model.getLanguageId(), 'other']) {
					store.add(languageConfigurationService.register(languageId, { comments: { lineComment: '//' } }));
				}
				const editorWorkerService = new class extends mock<IEditorWorkerService>() {
					override async findSectionHeaders(): Promise<SectionHeader[]> {
						return [{
							range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 13 },
							text: 'one',
							hasSeparatorLine: false,
							shouldBeInComments: false
						}];
					}
				};
				const count = () => counts.push(model.getAllDecorations().filter(decoration => decoration.options.description === 'section-header').length);

				store.add(new SectionHeaderDetector(editor, languageConfigurationService, editorWorkerService));
				await timeout(1000);
				count();
				change(model, languageConfigurationService);
				count();
				await timeout(1000);
				count();
			});
			return counts;
		});
	}

	test('replaces the section headers when the language changes', async () => {
		assert.deepStrictEqual(await countSectionHeaders(model => model.setLanguage('other')), [1, 0, 1]);
	});

	test('replaces the section headers when the language configuration changes', async () => {
		assert.deepStrictEqual(await countSectionHeaders((model, languageConfigurationService) => store.add(languageConfigurationService.register(model.getLanguageId(), {}))), [1, 0, 1]);
	});
});
