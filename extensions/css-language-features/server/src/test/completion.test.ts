/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { suite, test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { URI } from 'vscode-uri';
import { WorkspaceFolder } from 'vscode-languageserver';
import { CompletionList, getCSSLanguageService, getSCSSLanguageService, LanguageServiceOptions, TextDocument, TextEdit } from 'vscode-css-languageservice';
import { getNodeFSRequestService } from '../node/nodeFs.js';
import { getDocumentContext } from '../utils/documentContext.js';
import { fetchDataProviders } from '../customData.js';

export interface ItemDescription {
	label: string;
	resultText?: string;
}

suite('Completions', () => {

	test('replaces and restores built-in completions as custom data providers change', async () => {
		const datasets: Record<string, string> = {
			extra: JSON.stringify({ version: 1.1, properties: [{ name: 'extra-property' }] }),
			replacement: JSON.stringify({ version: 1.1, useDefaultDataProvider: false, properties: [{ name: 'platform-property' }] }),
			broken: JSON.stringify({ version: 1.1, useDefaultDataProvider: false, properties: [null] }),
		};
		const requestService = {
			async getContent(path: string) {
				if (!(path in datasets)) {
					throw new Error('Missing custom data');
				}
				return datasets[path];
			},
		};
		const languageService = getCSSLanguageService();
		const document = TextDocument.create('file:///test.css', 'css', 0, 'a { }');
		const completions = async (paths: string[]) => {
			const { providers, useDefaultDataProvider } = await fetchDataProviders(paths, requestService);
			languageService.setDataProviders(useDefaultDataProvider, providers);
			const labels = languageService.doComplete(document, document.positionAt(4), languageService.parseStylesheet(document)).items.map(item => item.label);
			return ['color', 'extra-property', 'platform-property'].map(label => labels.includes(label));
		};

		assert.deepStrictEqual([
			await completions(['extra']),
			await completions(['extra', 'replacement']),
			await completions(['extra', 'broken', 'missing']),
		], [
			[true, true, false],
			[false, true, true],
			[true, true, false],
		]);
	});

	const assertCompletion = function (completions: CompletionList, expected: ItemDescription, document: TextDocument, _offset: number) {
		const matches = completions.items.filter(completion => {
			return completion.label === expected.label;
		});

		assert.strictEqual(matches.length, 1, `${expected.label} should only existing once: Actual: ${completions.items.map(c => c.label).join(', ')}`);
		const match = matches[0];
		if (expected.resultText && TextEdit.is(match.textEdit)) {
			assert.strictEqual(TextDocument.applyEdits(document, [match.textEdit]), expected.resultText);
		}
	};

	async function assertCompletions(value: string, expected: { count?: number; items?: ItemDescription[] }, testUri: string, workspaceFolders?: WorkspaceFolder[], lang: string = 'css'): Promise<any> {
		const offset = value.indexOf('|');
		value = value.substr(0, offset) + value.substr(offset + 1);

		const document = TextDocument.create(testUri, lang, 0, value);
		const position = document.positionAt(offset);

		if (!workspaceFolders) {
			workspaceFolders = [{ name: 'x', uri: testUri.substr(0, testUri.lastIndexOf('/')) }];
		}

		const lsOptions: LanguageServiceOptions = { fileSystemProvider: getNodeFSRequestService() };
		const cssLanguageService = lang === 'scss' ? getSCSSLanguageService(lsOptions) : getCSSLanguageService(lsOptions);

		const context = getDocumentContext(testUri, workspaceFolders);
		const stylesheet = cssLanguageService.parseStylesheet(document);
		const list = await cssLanguageService.doComplete2(document, position, stylesheet, context);

		if (expected.count) {
			assert.strictEqual(list.items.length, expected.count);
		}
		if (expected.items) {
			for (const item of expected.items) {
				assertCompletion(list, item, document, offset);
			}
		}
	}

	test('CSS url() Path completion', async function () {
		const testUri = URI.file(path.resolve(import.meta.dirname, '../../test/pathCompletionFixtures/about/about.css')).toString(true);
		const folders = [{ name: 'x', uri: URI.file(path.resolve(import.meta.dirname, '../../test')).toString(true) }];

		await assertCompletions('html { background-image: url("./|")', {
			items: [
				{ label: 'about.html', resultText: 'html { background-image: url("./about.html")' }
			]
		}, testUri, folders);

		await assertCompletions(`html { background-image: url('../|')`, {
			items: [
				{ label: 'about/', resultText: `html { background-image: url('../about/')` },
				{ label: 'index.html', resultText: `html { background-image: url('../index.html')` },
				{ label: 'src/', resultText: `html { background-image: url('../src/')` }
			]
		}, testUri, folders);

		await assertCompletions(`html { background-image: url('../src/a|')`, {
			items: [
				{ label: 'feature.js', resultText: `html { background-image: url('../src/feature.js')` },
				{ label: 'data/', resultText: `html { background-image: url('../src/data/')` },
				{ label: 'test.js', resultText: `html { background-image: url('../src/test.js')` }
			]
		}, testUri, folders);

		await assertCompletions(`html { background-image: url('../src/data/f|.asar')`, {
			items: [
				{ label: 'foo.asar', resultText: `html { background-image: url('../src/data/foo.asar')` }
			]
		}, testUri, folders);

		await assertCompletions(`html { background-image: url('|')`, {
			items: [
				{ label: 'about.html', resultText: `html { background-image: url('about.html')` },
			]
		}, testUri, folders);

		await assertCompletions(`html { background-image: url('/|')`, {
			items: [
				{ label: 'pathCompletionFixtures/', resultText: `html { background-image: url('/pathCompletionFixtures/')` }
			]
		}, testUri, folders);

		await assertCompletions(`html { background-image: url('/pathCompletionFixtures/|')`, {
			items: [
				{ label: 'about/', resultText: `html { background-image: url('/pathCompletionFixtures/about/')` },
				{ label: 'index.html', resultText: `html { background-image: url('/pathCompletionFixtures/index.html')` },
				{ label: 'src/', resultText: `html { background-image: url('/pathCompletionFixtures/src/')` }
			]
		}, testUri, folders);

		await assertCompletions(`html { background-image: url("/|")`, {
			items: [
				{ label: 'pathCompletionFixtures/', resultText: `html { background-image: url("/pathCompletionFixtures/")` }
			]
		}, testUri, folders);
	});

	test('CSS url() Path Completion - Unquoted url', async function () {
		const testUri = URI.file(path.resolve(import.meta.dirname, '../../test/pathCompletionFixtures/about/about.css')).toString(true);
		const folders = [{ name: 'x', uri: URI.file(path.resolve(import.meta.dirname, '../../test')).toString(true) }];

		await assertCompletions('html { background-image: url(./|)', {
			items: [
				{ label: 'about.html', resultText: 'html { background-image: url(./about.html)' }
			]
		}, testUri, folders);

		await assertCompletions('html { background-image: url(./a|)', {
			items: [
				{ label: 'about.html', resultText: 'html { background-image: url(./about.html)' }
			]
		}, testUri, folders);

		await assertCompletions('html { background-image: url(../|src/)', {
			items: [
				{ label: 'about/', resultText: 'html { background-image: url(../about/)' }
			]
		}, testUri, folders);

		await assertCompletions('html { background-image: url(../s|rc/)', {
			items: [
				{ label: 'about/', resultText: 'html { background-image: url(../about/)' }
			]
		}, testUri, folders);
	});

	test('CSS @import Path completion', async function () {
		const testUri = URI.file(path.resolve(import.meta.dirname, '../../test/pathCompletionFixtures/about/about.css')).toString(true);
		const folders = [{ name: 'x', uri: URI.file(path.resolve(import.meta.dirname, '../../test')).toString(true) }];

		await assertCompletions(`@import './|'`, {
			items: [
				{ label: 'about.html', resultText: `@import './about.html'` },
			]
		}, testUri, folders);

		await assertCompletions(`@import '../|'`, {
			items: [
				{ label: 'about/', resultText: `@import '../about/'` },
				{ label: 'scss/', resultText: `@import '../scss/'` },
				{ label: 'index.html', resultText: `@import '../index.html'` },
				{ label: 'src/', resultText: `@import '../src/'` }
			]
		}, testUri, folders);
	});

	/**
	 * For SCSS, `@import 'foo';` can be used for importing partial file `_foo.scss`
	 */
	test('SCSS @import Path completion', async function () {
		const testCSSUri = URI.file(path.resolve(import.meta.dirname, '../../test/pathCompletionFixtures/about/about.css')).toString(true);
		const folders = [{ name: 'x', uri: URI.file(path.resolve(import.meta.dirname, '../../test')).toString(true) }];

		/**
		 * We are in a CSS file, so no special treatment for SCSS partial files
		*/
		await assertCompletions(`@import '../scss/|'`, {
			items: [
				{ label: 'main.scss', resultText: `@import '../scss/main.scss'` },
				{ label: '_foo.scss', resultText: `@import '../scss/_foo.scss'` }
			]
		}, testCSSUri, folders);

		const testSCSSUri = URI.file(path.resolve(import.meta.dirname, '../../test/pathCompletionFixtures/scss/main.scss')).toString(true);
		await assertCompletions(`@import './|'`, {
			items: [
				{ label: '_foo.scss', resultText: `@import './foo'` }
			]
		}, testSCSSUri, folders, 'scss');
	});

	test('Completion should ignore files/folders starting with dot', async function () {
		const testUri = URI.file(path.resolve(import.meta.dirname, '../../test/pathCompletionFixtures/about/about.css')).toString(true);
		const folders = [{ name: 'x', uri: URI.file(path.resolve(import.meta.dirname, '../../test')).toString(true) }];

		await assertCompletions('html { background-image: url("../|")', {
			count: 4
		}, testUri, folders);

	});
});
