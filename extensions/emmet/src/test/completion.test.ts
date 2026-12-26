/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { CancellationTokenSource, CompletionTriggerKind, Selection } from 'vscode';
import { DefaultCompletionItemProvider } from '../defaultCompletionProvider';
import { closeAllEditors, withRandomFileEditor } from './testUtils';

const completionProvider = new DefaultCompletionItemProvider();

suite('Tests for completion in CSS embedded in HTML', () => {
	teardown(closeAllEditors);

	test('style attribute & attribute value in html', async () => {
		await testCompletionProvider('html', '<div style="|"', [{ label: 'padding: ;' }]);
		await testCompletionProvider('html', `<div style='|'`, [{ label: 'padding: ;' }]);
		await testCompletionProvider('html', `<div style='p|'`, [{ label: 'padding: ;' }]);
		await testCompletionProvider('html', `<div style='color: #0|'`, [{ label: '#000000' }]);
	});

	// https://github.com/microsoft/vscode/issues/79766
	test('microsoft/vscode#79766, correct region determination', async () => {
		await testCompletionProvider('html', `<div style="color: #000">di|</div>`, [
			{ label: 'div', documentation: `<div>|</div>` }
		]);
	});

	// https://github.com/microsoft/vscode/issues/86941
	test('microsoft/vscode#86941, widows should be completed after width', async () => {
		await testCompletionProvider('css', `.foo { wi| }`, [
			{ label: 'width: ;', documentation: `width: |;` }
		]);
		await testCompletionProvider('css', `.foo { wid| }`, [
			{ label: 'width: ;', documentation: `width: |;` }
		]);
		try {
			await testCompletionProvider('css', `.foo { wi| }`, [
				{ label: 'widows: ;', documentation: `widows: |;` }
			]);
		} catch (e) {
			assert.strictEqual(e.message, `Didn't find completion item with label widows: ;`);
		}
		try {
			await testCompletionProvider('css', `.foo { wid| }`, [
				{ label: 'widows: ;', documentation: `widows: |;` }
			]);
		} catch (e) {
			assert.strictEqual(e.message, `Didn't find completion item with label widows: ;`);
		}
		await testCompletionProvider('css', `.foo { wido| }`, [
			{ label: 'widows: ;', documentation: `widows: |;` }
		]);
	});

	// https://github.com/microsoft/vscode/issues/117020
	test('microsoft/vscode#117020, ! at end of abbreviation should have completion', async () => {
		await testCompletionProvider('css', `.foo { bdbn!| }`, [
			{ label: 'border-bottom: none !important;', documentation: `border-bottom: none !important;` }
		]);
	});

	// https://github.com/microsoft/vscode/issues/138461
	test('microsoft/vscode#138461, JSX array noise', async () => {
		await testCompletionProvider('jsx', 'a[i]', undefined);
		await testCompletionProvider('jsx', 'Component[a b]', undefined);
		await testCompletionProvider('jsx', '[a, b]', undefined);
		await testCompletionProvider('jsx', '[a=b]', [
			{ label: '<div a="b"></div>', documentation: '<div a="b">|</div>' }
		]);
	});

	// https://github.com/microsoft/vscode-emmet-helper/pull/90
	test('microsoft/vscode-emmet-helper#90', async () => {
		await testCompletionProvider('html', 'dialog', [
			{ label: '<dialog></dialog>', documentation: '<dialog>|</dialog>' }
		]);
	});
});

suite('Emmet completions in JSX and TSX', () => {
	teardown(closeAllEditors);

	const excludedContexts = [
		{ context: 'a multiline named import list', extension: 'tsx', contents: `import {\n    i|\n} from '#utils/match.ts';` },
		{ context: 'a single-line named import list', extension: 'jsx', contents: `import { i| } from './utils';` },
		{ context: 'an unfinished named import list', extension: 'tsx', contents: `import { match, i|` },
		{ context: 'an alias after a default import', extension: 'jsx', contents: `import utils, { isMobileViewport as i| } from './utils';` },
		{ context: 'a type-only named import', extension: 'tsx', contents: `import type { i| } from './types';` },
		{ context: 'a named import after a type and a comment', extension: 'tsx', contents: `import { type Match, /* shared */ i| } from './utils';` },
		{ context: 'a named import with delimiters in comments', extension: 'tsx', contents: `import /* ; */ { /* } */ i| } from './utils';` },
		{ context: 'a named import after a quoted name', extension: 'jsx', contents: `import { '}' as brace,\n i| } from './utils';` },
		{ context: 'a parenthesized require function', extension: 'tsx', contents: `(require)('./space|` },
		{ context: 'an optional require call', extension: 'tsx', contents: `require?.('./space|` },
		{ context: 'an optional call on a parenthesized require function', extension: 'tsx', contents: `(require)?.('./space|` },
		{ context: 'a generic arrow with a comparison in a default parameter', extension: 'tsx', contents: `const load = <T extends string>(s: T, short = s.length < 5) => import('./space|` },
		{ context: 'the body of a constrained generic arrow', extension: 'tsx', contents: `const load = <T extends object>(arg: T) => import('./space|` },
		{ context: 'a default value in a constrained generic arrow', extension: 'tsx', contents: `const load = <T extends object>(arg: T, mod = import('./space|` },
		{ context: 'an unfinished parameter list after a default call', extension: 'tsx', contents: `const load = <T extends object>(arg: T, key = getKey(arg), mod = import('./space|` },
		{ context: 'a parameter after a JSX default containing a parenthesis', extension: 'tsx', contents: `const load = <T extends object>(label = <div>)</div>, mod = import('./space|` },
		{ context: 'a generic arrow with a function parameter and a comment', extension: 'tsx', contents: `const load = <T extends object>(fn: () => T = create()) /* lazy */ => import('./space|` },
		{ context: 'a generic arrow with a default type', extension: 'tsx', contents: `const load = <T = string>(arg: T, mod = import('./space|` },
		{ context: 'a commented parameter list after a nested constraint', extension: 'tsx', contents: `const load = <T extends Record<string, "a>b">> /* shared */ (arg: T, mod = import('./space|` },
		{ context: 'a generic arrow inside JSX', extension: 'tsx', contents: `const view = <div>{(<T,>(arg: T) => import('./space|` },
		{ context: 'the return type of a constrained generic arrow', extension: 'tsx', contents: `const load = <T extends object>(arg: T): typeof import('./space|` },
		{ context: 'a named import', extension: 'tsx', contents: `import { Space } from '#components/space|` },
		{ context: 'a path with a closing quote', extension: 'tsx', contents: `import { Space } from '#components/space|';` },
		{ context: 'a multiline re-export', extension: 'tsx', contents: `export {\n  Space\n} from // shared\n  './space|` },
		{ context: 'a side-effect import', extension: 'jsx', contents: `import "./styles|` },
		{ context: 'a dynamic import', extension: 'tsx', contents: `const module = import('./space|` },
		{ context: 'a require call', extension: 'jsx', contents: `const Space = require("./space|` },
		{ context: 'a parenthesized import argument', extension: 'tsx', contents: `import(('./space|` },
		{ context: 'a parenthesized require argument', extension: 'jsx', contents: `require(('./space|` },
		{ context: 'a path continued across an LF', extension: 'jsx', contents: `require("./foo\\\ndiv.card|` },
		{ context: 'a path continued across a CRLF', extension: 'jsx', contents: `require("./foo\\\r\ndiv.card|` },
		{ context: 'a JSX expression', extension: 'tsx', contents: `const view = <div>{require('./space|` },
		{ context: 'a lazy import', extension: 'tsx', contents: `const load = () => import('./space|` },
		{ context: 'an import after a generic', extension: 'tsx', contents: `const ids = new Set<string>();\nconst load = import('./space|` },
		{ context: 'a dynamic import with a bundler comment', extension: 'tsx', contents: `import(/* webpackChunkName: "home" */ './Home|` },
		{ context: 'an import with a comment after from', extension: 'tsx', contents: `import { Space } from /* shared */ '#components/space|` },
		{ context: 'an import list with an apostrophe in a comment', extension: 'tsx', contents: `import { /* it's shared */ Space } from './space|` },
		{ context: 'a side-effect import after a triple-slash directive', extension: 'tsx', contents: `/// <reference path="./globals.d.ts" />\nimport './space|` },
		{ context: 'a named import after a triple-slash directive', extension: 'tsx', contents: `/// <reference path="./globals.d.ts" />\nimport { Space } from './space|` },
		{ context: 'an import inside a template substitution', extension: 'tsx', contents: 'const text = `result: ${import("./space|' },
		{ context: 'nested templates in JSX', extension: 'tsx', contents: 'const view = <div>{`outer ${`inner ${load("}", import("./space|' },
		{ context: 'an import after a generic JSX component', extension: 'tsx', contents: `const list = <List<Item> />;\nconst load = import('./space|` },
		{ context: 'an import after a long template', extension: 'tsx', contents: 'const text = `' + 'x'.repeat(500) + '`;\nimport "./space|' },
		{ context: 'an import after a long JSX element', extension: 'tsx', contents: `const view = <div>${'x'.repeat(500)}</div>;\nimport './space|` },
		{ context: 'a generic arrow function', extension: 'tsx', contents: `const load = <T,>(arg: T) => import('./space|` },
		{ context: 'an import passed to a generic function', extension: 'tsx', contents: `wrap<unknown>(import('./space|` },
		{ context: 'a JSX expression after an apostrophe', extension: 'tsx', contents: `const view = <div>What's here? {require('./space|` },
		{ context: 'an import after a regex containing an apostrophe', extension: 'tsx', contents: `const re = /'/; const load = import('./space|` },
		{ context: 'a require call after an escaped quote', extension: 'jsx', contents: String.raw`const text = 'it\'s'; require('./space|` },
		{ context: 'a typeof import query', extension: 'tsx', contents: `let editor: typeof import('./editor|` }
	];

	for (const { context, extension, contents } of excludedContexts) {
		test(`microsoft/vscode#333403, no Emmet completions in ${context}`, async () => {
			await testCompletionProvider(extension, contents, undefined);
		});
	}

	const abbreviationCases = [
		{ context: 'a completed named import', contents: `import { match } from './utils'; const view = <div>span</div>`, abbreviation: 'span' },
		{ context: 'import before a JSX expression', contents: `const view = <div>import{ span }</div>`, abbreviation: 'span' },
		{ context: 'a property named import', contents: `const obj = { import: { span } };`, abbreviation: 'span' },
		{ context: 'a class field named import', contents: `class C { import\nstatic { span } }`, abbreviation: 'span' },
		{ context: 'import text in a string', contents: `const text = 'import { span`, abbreviation: 'span' },
		{ context: 'a method named require', contents: `obj.require('div.card` },
		{ context: 'a method named import', contents: `obj?.import('div.card` },
		{ context: 'a closed import', contents: `import './space'; const view = <div>div.card</div>` },
		{ context: 'a path ending in import', contents: `import './import'; const view = <div>div.card</div>` },
		{ context: 'a path ending in from', contents: `import './from'; const view = <div>div.card</div>` },
		{ context: 'an import in a string', contents: `const text = "import 'sample"; const view = <div>div.card</div>` },
		{ context: 'import in JSX text', contents: `const view = <div>import 'div.card</div>` },
		{ context: 'import in multiline JSX text', contents: `const view = <div>\n  import 'div.card</div>` },
		{ context: 'import in long JSX text', contents: `const view = <div>${'x'.repeat(500)}\nimport 'div.card</div>` },
		{ context: 'a JSX opening tag at the end of a long line', contents: `${' '.repeat(500)}const view = <div>\nimport 'div.card</div>` },
		{ context: 'require in JSX text', contents: `const view = <div>require('div.card</div>` },
		{ context: 'a JSX child expression', contents: `const view = <div>{name} require('div.card</div>` },
		{ context: 'a generic arrow returning JSX', contents: `const view = <T,>(arg: T) => <div>import 'div.card</div>` },
		{ context: 'a generic arrow in a JSX child expression', contents: `const view = <div>{(<T,>(arg: T) => arg)(name)}import 'div.card</div>` },
		{ context: 'a generic arrow in a JSX attribute', contents: `const view = <div title={(<T,>(arg: T) => arg)(name)}>import 'div.card</div>` },
		{ context: 'a generic arrow in a template substitution', contents: 'const text = `${(<T,>(arg: T) => arg)(name)}import "div.card`' },
		{ context: 'a JSX tag with boolean attributes', contents: `const view = <div extends hidden>import 'div.card</div>` },
		{ context: 'parenthesized JSX text after boolean attributes', contents: `const view = <div extends hidden>(note) import 'div.card</div>` },
		{ context: 'a comma in parenthesized JSX text', contents: `const view = <div extends hidden>(note, value) import 'div.card</div>` },
		{ context: 'a colon in parenthesized JSX text', contents: `const view = <div extends hidden>(note: text) import 'div.card</div>` },
		{ context: 'a colon following parenthesized JSX text', contents: `const view = <div extends hidden>(note, value): import 'div.card</div>` },
		{ context: 'a generic component in a JSX child expression', contents: `const view = <div>{<List<Record<string, Item>> />}import 'div.card</div>` },
		{ context: 'a semicolon in JSX text', contents: `const view = <div>Example; import 'div.card</div>` },
		{ context: 'a JSX expression followed by a newline', contents: `const view = <div>{name}\nimport 'div.card</div>` },
		{ context: 'a JSX comment', contents: `const view = <div>{/* import 'sample */}\nrequire('div.card</div>` },
		{ context: 'a template substitution in JSX', contents: 'const view = <div>{`hello ${name}`}\nimport "div.card</div>' },
		{ context: 'import in a JSX attribute', contents: `const view = <div title="import 'sample">div.card</div>` },
		{ context: 'require in a JSX attribute', contents: `const view = <div title="require('sample">div.card</div>` }
	];

	for (const { context, contents, abbreviation = 'div.card' } of abbreviationCases) {
		test(`microsoft/vscode#333403, Emmet abbreviations still work after ${context}`, async () => {
			await withRandomFileEditor(contents, 'tsx', async (_editor, document) => {
				const position = document.positionAt(contents.indexOf(abbreviation) + abbreviation.length);
				const source = new CancellationTokenSource();
				try {
					const result = await completionProvider.provideCompletionItems(document, position, source.token, {
						triggerKind: CompletionTriggerKind.Invoke,
						triggerCharacter: undefined
					});
					assert.ok(result?.items.some(item => item.label === abbreviation));
				} finally {
					source.dispose();
				}
			});
		});
	}
});

interface TestCompletionItem {
	label: string;

	documentation?: string;
}

function testCompletionProvider(fileExtension: string, contents: string, expectedItems: TestCompletionItem[] | undefined): Thenable<boolean> {
	const cursorPos = contents.indexOf('|');
	const slicedContents = contents.slice(0, cursorPos) + contents.slice(cursorPos + 1);

	return withRandomFileEditor(slicedContents, fileExtension, async (editor, _doc) => {
		const selection = new Selection(editor.document.positionAt(cursorPos), editor.document.positionAt(cursorPos));
		editor.selection = selection;
		const cancelSrc = new CancellationTokenSource();
		const completionPromise = completionProvider.provideCompletionItems(
			editor.document,
			editor.selection.active,
			cancelSrc.token,
			{ triggerKind: CompletionTriggerKind.Invoke, triggerCharacter: undefined }
		);
		if (!completionPromise) {
			return Promise.resolve();
		}

		const completionList = await completionPromise;
		if (!completionList || !completionList.items || !completionList.items.length) {
			if (completionList === undefined) {
				assert.strictEqual(expectedItems, completionList);
			}
			return Promise.resolve();
		}

		assert.strictEqual(expectedItems === undefined, false);
		expectedItems!.forEach(eItem => {
			const matches = completionList.items.filter(i => i.label === eItem.label);
			const match = matches && matches.length > 0 ? matches[0] : undefined;
			assert.ok(match, `Didn't find completion item with label ${eItem.label}`);

			if (match) {
				assert.strictEqual(match.detail, 'Emmet Abbreviation', `Match needs to come from Emmet`);

				if (eItem.documentation) {
					assert.strictEqual(match.documentation, eItem.documentation, `Emmet completion Documentation doesn't match`);
				}
			}
		});

		return Promise.resolve();
	});
}
