/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { importAMDNodeModule } from '../../../../../amdX.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { LanguageId, TokenMetadata } from '../../../../../editor/common/encodedTokenAttributes.js';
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
			embeddedLanguages: { 'meta.embedded.number': <LanguageId>42 },
			tokenTypes: {},
			balancedBracketSelectors: [],
			unbalancedBracketSelectors: [],
		};
	}

	/**
	 * Tokenizes `name 1` with each language in turn, and returns the language id of each token.
	 * The grammars embed the language with id 42 for numbers.
	 */
	async function getLanguageIdsOfTokens(languages: { languageId: string; encodedLanguageId: number; scopeName: string }[]): Promise<Record<string, number[]>> {
		const vscodeTextmate = await importAMDNodeModule<typeof import('vscode-textmate')>('vscode-textmate', 'release/main.js');
		const factory = store.add(new TMGrammarFactory({
			logTrace: () => { },
			logError: () => { },
			readFile: async resource => JSON.stringify({
				scopeName: resource.path.substring('/grammars/'.length, resource.path.length - '.json'.length),
				patterns: [
					{ match: '[a-z]+', name: 'keyword' },
					{ match: '[0-9]+', name: 'meta.embedded.number' },
				]
			}),
		}, languages.map(l => createGrammarDefinition(l.languageId, l.scopeName)), vscodeTextmate, Promise.resolve(regExpOnigLib)));

		const result: Record<string, number[]> = {};
		for (const { languageId, encodedLanguageId } of languages) {
			const { grammar } = await factory.createGrammar(languageId, encodedLanguageId);
			const tokens = grammar!.tokenizeLine2('name 1', null).tokens;
			result[languageId] = [];
			for (let i = 1; i < tokens.length; i += 2) {
				result[languageId].push(TokenMetadata.getLanguageId(tokens[i]));
			}
		}
		return result;
	}

	test('languages sharing a scope name each get their own language id in tokens (#298730)', async () => {
		const result = await getLanguageIdsOfTokens([
			{ languageId: 'properties', encodedLanguageId: 7, scopeName: 'source.ini' },
			{ languageId: 'ini', encodedLanguageId: 8, scopeName: 'source.ini' },
			{ languageId: 'json', encodedLanguageId: 9, scopeName: 'source.json' },
		]);
		assert.deepStrictEqual(result, {
			properties: [7, 42],
			ini: [8, 42],
			json: [9, 42],
		});
	});

	test('embedded language tokens keep their language id when it equals the id of the language that loaded the shared grammar (#298730)', async () => {
		const result = await getLanguageIdsOfTokens([
			{ languageId: 'properties', encodedLanguageId: 42, scopeName: 'source.ini' },
			{ languageId: 'ini', encodedLanguageId: 8, scopeName: 'source.ini' },
		]);
		assert.deepStrictEqual(result, {
			properties: [42, 42],
			ini: [8, 42],
		});
	});
});
