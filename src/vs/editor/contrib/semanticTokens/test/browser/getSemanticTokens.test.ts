/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { canceled } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { LanguageFeatureRegistry } from '../../../../common/languageFeatureRegistry.js';
import { DocumentSemanticTokensProvider, ProviderResult, SemanticTokens, SemanticTokensEdits, SemanticTokensLegend } from '../../../../common/languages.js';
import { ITextModel } from '../../../../common/model.js';
import { getDocumentSemanticTokens } from '../../common/getSemanticTokens.js';
import { createTextModel } from '../../../../test/common/testTextModel.js';

suite('getSemanticTokens', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('issue #136540: semantic highlighting flickers', async () => {
		const disposables = new DisposableStore();
		const registry = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
		const provider = new class implements DocumentSemanticTokensProvider {
			getLegend(): SemanticTokensLegend {
				return { tokenTypes: ['test'], tokenModifiers: [] };
			}
			provideDocumentSemanticTokens(model: ITextModel, lastResultId: string | null, token: CancellationToken): ProviderResult<SemanticTokens | SemanticTokensEdits> {
				throw canceled();
			}
			releaseDocumentSemanticTokens(resultId: string | undefined): void {
			}
		};

		disposables.add(registry.register('testLang', provider));

		const textModel = disposables.add(createTextModel('example', 'testLang'));

		await getDocumentSemanticTokens(registry, textModel, null, null, CancellationToken.None).then((res) => {
			assert.fail();
		}, (err) => {
			assert.ok(!!err);
		});

		disposables.dispose();
	});

	suite('several providers', () => {

		async function run(results: readonly (string | Error)[]) {
			const registry = new LanguageFeatureRegistry<DocumentSemanticTokensProvider>();
			const released: string[] = [];
			// the last registered provider comes first
			for (const result of [...results].reverse()) {
				store.add(registry.register('testLang', {
					getLegend: () => ({ tokenTypes: ['test'], tokenModifiers: [] }),
					provideDocumentSemanticTokens: () => {
						if (typeof result !== 'string') {
							throw result;
						}
						return { resultId: result, data: new Uint32Array(5) };
					},
					// result ids are only unique per provider
					releaseDocumentSemanticTokens: resultId => {
						released.push(`${result}:${resultId}`);
						throw canceled(); // a failing release must not change the result
					}
				}));
			}
			const textModel = store.add(createTextModel('example', 'testLang'));
			let returned: string | undefined;
			try {
				returned = (await getDocumentSemanticTokens(registry, textModel, null, null, CancellationToken.None))?.tokens?.resultId;
			} catch (error) {
				returned = error.message;
			}
			return { returned, released };
		}

		test('releases the tokens which are not returned', async () => {
			assert.deepStrictEqual(await run(['a', 'b', 'c']), { returned: 'a', released: ['b:b', 'c:c'] });
		});

		test('releases all tokens when the first provider fails', async () => {
			assert.deepStrictEqual(await run([new Error('failed'), 'b']), { returned: 'failed', released: ['b:b'] });
		});
	});

});
