/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { importAMDNodeModule } from '../../../../../amdX.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TokenMetadata } from '../../../../../editor/common/encodedTokenAttributes.js';
import { TMGrammarFactory } from '../../common/TMGrammarFactory.js';
import { IValidGrammarDefinition } from '../../common/TMScopeRegistry.js';
import type { IOnigLib, IOnigMatch, OnigScanner, OnigString } from 'vscode-textmate';

/**
 * A minimal oniguruma replacement backed by JavaScript regular expressions,
 * good enough for the simple grammars used in these tests.
 */
const regExpOnigLib: IOnigLib = {
	createOnigScanner(sources: string[]): OnigScanner {
		const regExps = sources.map(source => new RegExp(source, 'g'));
		return {
			findNextMatchSync(string: string | OnigString, startPosition: number): IOnigMatch | null {
				const content = typeof string === 'string' ? string : string.content;
				let best: IOnigMatch | null = null;
				regExps.forEach((regExp, index) => {
					regExp.lastIndex = startPosition;
					const match = regExp.exec(content);
					if (match && (!best || match.index < best.captureIndices[0].start)) {
						best = { index, captureIndices: [{ start: match.index, end: match.index + match[0].length, length: match[0].length }] };
					}
				});
				return best;
			},
			dispose() { }
		};
	},
	createOnigString(content: string): OnigString {
		return { content, dispose() { } };
	}
};

suite('TMGrammarFactory', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createGrammarDefinition(language: string, scopeName: string): IValidGrammarDefinition {
		return {
			location: URI.file(`/grammars/${scopeName}.json`),
			language,
			scopeName,
			embeddedLanguages: {},
			tokenTypes: {},
			balancedBracketSelectors: [],
			unbalancedBracketSelectors: [],
		};
	}

	async function getLanguageIdOfTokens(languages: { languageId: string; encodedLanguageId: number; scopeName: string }[]): Promise<Record<string, number>> {
		const vscodeTextmate = await importAMDNodeModule<typeof import('vscode-textmate')>('vscode-textmate', 'release/main.js');
		const factory = store.add(new TMGrammarFactory({
			logTrace: () => { },
			logError: () => { },
			readFile: async resource => JSON.stringify({
				scopeName: resource.path.substring('/grammars/'.length, resource.path.length - '.json'.length),
				patterns: [{ match: '\\w+', name: 'keyword' }]
			}),
		}, languages.map(l => createGrammarDefinition(l.languageId, l.scopeName)), vscodeTextmate, Promise.resolve(regExpOnigLib)));

		const result: Record<string, number> = {};
		for (const { languageId, encodedLanguageId } of languages) {
			const { grammar } = await factory.createGrammar(languageId, encodedLanguageId);
			const tokens = grammar!.tokenizeLine2('name', null).tokens;
			result[languageId] = TokenMetadata.getLanguageId(tokens[1]);
		}
		return result;
	}

	test('languages sharing a scope name each get their own language id in tokens (#298730)', async () => {
		const result = await getLanguageIdOfTokens([
			{ languageId: 'properties', encodedLanguageId: 7, scopeName: 'source.ini' },
			{ languageId: 'ini', encodedLanguageId: 8, scopeName: 'source.ini' },
			{ languageId: 'json', encodedLanguageId: 9, scopeName: 'source.json' },
		]);
		assert.deepStrictEqual(result, {
			properties: 7,
			ini: 8,
			json: 9,
		});
	});
});
