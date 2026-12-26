/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { mock } from '../../../../../base/test/common/mock.js';
import { CoreEditingCommands } from '../../../../browser/coreCommands.js';
import { ICodeEditor } from '../../../../browser/editorBrowser.js';
import { Selection } from '../../../../common/core/selection.js';
import { Range } from '../../../../common/core/range.js';
import { Handler } from '../../../../common/editorCommon.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { SnippetController2 } from '../../browser/snippetController2.js';
import { createTestCodeEditor, ITestCodeEditor } from '../../../../test/browser/testCodeEditor.js';
import { createTextModel } from '../../../../test/common/testTextModel.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { EndOfLineSequence } from '../../../../common/model.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { testIWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';

suite('SnippetController2', function () {

	/** @deprecated */
	function assertSelections(editor: ICodeEditor, ...s: Selection[]) {
		for (const selection of editor.getSelections()!) {
			const actual = s.shift()!;
			assert.ok(selection.equalsSelection(actual), `actual=${selection.toString()} <> expected=${actual.toString()}`);
		}
		assert.strictEqual(s.length, 0);
	}

	function assertContextKeys(service: MockContextKeyService, inSnippet: boolean, hasPrev: boolean, hasNext: boolean): void {
		const state = getContextState(service);
		assert.strictEqual(state.inSnippet, inSnippet, `inSnippetMode`);
		assert.strictEqual(state.hasPrev, hasPrev, `HasPrevTabstop`);
		assert.strictEqual(state.hasNext, hasNext, `HasNextTabstop`);
	}

	function getContextState(service: MockContextKeyService = contextKeys) {
		return {
			inSnippet: SnippetController2.InSnippetMode.getValue(service),
			hasPrev: SnippetController2.HasPrevTabstop.getValue(service),
			hasNext: SnippetController2.HasNextTabstop.getValue(service),
		};
	}

	let ctrl: SnippetController2;
	let editor: ITestCodeEditor;
	let model: TextModel;
	let contextKeys: MockContextKeyService;
	let instaService: IInstantiationService;

	setup(function () {
		contextKeys = new MockContextKeyService();
		model = createTextModel('if\n    $state\nfi');
		const serviceCollection = new ServiceCollection(
			[ILabelService, new class extends mock<ILabelService>() { }],
			[IWorkspaceContextService, new class extends mock<IWorkspaceContextService>() {
				override getWorkspace() {
					return testIWorkspace({ id: 'foo', folders: [] });
				}
			}],
			[ILogService, new NullLogService()],
			[IContextKeyService, contextKeys],
		);
		instaService = new InstantiationService(serviceCollection);
		editor = createTestCodeEditor(model, { serviceCollection });
		editor.setSelections([new Selection(1, 1, 1, 1), new Selection(2, 5, 2, 5)]);
		assert.strictEqual(model.getEOL(), '\n');
	});

	teardown(function () {
		model.dispose();
		ctrl.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	test('creation', () => {
		ctrl = instaService.createInstance(SnippetController2, editor);
		assertContextKeys(contextKeys, false, false, false);
	});

	test('insert, insert -> abort', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		ctrl.insert('foo${1:bar}foo$0');
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 4, 1, 7), new Selection(2, 8, 2, 11));

		ctrl.cancel();
		assertContextKeys(contextKeys, false, false, false);
		assertSelections(editor, new Selection(1, 4, 1, 7), new Selection(2, 8, 2, 11));
	});

	test('insert, insert -> tab, tab, done', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		ctrl.insert('${1:one}${2:two}$0');
		assertContextKeys(contextKeys, true, false, true);

		ctrl.next();
		assertContextKeys(contextKeys, true, true, true);

		ctrl.next();
		assertContextKeys(contextKeys, false, false, false);

		editor.trigger('test', 'type', { text: '\t' });
		assert.strictEqual(SnippetController2.InSnippetMode.getValue(contextKeys), false);
		assert.strictEqual(SnippetController2.HasNextTabstop.getValue(contextKeys), false);
		assert.strictEqual(SnippetController2.HasPrevTabstop.getValue(contextKeys), false);
	});

	test('insert, insert -> cursor moves out (left/right)', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		ctrl.insert('foo${1:bar}foo$0');
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 4, 1, 7), new Selection(2, 8, 2, 11));

		// bad selection change
		editor.setSelections([new Selection(1, 12, 1, 12), new Selection(2, 16, 2, 16)]);
		assertContextKeys(contextKeys, false, false, false);
	});

	test('insert, insert -> cursor moves out (up/down)', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		ctrl.insert('foo${1:bar}foo$0');
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 4, 1, 7), new Selection(2, 8, 2, 11));

		// bad selection change
		editor.setSelections([new Selection(2, 4, 2, 7), new Selection(3, 8, 3, 11)]);
		assertContextKeys(contextKeys, false, false, false);
	});

	test('insert, insert -> cursors collapse', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		ctrl.insert('foo${1:bar}foo$0');
		assert.strictEqual(SnippetController2.InSnippetMode.getValue(contextKeys), true);
		assertSelections(editor, new Selection(1, 4, 1, 7), new Selection(2, 8, 2, 11));

		// bad selection change
		editor.setSelections([new Selection(1, 4, 1, 7)]);
		assertContextKeys(contextKeys, false, false, false);
	});

	test('insert, insert plain text -> no snippet mode', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		ctrl.insert('foobar');
		assertContextKeys(contextKeys, false, false, false);
		assertSelections(editor, new Selection(1, 7, 1, 7), new Selection(2, 11, 2, 11));
	});

	test('insert, delete snippet text', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		ctrl.insert('${1:foobar}$0');
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 1, 1, 7), new Selection(2, 5, 2, 11));

		editor.trigger('test', 'cut', {});
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 1, 1, 1), new Selection(2, 5, 2, 5));

		editor.trigger('test', 'type', { text: 'abc' });
		assertContextKeys(contextKeys, true, false, true);

		ctrl.next();
		assertContextKeys(contextKeys, false, false, false);

		editor.trigger('test', 'tab', {});
		assertContextKeys(contextKeys, false, false, false);

		// editor.trigger('test', 'type', { text: 'abc' });
		// assertContextKeys(contextKeys, false, false, false);
	});

	test('insert, nested trivial snippet', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		ctrl.insert('${1:foo}bar$0');
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 1, 1, 4), new Selection(2, 5, 2, 8));

		ctrl.insert('FOO$0');
		assertSelections(editor, new Selection(1, 4, 1, 4), new Selection(2, 8, 2, 8));
		assertContextKeys(contextKeys, true, false, true);

		ctrl.next();
		assertSelections(editor, new Selection(1, 7, 1, 7), new Selection(2, 11, 2, 11));
		assertContextKeys(contextKeys, false, false, false);
	});

	test('insert, nested snippet', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		ctrl.insert('${1:foobar}$0');
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 1, 1, 7), new Selection(2, 5, 2, 11));

		ctrl.insert('far$1boo$0');
		assertSelections(editor, new Selection(1, 4, 1, 4), new Selection(2, 8, 2, 8));
		assertContextKeys(contextKeys, true, false, true);

		ctrl.next();
		assertSelections(editor, new Selection(1, 7, 1, 7), new Selection(2, 11, 2, 11));
		assertContextKeys(contextKeys, true, true, true);

		ctrl.next();
		assertSelections(editor, new Selection(1, 7, 1, 7), new Selection(2, 11, 2, 11));
		assertContextKeys(contextKeys, false, false, false);
	});

	test('insert, nested plain text', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		ctrl.insert('${1:foobar}$0');
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 1, 1, 7), new Selection(2, 5, 2, 11));

		ctrl.insert('farboo');
		assertSelections(editor, new Selection(1, 7, 1, 7), new Selection(2, 11, 2, 11));
		assertContextKeys(contextKeys, true, false, true);

		ctrl.next();
		assertSelections(editor, new Selection(1, 7, 1, 7), new Selection(2, 11, 2, 11));
		assertContextKeys(contextKeys, false, false, false);
	});

	test('Nested snippets without final placeholder jumps to next outer placeholder, #27898', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		ctrl.insert('for(const ${1:element} of ${2:array}) {$0}');
		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 11, 1, 18), new Selection(2, 15, 2, 22));

		ctrl.next();
		assertContextKeys(contextKeys, true, true, true);
		assertSelections(editor, new Selection(1, 22, 1, 27), new Selection(2, 26, 2, 31));

		ctrl.insert('document');
		assertContextKeys(contextKeys, true, true, true);
		assertSelections(editor, new Selection(1, 30, 1, 30), new Selection(2, 34, 2, 34));

		ctrl.next();
		assertContextKeys(contextKeys, false, false, false);
	});

	test('Inconsistent tab stop behaviour with recursive snippets and tab / shift tab, #27543', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		ctrl.insert('1_calize(${1:nl}, \'${2:value}\')$0');

		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 10, 1, 12), new Selection(2, 14, 2, 16));

		ctrl.insert('2_calize(${1:nl}, \'${2:value}\')$0');

		assertSelections(editor, new Selection(1, 19, 1, 21), new Selection(2, 23, 2, 25));

		ctrl.next(); // inner `value`
		assertSelections(editor, new Selection(1, 24, 1, 29), new Selection(2, 28, 2, 33));

		ctrl.next(); // inner `$0`
		assertSelections(editor, new Selection(1, 31, 1, 31), new Selection(2, 35, 2, 35));

		ctrl.next(); // outer `value`
		assertSelections(editor, new Selection(1, 34, 1, 39), new Selection(2, 38, 2, 43));

		ctrl.prev(); // inner `$0`
		assertSelections(editor, new Selection(1, 31, 1, 31), new Selection(2, 35, 2, 35));
	});

	test('Snippet tabstop selecting content of previously entered variable only works when separated by space, #23728', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));

		ctrl.insert('import ${2:${1:module}} from \'${1:module}\'$0');

		assertContextKeys(contextKeys, true, false, true);
		assertSelections(editor, new Selection(1, 8, 1, 14), new Selection(1, 21, 1, 27));

		ctrl.insert('foo');
		assertSelections(editor, new Selection(1, 11, 1, 11), new Selection(1, 21, 1, 21));

		ctrl.next(); // ${2:...}
		assertSelections(editor, new Selection(1, 8, 1, 11));
	});

	test('HTML Snippets Combine, #32211', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		model.setValue('');
		model.updateOptions({ insertSpaces: false, tabSize: 4, trimAutoWhitespace: false });
		editor.setSelection(new Selection(1, 1, 1, 1));

		ctrl.insert(`
			<!DOCTYPE html>
			<html lang="en">
			<head>
				<meta charset="UTF-8">
				<meta name="viewport" content="width=\${2:device-width}, initial-scale=\${3:1.0}">
				<meta http-equiv="X-UA-Compatible" content="\${5:ie=edge}">
				<title>\${7:Document}</title>
			</head>
			<body>
				\${8}
			</body>
			</html>
		`);
		ctrl.next();
		ctrl.next();
		ctrl.next();
		ctrl.next();
		assertSelections(editor, new Selection(11, 5, 11, 5));

		ctrl.insert('<input type="${2:text}">');
		assertSelections(editor, new Selection(11, 18, 11, 22));
	});

	test('Problems with nested snippet insertion #39594', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);

		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));

		ctrl.insert('$1 = ConvertTo-Json $1');
		assertSelections(editor, new Selection(1, 1, 1, 1), new Selection(1, 19, 1, 19));

		editor.setSelection(new Selection(1, 19, 1, 19));

		// snippet mode should stop because $1 has two occurrences
		// and we only have one selection left
		assertContextKeys(contextKeys, false, false, false);
	});

	test('Problems with nested snippet insertion #39594 (part2)', function () {
		// ensure selection-change-to-cancel logic isn't too aggressive
		ctrl = instaService.createInstance(SnippetController2, editor);

		model.setValue('a-\naaa-');
		editor.setSelections([new Selection(2, 5, 2, 5), new Selection(1, 3, 1, 3)]);

		ctrl.insert('log($1);$0');
		assertSelections(editor, new Selection(2, 9, 2, 9), new Selection(1, 7, 1, 7));
		assertContextKeys(contextKeys, true, false, true);
	});

	test('“Nested” snippets terminating abruptly in VSCode 1.19.2. #42012', function () {

		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));
		ctrl.insert('var ${2:${1:name}} = ${1:name} + 1;${0}');

		assertSelections(editor, new Selection(1, 5, 1, 9), new Selection(1, 12, 1, 16));
		assertContextKeys(contextKeys, true, false, true);

		ctrl.next();
		assertContextKeys(contextKeys, true, true, true);
	});

	test('Placeholders order #58267', function () {

		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));
		ctrl.insert('\\pth{$1}$0');

		assertSelections(editor, new Selection(1, 6, 1, 6));
		assertContextKeys(contextKeys, true, false, true);

		ctrl.insert('\\itv{${1:left}}{${2:right}}{${3:left_value}}{${4:right_value}}$0');
		assertSelections(editor, new Selection(1, 11, 1, 15));

		ctrl.next();
		assertSelections(editor, new Selection(1, 17, 1, 22));

		ctrl.next();
		assertSelections(editor, new Selection(1, 24, 1, 34));

		ctrl.next();
		assertSelections(editor, new Selection(1, 36, 1, 47));

		ctrl.next();
		assertSelections(editor, new Selection(1, 48, 1, 48));

		ctrl.next();
		assertSelections(editor, new Selection(1, 49, 1, 49));
		assertContextKeys(contextKeys, false, false, false);
	});

	test('Must tab through deleted tab stops in snippets #31619', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));
		ctrl.insert('foo${1:a${2:bar}baz}end$0');
		assertSelections(editor, new Selection(1, 4, 1, 11));

		editor.trigger('test', Handler.Cut, null);
		assertSelections(editor, new Selection(1, 4, 1, 4));

		ctrl.next();
		assertSelections(editor, new Selection(1, 7, 1, 7));
		assertContextKeys(contextKeys, false, false, false);
	});

	test('Cancelling snippet mode should discard added cursors #68512 (soft cancel)', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));

		ctrl.insert('.REGION ${2:FUNCTION_NAME}\nCREATE.FUNCTION ${1:VOID} ${2:FUNCTION_NAME}(${3:})\n\t${4:}\nEND\n.ENDREGION$0');
		assertSelections(editor, new Selection(2, 17, 2, 21));

		ctrl.next();
		assertSelections(editor, new Selection(1, 9, 1, 22), new Selection(2, 22, 2, 35));
		assertContextKeys(contextKeys, true, true, true);

		editor.setSelections([new Selection(1, 22, 1, 22), new Selection(2, 35, 2, 35)]);
		assertContextKeys(contextKeys, true, true, true);

		editor.setSelections([new Selection(2, 1, 2, 1), new Selection(2, 36, 2, 36)]);
		assertContextKeys(contextKeys, false, false, false);
		assertSelections(editor, new Selection(2, 1, 2, 1), new Selection(2, 36, 2, 36));
	});

	test('Cancelling snippet mode should discard added cursors #68512 (hard cancel)', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));

		ctrl.insert('.REGION ${2:FUNCTION_NAME}\nCREATE.FUNCTION ${1:VOID} ${2:FUNCTION_NAME}(${3:})\n\t${4:}\nEND\n.ENDREGION$0');
		assertSelections(editor, new Selection(2, 17, 2, 21));

		ctrl.next();
		assertSelections(editor, new Selection(1, 9, 1, 22), new Selection(2, 22, 2, 35));
		assertContextKeys(contextKeys, true, true, true);

		editor.setSelections([new Selection(1, 22, 1, 22), new Selection(2, 35, 2, 35)]);
		assertContextKeys(contextKeys, true, true, true);

		ctrl.cancel(true);
		assertContextKeys(contextKeys, false, false, false);
		assertSelections(editor, new Selection(1, 22, 1, 22));
	});

	test('User defined snippet tab stops ignored #72862', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));

		ctrl.insert('export default $1');
		assertContextKeys(contextKeys, true, false, true);
	});

	test('Optional tabstop in snippets #72358', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.setSelection(new Selection(1, 1, 1, 1));

		ctrl.insert('${1:prop: {$2\\},}\nmore$0');
		assertContextKeys(contextKeys, true, false, true);

		assertSelections(editor, new Selection(1, 1, 1, 10));
		editor.trigger('test', Handler.Cut, {});

		assertSelections(editor, new Selection(1, 1, 1, 1));

		ctrl.next();
		assertSelections(editor, new Selection(2, 5, 2, 5));
		assertContextKeys(contextKeys, false, false, false);
	});

	test('issue #90135: confusing trim whitespace edits', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.runCommand(CoreEditingCommands.Tab, null);

		ctrl.insert('\nfoo');
		assertSelections(editor, new Selection(2, 8, 2, 8));
	});

	test('issue #145727: insertSnippet can put snippet selections in wrong positions (1 of 2)', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.runCommand(CoreEditingCommands.Tab, null);

		ctrl.insert('\naProperty: aClass<${2:boolean}> = new aClass<${2:boolean}>();\n', { adjustWhitespace: false });
		assertSelections(editor, new Selection(2, 19, 2, 26), new Selection(2, 41, 2, 48));
	});

	test('issue #145727: insertSnippet can put snippet selections in wrong positions (2 of 2)', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		editor.runCommand(CoreEditingCommands.Tab, null);

		ctrl.insert('\naProperty: aClass<${2:boolean}> = new aClass<${2:boolean}>();\n');
		// This will insert \n    aProperty....
		assertSelections(editor, new Selection(2, 23, 2, 30), new Selection(2, 45, 2, 52));
	});

	test('leading TAB by snippets won\'t replace by spaces #101870', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		model.updateOptions({ insertSpaces: true, tabSize: 4 });
		ctrl.insert('\tHello World\n\tNew Line');
		assert.strictEqual(model.getValue(), '    Hello World\n    New Line');
	});

	test('leading TAB by snippets won\'t replace by spaces #101870 (part 2)', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		model.updateOptions({ insertSpaces: true, tabSize: 4 });
		ctrl.insert('\tHello World\n\tNew Line\n${1:\tmore}');
		assert.strictEqual(model.getValue(), '    Hello World\n    New Line\n    more');
	});

	test('Snippet transformation does not work after inserting variable using intellisense, #112362', function () {

		{
			// HAPPY - no nested snippet
			ctrl = instaService.createInstance(SnippetController2, editor);
			model.setValue('');
			model.updateOptions({ insertSpaces: true, tabSize: 4 });
			ctrl.insert('$1\n\n${1/([A-Za-z0-9]+): ([A-Za-z]+).*/$1: \'$2\',/gm}');

			assertSelections(editor, new Selection(1, 1, 1, 1), new Selection(3, 1, 3, 1));
			editor.trigger('test', 'type', { text: 'foo: number;' });
			ctrl.next();
			assert.strictEqual(model.getValue(), `foo: number;\n\nfoo: 'number',`);
			ctrl.dispose();
		}

		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		model.updateOptions({ insertSpaces: true, tabSize: 4 });
		ctrl.insert('$1\n\n${1/([A-Za-z0-9]+): ([A-Za-z]+).*/$1: \'$2\',/gm}');

		assertSelections(editor, new Selection(1, 1, 1, 1), new Selection(3, 1, 3, 1));
		editor.trigger('test', 'type', { text: 'foo: ' });
		ctrl.insert('number;');
		ctrl.next();
		assert.strictEqual(model.getValue(), `foo: number;\n\nfoo: 'number',`);
	});

	for (const primary of ['left', 'right']) {
		for (const nested of [false, true]) {
			test(`transformation with cursors on the same line, ${primary} is primary${nested ? ', nested snippet' : ''}`, function () {
				ctrl = instaService.createInstance(SnippetController2, editor);
				model.setValue('  ');
				const left = new Selection(1, 1, 1, 1);
				const right = new Selection(1, 3, 1, 3);
				editor.setSelections(primary === 'left' ? [left, right] : [right, left]);
				ctrl.insert('$1|${1/o/00/g}|${2:next}|$0');
				if (nested) {
					ctrl.insert('foo(${1:x})');
					ctrl.next();
				} else {
					editor.trigger('test', 'type', { text: 'foo(x)' });
				}
				ctrl.next();
				assert.strictEqual(model.getValue(), 'foo(x)|f0000(x)|next|  foo(x)|f0000(x)|next|');
				const expected = [new Selection(1, 17, 1, 21), new Selection(1, 40, 1, 44)];
				assertSelections(editor, ...(primary === 'left' ? expected : expected.reverse()));
				assertContextKeys(contextKeys, true, true, true);

				ctrl.prev();
				ctrl.next();
				assertSelections(editor, ...expected);
				assertContextKeys(contextKeys, true, true, true);
			});
		}
	}

	for (const count of [1, 2, 3]) {
		for (const nested of [false, true]) {
			test(`transformation that changes the length before the final tabstop, ${count} cursor(s)${nested ? ', nested snippet' : ''}`, function () {
				ctrl = instaService.createInstance(SnippetController2, editor);
				model.setValue('\n'.repeat(count - 1));
				const lines = Array.from({ length: count }, (_, i) => i + 1);
				editor.setSelections(lines.map(line => new Selection(line, 1, line, 1)));
				ctrl.insert('$1|${1/o/00/g}|$0');
				if (nested) {
					ctrl.insert('foo(${1:x})');
					ctrl.next();
				} else {
					editor.trigger('test', 'type', { text: 'foo(x)' });
				}
				ctrl.next();
				assert.strictEqual(model.getValue(), lines.map(() => 'foo(x)|f0000(x)|').join('\n'));
				assertSelections(editor, ...lines.map(line => new Selection(line, 17, line, 17)));
				assertContextKeys(contextKeys, false, false, false);
			});
		}
	}

	test('transformation that moves the cursor out of the active placeholder', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		ctrl.insert('${1:o}${1/o//}$2|$0');
		ctrl.next();
		assert.strictEqual(model.getValue(), 'o|');
		assertSelections(editor, new Selection(1, 2, 1, 2));
		assertContextKeys(contextKeys, true, true, true);
	});

	suite('transformation with nested snippet, #112362', function () {

		const upcase = '${1/(.*)/${1:/upcase}/}';

		function start(template: string, value = ''): void {
			ctrl = instaService.createInstance(SnippetController2, editor);
			model.setValue(value);
			ctrl.insert(template);
		}

		function type(text: string): void {
			editor.trigger('test', 'type', { text });
		}

		test('is applied after the last nested tabstop', function () {
			start(`$1|${upcase}|$0`);
			type('a');
			ctrl.insert('foo(${1:x}, ${2:y})');
			assert.strictEqual(model.getValue(), 'afoo(x, y)|afoo(x, y)|');
			type('q');
			ctrl.next();
			assert.strictEqual(model.getValue(), 'afoo(q, y)|afoo(q, y)|');
			ctrl.next();
			type(';');
			assert.strictEqual(model.getValue(), 'afoo(q, y);|afoo(q, y);|');
			ctrl.next();
			assert.strictEqual(model.getValue(), 'afoo(q, y);|AFOO(Q, Y);|');
			assertSelections(editor, new Selection(1, 25, 1, 25));
			assertContextKeys(contextKeys, false, false, false);
		});

		test('replaces a default value', function () {
			start(`\${1:abc}|${upcase}|$0`);
			ctrl.insert('foo($0)');
			type('q');
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(q)|FOO(Q)|');
		});

		test('without a mirror', function () {
			start(`${upcase}|$2|$0`);
			ctrl.insert('foo($0)');
			type('q');
			ctrl.next();
			assert.strictEqual(model.getValue(), 'FOO(Q)||');
			assertSelections(editor, new Selection(1, 8, 1, 8));
			assertContextKeys(contextKeys, true, true, true);

			ctrl.prev();
			assert.strictEqual(model.getValue(), 'foo(q)||');
			type('r');
			ctrl.next();
			assert.strictEqual(model.getValue(), 'FOO(R)||');
		});

		test('going back and forth', function () {
			start(`$1|${upcase}|$2|$0`);
			ctrl.insert('foo(${1:x}, ${2:y})$0');
			ctrl.next();
			ctrl.prev();
			assert.strictEqual(model.getValue(), 'foo(x, y)|foo(x, y)||');
			assertSelections(editor, new Selection(1, 5, 1, 6), new Selection(1, 15, 1, 16));
			ctrl.next();
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(x, y)|FOO(X, Y)||');
			assertSelections(editor, new Selection(1, 21, 1, 21));

			// back into the nested snippet
			ctrl.prev();
			assert.strictEqual(model.getValue(), 'foo(x, y)|foo(x, y)||');
			assertSelections(editor, new Selection(1, 10, 1, 10), new Selection(1, 20, 1, 20));
			assertContextKeys(contextKeys, true, true, true);
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(x, y)|FOO(X, Y)||');
			assertSelections(editor, new Selection(1, 22, 1, 22));
		});

		test('is applied again after going back and editing', function () {
			start(`$1|${upcase}|\${2:next}|$0`);
			ctrl.insert('foo(${1:x})');
			type('q');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(q)|FOO(Q)|next|');
			assertSelections(editor, new Selection(1, 15, 1, 19));

			ctrl.prev();
			ctrl.prev();
			assert.strictEqual(model.getValue(), 'foo(q)|foo(q)|next|');
			assertSelections(editor, new Selection(1, 5, 1, 6), new Selection(1, 12, 1, 13));
			type('r');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(r)|FOO(R)|next|');
			assertSelections(editor, new Selection(1, 15, 1, 19));
		});

		test('going back with touching placeholders and changing length', function () {
			start('$1|${1/o/00/g}${2:next}|$0');
			ctrl.insert('foo(${1:x})');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(x)|f0000(x)next|');
			assertSelections(editor, new Selection(1, 16, 1, 20));
			ctrl.prev();
			ctrl.prev();
			assertSelections(editor, new Selection(1, 5, 1, 6), new Selection(1, 12, 1, 13));
			type('o');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(o)|f0000(00)next|');
			assertSelections(editor, new Selection(1, 17, 1, 21));
		});

		test('going back keeps external edits of the transformed text', function () {
			start(`$1|${upcase}|\${2:next}|$0`);
			ctrl.insert('foo(${1:x})');
			type('q');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(q)|FOO(Q)|next|');

			model.applyEdits([{ range: new Range(1, 8, 1, 11), text: 'BAZ' }]);
			assertContextKeys(contextKeys, true, true, true);

			ctrl.prev();
			ctrl.prev();
			assert.strictEqual(model.getValue(), 'foo(q)|BAZ(Q)|next|');
			assertSelections(editor, new Selection(1, 5, 1, 6));
			assertContextKeys(contextKeys, true, false, true);

			// the other occurrence is still part of the snippet
			type('r');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(r)|BAZ(Q)|next|');
			assertSelections(editor, new Selection(1, 15, 1, 19));
			ctrl.next();
			assertSelections(editor, new Selection(1, 20, 1, 20));
			assertContextKeys(contextKeys, false, false, false);
		});

		test('going back keeps external edits, without a mirror', function () {
			start(`$1|${'${2/(.*)/${1:/upcase}/}'}|$3|$0`);
			ctrl.next();
			ctrl.insert('foo(${1:x})');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), '|FOO(X)||');
			model.applyEdits([{ range: new Range(1, 2, 1, 5), text: 'BAZ' }]);

			// skips the tabstops that are gone
			ctrl.prev();
			assert.strictEqual(model.getValue(), '|BAZ(X)||');
			assertSelections(editor, new Selection(1, 1, 1, 1));
			assertContextKeys(contextKeys, true, false, true);
			ctrl.next();
			assertSelections(editor, new Selection(1, 9, 1, 9));
		});

		test('going back restores the text when only other text was edited', function () {
			start(`$1|${upcase}|$2|$0`);
			ctrl.insert('foo(${1:x})');
			ctrl.next();
			ctrl.next();
			model.applyEdits([{ range: new Range(1, 1, 1, 1), text: '// ' }]);
			ctrl.prev();
			ctrl.prev();
			assert.strictEqual(model.getValue(), '// foo(x)|foo(x)||');
			assertSelections(editor, new Selection(1, 8, 1, 9), new Selection(1, 15, 1, 16));
		});

		test('going back after undo does not bring back undone text', function () {
			start(`$1|${upcase}|$2|$0`);
			ctrl.insert('foo(${1:x})');
			type('q');
			ctrl.next();
			ctrl.next();
			model.undo();
			assert.strictEqual(model.getValue(), 'foo(x)|foo(x)||');
			ctrl.prev();
			assert.strictEqual(model.getValue(), 'foo(x)|foo(x)||');
		});

		test('external edit of an inner transformed text', function () {
			start('$1|${1/x/y/g}|$2|$0');
			ctrl.insert('${1:a}-${1/a/x/}-$2');
			ctrl.insert('f(${1:b})');
			type('a');
			ctrl.next();
			ctrl.next();
			// inner transformations are applied, the outer one isn't
			assert.strictEqual(model.getValue(), 'f(a)-f(x)-|f(a)-f(x)-||');
			model.applyEdits([{ range: new Range(1, 6, 1, 7), text: 'g' }]);
			ctrl.prev();
			ctrl.prev();
			assert.strictEqual(model.getValue(), 'f(a)-g(x)-|f(a)-f(a)-||');
			ctrl.finish();
			assert.strictEqual(model.getValue(), 'f(a)-g(x)-|f(a)-f(y)-||');
		});

		test('transformation is dropped when an enclosing placeholder is replaced', function () {
			start('${1:${2/.*/BAD/}}|$0');
			ctrl.next();
			ctrl.insert('foo(${1:x})');
			ctrl.prev();
			ctrl.insert('bar(${1:y})');
			assert.strictEqual(model.getValue(), 'bar(y)|');
			ctrl.next();
			assert.strictEqual(model.getValue(), 'bar(y)|');
			ctrl.finish();
			assert.strictEqual(model.getValue(), 'bar(y)|');
		});

		test('transformation is dropped when an enclosing placeholder is replaced (applied)', function () {
			start('${1:a${2/.+/BAD/}}|$3|$0');
			ctrl.next();
			ctrl.insert('foo(${1:x})');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'aBAD||');
			ctrl.prev();
			ctrl.prev();
			ctrl.prev();
			assertSelections(editor, new Selection(1, 1, 1, 8));
			ctrl.insert('bar(${1:y})');
			ctrl.finish();
			assert.strictEqual(model.getValue(), 'bar(y)||');
		});

		suite('is dropped when an enclosing placeholder is overwritten', function () {

			for (const template of ['${1:${2/.*/BAD/}}|$0', '${1:a${2/.*/BAD/}}|$0', '${1:${2/.*/BAD/}c}|$0', '${1:a${2/.*/BAD/}c}|$0']) {
				for (const text of ['bar', '']) {
					test(`${template}, ${text ? 'typing' : 'deleting'}`, function () {
						start(template);
						ctrl.next();
						ctrl.insert('foo(${1:x})');
						ctrl.prev();
						if (text) {
							[...text].forEach(type);
						} else {
							editor.executeEdits('test', [{ range: editor.getSelection()!, text: '' }]);
						}
						ctrl.finish();
						assert.strictEqual(model.getValue(), `${text}|`);
					});
				}
			}

			test('after it was applied', function () {
				start('${1:a${2/.*/BAD/}c}|$3|$0');
				ctrl.next();
				ctrl.insert('foo(${1:x})');
				ctrl.next();
				ctrl.next();
				assert.strictEqual(model.getValue(), 'aBADc||');
				ctrl.prev();
				ctrl.prev();
				ctrl.prev();
				assert.strictEqual(model.getValue(), 'afoo(x)c||');
				[...'bar'].forEach(type);
				ctrl.finish();
				assert.strictEqual(model.getValue(), 'bar||');
			});

			test('enclosing placeholder comes last and the transformed text is empty', function () {
				start('${2:a${1/.*//}c}|$3|$0');
				ctrl.insert('foo(${1:x})');
				ctrl.next();
				ctrl.next();
				assert.strictEqual(model.getValue(), 'ac||');
				[...'bar'].forEach(type);
				ctrl.next();
				ctrl.prev();
				ctrl.prev();
				assert.strictEqual(model.getValue(), 'bar||');
			});

			test('but not when the transformed text is empty and unchanged', function () {
				start('${2:a${1/.*//}c}|$3|$0');
				ctrl.insert('foo(${1:x})');
				ctrl.next();
				ctrl.next();
				assert.strictEqual(model.getValue(), 'ac||');
				assertSelections(editor, new Selection(1, 1, 1, 3));
				ctrl.prev();
				assert.strictEqual(model.getValue(), 'afoo(x)c||');
				assertSelections(editor, new Selection(1, 8, 1, 8));
				ctrl.prev();
				assertSelections(editor, new Selection(1, 6, 1, 7));
				ctrl.next();
				ctrl.next();
				assert.strictEqual(model.getValue(), 'ac||');
			});

			test('even when that is undone', function () {
				start('${1:a${2/.*/BAD/}c}|$0');
				ctrl.next();
				ctrl.insert('foo(${1:x})');
				ctrl.prev();
				model.pushStackElement();
				type('b');
				model.undo();
				assert.strictEqual(model.getValue(), 'afoo(x)c|');
				ctrl.finish();
				assert.strictEqual(model.getValue(), 'afoo(x)c|');
			});

			test('multiple cursors', function () {
				ctrl = instaService.createInstance(SnippetController2, editor);
				model.setValue('\n');
				editor.setSelections([new Selection(1, 1, 1, 1), new Selection(2, 1, 2, 1)]);
				ctrl.insert('${1:a${2/.*/BAD/}}|$0');
				ctrl.next();
				ctrl.insert('foo(${1:x})');
				ctrl.prev();
				[...'bar'].forEach(type);
				ctrl.finish();
				assert.strictEqual(model.getValue(), 'bar|\nbar|');
			});

			test('but not when only a part of the nested snippet changed', function () {
				start('${1:a${2/o/0/}c}|$0');
				ctrl.next();
				ctrl.insert('foo(${1:x})');
				ctrl.prev();
				assert.strictEqual(model.getValue(), 'afoo(x)c|');
				editor.setSelection(new Selection(1, 6, 1, 7));
				type('yz');
				ctrl.finish();
				assert.strictEqual(model.getValue(), 'af0o(yz)c|');
			});

			test('but not when leaving the enclosing placeholder unchanged', function () {
				start('${1:a${2/o/0/}c}|$0');
				ctrl.next();
				ctrl.insert('foo(${1:x})');
				ctrl.prev();
				ctrl.finish();
				assert.strictEqual(model.getValue(), 'af0o(x)c|');
			});
		});

		for (const line of [1, 2]) {
			test(`external edit with multiple cursors, cursor ${line}`, function () {
				ctrl = instaService.createInstance(SnippetController2, editor);
				model.setValue('\n');
				editor.setSelections([new Selection(1, 1, 1, 1), new Selection(2, 1, 2, 1)]);
				ctrl.insert('$1|${2/(.*)/${1:/upcase}/}|$3|$0');
				ctrl.next();
				ctrl.insert('foo(${1:x})');
				ctrl.next();
				ctrl.next();
				assert.strictEqual(model.getValue(), '|FOO(X)||\n|FOO(X)||');
				model.applyEdits([{ range: new Range(line, 2, line, 5), text: 'BAZ' }]);

				const expected = line === 1 ? '|BAZ(X)||\n|FOO(X)||' : '|FOO(X)||\n|BAZ(X)||';
				ctrl.prev();
				assert.strictEqual(model.getValue(), expected);
				assertSelections(editor, new Selection(1, 1, 1, 1), new Selection(2, 1, 2, 1));
				assertContextKeys(contextKeys, true, false, true);
				ctrl.next();
				assert.strictEqual(model.getValue(), expected);
				assertSelections(editor, new Selection(1, 9, 1, 9), new Selection(2, 9, 2, 9));
				assertContextKeys(contextKeys, true, true, true);
			});

			test(`external edit with multiple cursors and mirrors, cursor ${line}`, function () {
				ctrl = instaService.createInstance(SnippetController2, editor);
				model.setValue('\n');
				editor.setSelections([new Selection(1, 1, 1, 1), new Selection(2, 1, 2, 1)]);
				ctrl.insert(`$1|${upcase}|$2|$0`);
				ctrl.insert('foo(${1:x})');
				ctrl.next();
				ctrl.next();
				model.applyEdits([{ range: new Range(line, 8, line, 11), text: 'BAZ' }]);
				ctrl.prev();
				ctrl.prev();
				assertSelections(editor, new Selection(1, 5, 1, 6), new Selection(2, 5, 2, 6));
				type('r');
				ctrl.next();
				ctrl.next();
				assert.strictEqual(model.getValue(), line === 1 ? 'foo(r)|BAZ(X)||\nfoo(r)|FOO(X)||' : 'foo(r)|FOO(X)||\nfoo(r)|BAZ(X)||');
				assertContextKeys(contextKeys, true, true, true);
			});
		}

		test('nested more than once', function () {
			start(`$1|${upcase}|$0`);
			ctrl.insert('foo($1)');
			ctrl.insert('bar($1)');
			type('q');
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(bar(q))|foo(bar(q))|');
			ctrl.next();
			assert.strictEqual(model.getValue(), 'foo(bar(q))|FOO(BAR(Q))|');
		});

		test('inner transformation is applied before the outer one', function () {
			start('$1|${1/x/y/g}|$2|$0');
			ctrl.insert('$1-${1/a/x/g}');
			ctrl.insert('f(${1:b})');
			type('a');
			ctrl.next();
			ctrl.next();
			ctrl.next();
			assert.strictEqual(model.getValue(), 'f(a)-f(x)|f(a)-f(y)||');

			ctrl.prev();
			assert.strictEqual(model.getValue(), 'f(a)-f(x)|f(a)-f(x)||');
			ctrl.prev();
			ctrl.prev();
			assert.strictEqual(model.getValue(), 'f(a)-f(a)|f(a)-f(a)||');
			type('aa');
			ctrl.finish();
			assert.strictEqual(model.getValue(), 'f(aa)-f(xx)|f(aa)-f(yy)||');
		});

		test('multiple cursors', function () {
			ctrl = instaService.createInstance(SnippetController2, editor);
			model.setValue('\n');
			editor.setSelections([new Selection(1, 1, 1, 1), new Selection(2, 1, 2, 1)]);
			ctrl.insert(`$1|${upcase}|$0`);
			ctrl.insert('foo($1)');
			type('q');
			ctrl.finish();
			assert.strictEqual(model.getValue(), 'foo(q)|FOO(Q)|\nfoo(q)|FOO(Q)|');
		});
	});

	suite('createEditsAndSnippetsFromEdits', function () {

		test('apply, tab, done', function () {

			ctrl = instaService.createInstance(SnippetController2, editor);

			model.setValue('foo("bar")');

			ctrl.apply([
				{ range: new Range(1, 5, 1, 10), template: '$1' },
				{ range: new Range(1, 1, 1, 1), template: 'const ${1:new_const} = "bar";\n' }
			]);

			assert.strictEqual(model.getValue(), 'const new_const = "bar";\nfoo(new_const)');
			assertContextKeys(contextKeys, true, false, true);
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 7, 1, 16), new Selection(2, 5, 2, 14)]);

			ctrl.next();
			assertContextKeys(contextKeys, false, false, false);
			assert.deepStrictEqual(editor.getSelections(), [new Selection(2, 14, 2, 14)]);
		});

		test('apply, tab, done with special final tabstop', function () {

			model.setValue('foo("bar")');

			ctrl = instaService.createInstance(SnippetController2, editor);
			ctrl.apply([
				{ range: new Range(1, 5, 1, 10), template: '$1' },
				{ range: new Range(1, 1, 1, 1), template: 'const ${1:new_const}$0 = "bar";\n' }
			]);

			assert.strictEqual(model.getValue(), 'const new_const = "bar";\nfoo(new_const)');
			assertContextKeys(contextKeys, true, false, true);
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 7, 1, 16), new Selection(2, 5, 2, 14)]);

			ctrl.next();
			assertContextKeys(contextKeys, false, false, false);
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 16, 1, 16)]);
		});

		test('apply, tab, tab, done', function () {

			model.setValue('foo\nbar');

			ctrl = instaService.createInstance(SnippetController2, editor);
			ctrl.apply([
				{ range: new Range(1, 4, 1, 4), template: '${3}' },
				{ range: new Range(2, 4, 2, 4), template: '$3' },
				{ range: new Range(1, 1, 1, 1), template: '### ${2:Header}\n' }
			]);

			assert.strictEqual(model.getValue(), '### Header\nfoo\nbar');
			assert.deepStrictEqual(getContextState(), { inSnippet: true, hasPrev: false, hasNext: true });
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 5, 1, 11)]);

			ctrl.next();
			assert.deepStrictEqual(getContextState(), { inSnippet: true, hasPrev: true, hasNext: true });
			assert.deepStrictEqual(editor.getSelections(), [new Selection(2, 4, 2, 4), new Selection(3, 4, 3, 4)]);

			ctrl.next();
			assert.deepStrictEqual(getContextState(), { inSnippet: false, hasPrev: false, hasNext: false });
			assert.deepStrictEqual(editor.getSelections(), [new Selection(3, 4, 3, 4)]);
		});

		test('nested into apply works', function () {

			ctrl = instaService.createInstance(SnippetController2, editor);
			model.setValue('onetwo');

			editor.setSelections([new Selection(1, 1, 1, 1), new Selection(2, 1, 2, 1)]);

			ctrl.apply([{
				range: new Range(1, 7, 1, 7),
				template: '$0${1:three}'
			}]);

			assert.strictEqual(model.getValue(), 'onetwothree');
			assert.deepStrictEqual(getContextState(), { inSnippet: true, hasPrev: false, hasNext: true });
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 7, 1, 12)]);

			ctrl.insert('foo$1bar$1');
			assert.strictEqual(model.getValue(), 'onetwofoobar');
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 10, 1, 10), new Selection(1, 13, 1, 13)]);
			assert.deepStrictEqual(getContextState(), ({ inSnippet: true, hasPrev: false, hasNext: true }));

			ctrl.next();
			assert.deepStrictEqual(getContextState(), ({ inSnippet: true, hasPrev: true, hasNext: true }));
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 13, 1, 13)]);

			ctrl.next();
			assert.deepStrictEqual(getContextState(), { inSnippet: false, hasPrev: false, hasNext: false });
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 7, 1, 7)]);

		});

		test('nested into insert abort "outer" snippet', function () {

			ctrl = instaService.createInstance(SnippetController2, editor);
			model.setValue('one\ntwo');

			editor.setSelections([new Selection(1, 1, 1, 1), new Selection(2, 1, 2, 1)]);

			ctrl.insert('foo${1:bar}bazz${1:bang}');
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 4, 1, 7), new Selection(1, 11, 1, 14), new Selection(2, 4, 2, 7), new Selection(2, 11, 2, 14)]);
			assert.deepStrictEqual(getContextState(), { inSnippet: true, hasPrev: false, hasNext: true });

			ctrl.apply([{
				range: new Range(1, 4, 1, 7),
				template: '$0A'
			}]);

			assert.strictEqual(model.getValue(), 'fooAbazzbarone\nfoobarbazzbartwo');
			assert.deepStrictEqual(getContextState(), { inSnippet: false, hasPrev: false, hasNext: false });
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 4, 1, 4)]);
		});

		test('nested into "insert" abort "outer" snippet (2)', function () {

			ctrl = instaService.createInstance(SnippetController2, editor);
			model.setValue('one\ntwo');

			editor.setSelections([new Selection(1, 1, 1, 1), new Selection(2, 1, 2, 1)]);

			ctrl.insert('foo${1:bar}bazz${1:bang}');
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 4, 1, 7), new Selection(1, 11, 1, 14), new Selection(2, 4, 2, 7), new Selection(2, 11, 2, 14)]);
			assert.deepStrictEqual(getContextState(), { inSnippet: true, hasPrev: false, hasNext: true });

			const edits = [{
				range: new Range(1, 4, 1, 7),
				template: 'A'
			}, {
				range: new Range(1, 11, 1, 14),
				template: 'B'
			}, {
				range: new Range(2, 4, 2, 7),
				template: 'C'
			}, {
				range: new Range(2, 11, 2, 14),
				template: 'D'
			}];
			ctrl.apply(edits);

			assert.strictEqual(model.getValue(), 'fooAbazzBone\nfooCbazzDtwo');
			assert.deepStrictEqual(getContextState(), { inSnippet: false, hasPrev: false, hasNext: false });
			assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 5, 1, 5), new Selection(1, 10, 1, 10), new Selection(2, 5, 2, 5), new Selection(2, 10, 2, 10)]);
		});
	});

	test('Bug: cursor position $0 with user snippets #163808', function () {

		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');

		ctrl.insert('<Element1 Attr1="foo" $1>\n  <Element2 Attr1="$2"/>\n$0"\n</Element1>');
		assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 23, 1, 23)]);

		ctrl.insert('Qualifier="$0"');
		assert.strictEqual(model.getValue(), '<Element1 Attr1="foo" Qualifier="">\n  <Element2 Attr1=""/>\n"\n</Element1>');
		assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 34, 1, 34)]);

	});

	test('EOL-Sequence (CRLF) shifts tab stop in isFileTemplate snippets #167386', function () {
		ctrl = instaService.createInstance(SnippetController2, editor);
		model.setValue('');
		model.setEOL(EndOfLineSequence.CRLF);

		ctrl.apply([{
			range: model.getFullModelRange(),
			template: 'line 54321${1:FOO}\nline 54321${1:FOO}\n(no tab stop)\nline 54321${1:FOO}\nline 54321'
		}]);

		assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 11, 1, 14), new Selection(2, 11, 2, 14), new Selection(4, 11, 4, 14)]);

	});

	test('"Surround With" code action snippets use incorrect indentation levels and styles #169319', function () {
		model.setValue('function foo(f, x, condition) {\n    f();\n    return x;\n}');
		const sel = new Range(2, 5, 3, 14);
		editor.setSelection(sel);
		ctrl = instaService.createInstance(SnippetController2, editor);
		ctrl.apply([{
			range: sel,
			template: 'if (${1:condition}) {\n\t$TM_SELECTED_TEXT$0\n}'
		}]);

		assert.strictEqual(model.getValue(), `function foo(f, x, condition) {\n    if (condition) {\n        f();\n        return x;\n    }\n}`);
	});

	test('$TM_SELECTED_TEXT resolves per edit, not the last selection (multi-cursor wrap snippet) #206121', function () {
		model.setValue('aaa\nbbb\nccc');
		const ranges = [new Range(1, 1, 1, 4), new Range(2, 1, 2, 4), new Range(3, 1, 3, 4)];
		editor.setSelections(ranges.map(r => new Selection(r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn)));

		ctrl = instaService.createInstance(SnippetController2, editor);
		ctrl.apply(ranges.map(range => ({ range, template: 'if(${1:cond}) {$TM_SELECTED_TEXT}$0' })));

		assert.strictEqual(model.getValue(), 'if(cond) {aaa}\nif(cond) {bbb}\nif(cond) {ccc}');
	});

	test('apply with multiple cursors threads $CURSOR_NUMBER per edit', function () {
		model.setValue('aa\nbb\ncc');

		ctrl = instaService.createInstance(SnippetController2, editor);
		ctrl.apply([
			{ range: new Range(1, 3, 1, 3), template: ':$CURSOR_NUMBER' },
			{ range: new Range(2, 3, 2, 3), template: ':$CURSOR_NUMBER' },
			{ range: new Range(3, 3, 3, 3), template: ':$CURSOR_NUMBER' },
		]);

		assert.strictEqual(model.getValue(), 'aa:1\nbb:2\ncc:3');
	});

	test('undo restores original selection after apply (regression for #170041)', function () {
		model.setValue('Some text and more text');
		editor.setSelection(new Selection(1, 1, 1, 1));

		ctrl = instaService.createInstance(SnippetController2, editor);
		ctrl.apply([{ range: new Range(1, 6, 1, 10), template: '${0:hi}' }]);

		assert.strictEqual(model.getValue(), 'Some hi and more text');

		editor.runCommand(CoreEditingCommands.Undo, null);

		assert.strictEqual(model.getValue(), 'Some text and more text');
		assert.deepStrictEqual(editor.getSelections(), [new Selection(1, 1, 1, 1)]);
	});
});
