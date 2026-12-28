/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageConfigurationService, LanguageConfigurationServiceChangeEvent, ResolvedLanguageConfiguration } from '../../../../common/languages/languageConfigurationRegistry.js';
import { IEditorWorkerService } from '../../../../common/services/editorWorker.js';
import { SectionHeader } from '../../../../common/services/findSectionHeaders.js';
import { withAsyncTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { SectionHeaderDetector } from '../../browser/sectionHeaders.js';

suite('SectionHeaderDetector', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function countAfterLanguageChanges(change: (setLanguage: (languageId: string) => void, fireConfigurationChange: () => void) => void): Promise<number[]> {
		return runWithFakedTimers({ useFakeTimers: true }, async () => {
			const counts: number[] = [];
			await withAsyncTestCodeEditor('// MARK: one\n// MARK: two', {}, async editor => {
				const model = editor.getModel()!;
				const onDidChange = store.add(new Emitter<LanguageConfigurationServiceChangeEvent>());
				const languageConfigurationService = new class extends mock<ILanguageConfigurationService>() {
					override readonly onDidChange = onDidChange.event;
					override getLanguageConfiguration(languageId: string) {
						return new ResolvedLanguageConfiguration(languageId, { comments: { lineComment: '//' } });
					}
				};
				const editorWorkerService = new class extends mock<IEditorWorkerService>() {
					override async findSectionHeaders(): Promise<SectionHeader[]> {
						return [1, 2].map(line => ({
							range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 13 },
							text: `header ${line}`,
							hasSeparatorLine: false,
							shouldBeInComments: false
						}));
					}
				};
				const countHeaders = () => model.getAllDecorations().filter(decoration => decoration.options.description === 'section-header').length;

				store.add(new SectionHeaderDetector(editor, languageConfigurationService, editorWorkerService));
				await timeout(1000);
				counts.push(countHeaders());
				for (let i = 0; i < 3; i++) {
					change(languageId => model.setLanguage(languageId), () => onDidChange.fire(new LanguageConfigurationServiceChangeEvent(undefined)));
					await timeout(1000);
					counts.push(countHeaders());
				}
			});
			return counts;
		});
	}

	test('replaces the section headers when the language changes', async () => {
		let i = 0;
		assert.deepStrictEqual(await countAfterLanguageChanges(setLanguage => setLanguage(`language${i++}`)), [2, 2, 2, 2]);
	});

	test('replaces the section headers when the language configuration changes', async () => {
		assert.deepStrictEqual(await countAfterLanguageChanges((_, fireConfigurationChange) => fireConfigurationChange()), [2, 2, 2, 2]);
	});
});
