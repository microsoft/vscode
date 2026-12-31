/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { Range } from '../../../../common/core/range.js';
import { ILanguageFeaturesService } from '../../../../common/services/languageFeatures.js';
import { withAsyncTestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { LinkDetector } from '../../browser/links.js';

suite('LinkDetector', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the links of overlapping computations', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, () => withAsyncTestCodeEditor('link text', {}, async (editor, viewModel, instantiationService) => {
			const disposables = new DisposableStore();
			let created = 0;
			let disposed = 0;
			disposables.add(instantiationService.get(ILanguageFeaturesService).linkProvider.register('*', {
				provideLinks: async () => {
					created++;
					// slower than the delay before the links are computed again
					await timeout(6000);
					return { links: [{ range: new Range(1, 1, 1, 5), url: 'https://example.com' }], dispose: () => { disposed++; } };
				}
			}));
			disposables.add(instantiationService.createInstance(LinkDetector, editor));
			await timeout(100);
			viewModel.type('a');
			await timeout(2000);
			// starts a third computation, which must still be able to cancel the second one
			viewModel.type('b');
			await timeout(2000);
			assert.deepStrictEqual({ created, disposed }, { created: 3, disposed: 0 });

			await timeout(10000);
			assert.deepStrictEqual({ created, disposed }, { created: 3, disposed: 2 });
			assert.strictEqual(editor.getModel().getAllDecorations().filter(decoration => decoration.options.description === 'detected-link').length, 1);

			disposables.dispose();
			assert.deepStrictEqual({ created, disposed }, { created: 3, disposed: 3 });
		}));
	});
});
