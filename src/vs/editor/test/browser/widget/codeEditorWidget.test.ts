/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { mainWindow } from '../../../../base/browser/window.js';
import { IME } from '../../../../base/common/ime.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TabFocus } from '../../../browser/config/tabFocus.js';
import { ContentWidgetPositionPreference, MouseTargetType } from '../../../browser/editorBrowser.js';
import { CodeEditorWidget } from '../../../browser/widget/codeEditor/codeEditorWidget.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { Selection } from '../../../common/core/selection.js';
import { EditorContextKeys } from '../../../common/editorContextKeys.js';
import { ILanguageService } from '../../../common/languages/language.js';
import { ILanguageConfigurationService } from '../../../common/languages/languageConfigurationRegistry.js';
import { GlyphMarginLane } from '../../../common/model.js';
import { createTextModel } from '../../common/testTextModel.js';
import { createCodeEditorServices, createTestCodeEditor, withTestCodeEditor } from '../testCodeEditor.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { MockContextKeyService } from '../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { NotificationText } from '../../../../platform/notification/common/notificationMessage.js';
import { TestNotificationService } from '../../../../platform/notification/test/common/testNotificationService.js';

suite('CodeEditorWidget', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	suite('tabFocusMode', () => {
		let originalTabFocusMode: boolean;
		setup(() => {
			originalTabFocusMode = TabFocus.getTabFocusMode();
			TabFocus.setTabFocusMode(false);
		});
		teardown(() => TabFocus.setTabFocusMode(originalTabFocusMode));

		for (const tabFocusMode of [undefined, false, true]) {
			test(`tabMovesFocus follows the effective mode with tabFocusMode=${tabFocusMode}`, () => {
				const contextKeyService = new MockContextKeyService();
				const editor = disposables.add(createTestCodeEditor(undefined, {
					tabFocusMode,
					serviceCollection: new ServiceCollection([IContextKeyService, contextKeyService]),
				}));
				const states: { option: boolean; contextKey: boolean | undefined }[] = [];
				const recordState = () => states.push({
					option: editor.getOption(EditorOption.tabFocusMode),
					contextKey: contextKeyService.getContextKeyValue(EditorContextKeys.tabMovesFocus.key),
				});

				recordState();
				TabFocus.setTabFocusMode(false);
				recordState();
				TabFocus.setTabFocusMode(true);
				recordState();
				TabFocus.setTabFocusMode(false);
				recordState();
				editor.updateOptions({ tabFocusMode: true });
				recordState();
				TabFocus.setTabFocusMode(false);
				recordState();
				editor.updateOptions({ tabFocusMode: false });
				recordState();

				const initialValue = tabFocusMode === true;
				assert.deepStrictEqual(states, [
					{ option: initialValue, contextKey: initialValue },
					{ option: initialValue, contextKey: initialValue },
					{ option: true, contextKey: true },
					{ option: initialValue, contextKey: initialValue },
					{ option: true, contextKey: true },
					{ option: true, contextKey: true },
					{ option: false, contextKey: false },
				]);
			});
		}
	});

	test('issue #347431: native edit context releases focus when another editor is focused while IME is disabled', function () {
		// Needs real focus/blur events, which don't fire while the document is unfocused
		if (typeof (globalThis as { EditContext?: unknown }).EditContext !== 'function' || !document.hasFocus()) {
			this.skip();
		}

		const container = document.createElement('div');
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		const containerA = document.createElement('div');
		const containerB = document.createElement('div');
		container.append(containerA, containerB);

		const instantiationService = createCodeEditorServices(disposables);
		const editorA = disposables.add(instantiationService.createInstance(CodeEditorWidget, containerA, { editContext: true }, { contributions: [] }));
		const editorB = disposables.add(instantiationService.createInstance(CodeEditorWidget, containerB, { editContext: true }, { contributions: [] }));
		editorA.setModel(disposables.add(createTextModel('first')));
		editorB.setModel(disposables.add(createTextModel('second')));

		try {
			editorA.focus();
			IME.disable();
			editorB.focus();
			assert.deepStrictEqual([editorA.hasTextFocus(), editorB.hasTextFocus()], [false, true]);

			IME.enable();
			assert.strictEqual(document.activeElement, containerB.querySelector('.native-edit-context'));
		} finally {
			IME.enable();
		}
	});

	test('preserves the documentation link when the cursor limit is reached', () => {
		const prompts: Parameters<INotificationService['prompt']>[] = [];
		const notificationService = new class extends TestNotificationService {
			override prompt(...args: Parameters<INotificationService['prompt']>) {
				prompts.push(args);
				return super.prompt(...args);
			}
		};
		withTestCodeEditor('first\nsecond', {
			multiCursorLimit: 1,
			serviceCollection: new ServiceCollection([INotificationService, notificationService]),
		}, editor => {
			editor.setSelections([new Selection(1, 2, 1, 2), new Selection(2, 2, 2, 2)]);
			assert.strictEqual(prompts.length, 1);
			const [severity, message, choices] = prompts[0];
			assert.ok(message instanceof NotificationText);
			assert.deepStrictEqual({
				severity,
				text: message.toString(),
				links: message.nodes.filter(node => typeof node !== 'string'),
				actions: choices.map(choice => choice.label),
			}, {
				severity: Severity.Warning,
				text: 'The number of cursors has been limited to 1. Consider using find and replace for larger changes or increase the editor multi cursor limit setting.',
				links: [{ label: 'find and replace', href: 'https://code.visualstudio.com/docs/editor/codebasics#_find-and-replace' }],
				actions: ['Find and Replace', 'Increase Multi Cursor Limit'],
			});
		});
	});

	test('cursorShape rounds only line cursors without restarting their blink', () => {
		// Keep animation frames real: a frame queued on a fake clock never runs after restore(),
		// which leaves dom.ts's animation frame scheduler stuck for every later test.
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		const store = disposables.add(new DisposableStore());
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		try {
			const instantiationService = createCodeEditorServices(store);
			const editor = store.add(instantiationService.createInstance(CodeEditorWidget, container, { cursorBlinking: 'blink' }, { contributions: [] }));
			editor.setModel(store.add(createTextModel('test')));
			editor.focus();
			editor.render();

			const cursor = container.querySelector('.cursors-layer > .cursor');
			assert.ok(cursor);
			const getStyle = () => mainWindow.getComputedStyle(cursor);
			const radii = [getStyle().borderRadius];

			clock.tick(750);
			const visibility = [getStyle().visibility];
			editor.updateOptions({ cursorShape: 'rounded' });
			radii.push(getStyle().borderRadius);
			visibility.push(getStyle().visibility);
			clock.tick(250);
			visibility.push(getStyle().visibility);

			editor.updateOptions({ cursorStyle: 'block' });
			radii.push(getStyle().borderRadius);
			editor.updateOptions({ cursorStyle: 'line-thin' });
			radii.push(getStyle().borderRadius);
			editor.updateOptions({ cursorShape: 'square' });
			radii.push(getStyle().borderRadius);

			assert.deepStrictEqual({ radii, visibility }, {
				radii: ['0px', '9999px', '0px', '9999px', '0px'],
				visibility: ['hidden', 'hidden', 'visible'],
			});
		} finally {
			store.dispose();
			clock.restore();
		}
	});

	test('onDidChangeModelDecorations', () => {
		withTestCodeEditor('', {}, (editor, viewModel) => {
			const disposables = new DisposableStore();

			let invoked = false;
			disposables.add(editor.onDidChangeModelDecorations((e) => {
				invoked = true;
			}));

			viewModel.model.deltaDecorations([], [{ range: new Range(1, 1, 1, 1), options: { description: 'test' } }]);

			assert.deepStrictEqual(invoked, true);

			disposables.dispose();
		});
	});

	test('onDidChangeModelLanguage', () => {
		withTestCodeEditor('', {}, (editor, viewModel, instantiationService) => {
			const languageService = instantiationService.get(ILanguageService);
			const disposables = new DisposableStore();
			disposables.add(languageService.registerLanguage({ id: 'testMode' }));

			let invoked = false;
			disposables.add(editor.onDidChangeModelLanguage((e) => {
				invoked = true;
			}));

			viewModel.model.setLanguage('testMode');

			assert.deepStrictEqual(invoked, true);

			disposables.dispose();
		});
	});

	test('onDidChangeModelLanguageConfiguration', () => {
		withTestCodeEditor('', {}, (editor, viewModel, instantiationService) => {
			const languageConfigurationService = instantiationService.get(ILanguageConfigurationService);
			const languageService = instantiationService.get(ILanguageService);
			const disposables = new DisposableStore();
			disposables.add(languageService.registerLanguage({ id: 'testMode' }));
			viewModel.model.setLanguage('testMode');

			let invoked = false;
			disposables.add(editor.onDidChangeModelLanguageConfiguration((e) => {
				invoked = true;
			}));

			disposables.add(languageConfigurationService.register('testMode', {
				brackets: [['(', ')']]
			}));

			assert.deepStrictEqual(invoked, true);

			disposables.dispose();
		});
	});

	test('onDidChangeModelContent', () => {
		withTestCodeEditor('', {}, (editor, viewModel) => {
			const disposables = new DisposableStore();

			let invoked = false;
			disposables.add(editor.onDidChangeModelContent((e) => {
				invoked = true;
			}));

			viewModel.type('hello', 'test');

			assert.deepStrictEqual(invoked, true);

			disposables.dispose();
		});
	});

	test('onDidChangeModelOptions', () => {
		withTestCodeEditor('', {}, (editor, viewModel) => {
			const disposables = new DisposableStore();

			let invoked = false;
			disposables.add(editor.onDidChangeModelOptions((e) => {
				invoked = true;
			}));

			viewModel.model.updateOptions({
				tabSize: 3
			});

			assert.deepStrictEqual(invoked, true);

			disposables.dispose();
		});
	});

	test('issue #145872 - Model change events are emitted before the selection updates', () => {
		withTestCodeEditor('', {}, (editor, viewModel) => {
			const disposables = new DisposableStore();

			let observedSelection: Selection | null = null;
			disposables.add(editor.onDidChangeModelContent((e) => {
				observedSelection = editor.getSelection();
			}));

			viewModel.type('hello', 'test');

			assert.deepStrictEqual(observedSelection, new Selection(1, 6, 1, 6));

			disposables.dispose();
		});
	});

	test('monaco-editor issue #2774 - Wrong order of events onDidChangeModelContent and onDidChangeCursorSelection on redo', () => {
		withTestCodeEditor('', {}, (editor, viewModel) => {
			const disposables = new DisposableStore();

			const calls: string[] = [];
			disposables.add(editor.onDidChangeModelContent((e) => {
				calls.push(`contentchange(${e.changes.reduce<any[]>((aggr, c) => [...aggr, c.text, c.rangeOffset, c.rangeLength], []).join(', ')})`);
			}));
			disposables.add(editor.onDidChangeCursorSelection((e) => {
				calls.push(`cursorchange(${e.selection.positionLineNumber}, ${e.selection.positionColumn})`);
			}));

			viewModel.type('a', 'test');
			viewModel.model.undo();
			viewModel.model.redo();

			assert.deepStrictEqual(calls, [
				'contentchange(a, 0, 0)',
				'cursorchange(1, 2)',
				'contentchange(, 0, 1)',
				'cursorchange(1, 1)',
				'contentchange(a, 0, 0)',
				'cursorchange(1, 2)'
			]);

			disposables.dispose();
		});
	});

	test('issue #146174: Events delivered out of order when adding decorations in content change listener (1 of 2)', () => {
		withTestCodeEditor('', {}, (editor, viewModel) => {
			const disposables = new DisposableStore();

			const calls: string[] = [];
			disposables.add(editor.onDidChangeModelContent((e) => {
				calls.push(`listener1 - contentchange(${e.changes.reduce<any[]>((aggr, c) => [...aggr, c.text, c.rangeOffset, c.rangeLength], []).join(', ')})`);
			}));
			disposables.add(editor.onDidChangeCursorSelection((e) => {
				calls.push(`listener1 - cursorchange(${e.selection.positionLineNumber}, ${e.selection.positionColumn})`);
			}));
			disposables.add(editor.onDidChangeModelContent((e) => {
				calls.push(`listener2 - contentchange(${e.changes.reduce<any[]>((aggr, c) => [...aggr, c.text, c.rangeOffset, c.rangeLength], []).join(', ')})`);
			}));
			disposables.add(editor.onDidChangeCursorSelection((e) => {
				calls.push(`listener2 - cursorchange(${e.selection.positionLineNumber}, ${e.selection.positionColumn})`);
			}));

			viewModel.type('a', 'test');

			assert.deepStrictEqual(calls, ([
				'listener1 - contentchange(a, 0, 0)',
				'listener2 - contentchange(a, 0, 0)',
				'listener1 - cursorchange(1, 2)',
				'listener2 - cursorchange(1, 2)',
			]));

			disposables.dispose();
		});
	});

	test('issue #146174: Events delivered out of order when adding decorations in content change listener (2 of 2)', () => {
		withTestCodeEditor('', {}, (editor, viewModel) => {
			const disposables = new DisposableStore();

			const calls: string[] = [];
			disposables.add(editor.onDidChangeModelContent((e) => {
				calls.push(`listener1 - contentchange(${e.changes.reduce<any[]>((aggr, c) => [...aggr, c.text, c.rangeOffset, c.rangeLength], []).join(', ')})`);
				editor.changeDecorations((changeAccessor) => {
					changeAccessor.deltaDecorations([], [{ range: new Range(1, 1, 1, 1), options: { description: 'test' } }]);
				});
			}));
			disposables.add(editor.onDidChangeCursorSelection((e) => {
				calls.push(`listener1 - cursorchange(${e.selection.positionLineNumber}, ${e.selection.positionColumn})`);
			}));
			disposables.add(editor.onDidChangeModelContent((e) => {
				calls.push(`listener2 - contentchange(${e.changes.reduce<any[]>((aggr, c) => [...aggr, c.text, c.rangeOffset, c.rangeLength], []).join(', ')})`);
			}));
			disposables.add(editor.onDidChangeCursorSelection((e) => {
				calls.push(`listener2 - cursorchange(${e.selection.positionLineNumber}, ${e.selection.positionColumn})`);
			}));

			viewModel.type('a', 'test');

			assert.deepStrictEqual(calls, ([
				'listener1 - contentchange(a, 0, 0)',
				'listener2 - contentchange(a, 0, 0)',
				'listener1 - cursorchange(1, 2)',
				'listener2 - cursorchange(1, 2)',
			]));

			disposables.dispose();
		});
	});

	test('getBottomForLineNumber should handle invalid line numbers gracefully', () => {
		withTestCodeEditor('line1\nline2\nline3', {}, (editor, viewModel) => {
			// Test with lineNumber greater than line count
			const result1 = editor.getBottomForLineNumber(100);
			assert.ok(result1 >= 0, 'Should return a valid position for out-of-bounds line number');

			// Test with lineNumber less than 1
			const result2 = editor.getBottomForLineNumber(0);
			assert.ok(result2 >= 0, 'Should return a valid position for line number 0');

			// Test with negative lineNumber
			const result3 = editor.getBottomForLineNumber(-5);
			assert.ok(result3 >= 0, 'Should return a valid position for negative line number');

			// Test with valid lineNumber should still work
			const result4 = editor.getBottomForLineNumber(2);
			assert.ok(result4 > 0, 'Should return a valid position for valid line number');
		});
	});

	function createProportionalFontEditor(text: string) {
		const container = document.body.appendChild(document.createElement('div'));
		disposables.add(toDisposable(() => container.remove()));
		const instantiationService = createCodeEditorServices(disposables);
		const editor = disposables.add(instantiationService.createInstance(CodeEditorWidget, container, {
			fontFamily: 'sans-serif',
			minimap: { enabled: false },
			dimension: { width: 400, height: 300 },
		}, { contributions: [] }));
		editor.setModel(disposables.add(createTextModel(text)));
		editor.updateOptions({ wordWrap: 'on' });
		return { editor, container };
	}

	test('issue #353970: viewport wrapping fits wide glyphs in a proportional font', () => {
		const text = 'W'.repeat(100) + '漢W'.repeat(30);
		const { editor, container } = createProportionalFontEditor(text);
		editor.render(true);

		function assertFits() {
			const lines = container.querySelectorAll('.view-line');
			const { contentWidth, verticalScrollbarWidth } = editor.getLayoutInfo();
			assert.strictEqual(Array.from(lines, line => line.textContent).join(''), text);
			for (const line of lines) {
				const range = document.createRange();
				range.selectNodeContents(line);
				assert.ok(range.getBoundingClientRect().width <= contentWidth - verticalScrollbarWidth, 'each wrapped line must fit beside the scrollbar');
			}
			assert.strictEqual(editor.getScrollWidth(), contentWidth);
		}

		assertFits();
		editor.layout({ width: 350, height: 300 });
		editor.render(true);
		assertFits();
	});

	test('automatic proportional-font wrapping preserves escaped line feeds and explicit strategy overrides', () => {
		const { editor } = createProportionalFontEditor('"a\\nb"');
		const viewModel = editor._getViewModel()!;
		const lineCounts = [viewModel.getLineCount()];
		editor.updateOptions({ wrapOnEscapedLineFeeds: true });
		lineCounts.push(viewModel.getLineCount());
		editor.layout({ width: 350, height: 300 });
		lineCounts.push(viewModel.getLineCount());
		editor.updateOptions({ wrappingStrategy: 'advanced' });
		lineCounts.push(viewModel.getLineCount());
		editor.updateOptions({ wrappingStrategy: 'simple' });
		lineCounts.push(viewModel.getLineCount());
		assert.deepStrictEqual(lineCounts, [1, 2, 2, 1, 2]);
	});

	test('automatic wrapping avoids DOM measurement for large models, including after a paste', () => {
		const text = 'W'.repeat(100);
		const { editor } = createProportionalFontEditor(text);
		const viewModel = editor._getViewModel()!;
		const firstLineLength = () => viewModel.getLineLength(1);
		const measured = firstLineLength();
		editor.updateOptions({ wrappingStrategy: 'simple' });
		const simple = firstLineLength();
		assert.ok(measured < simple);
		editor.updateOptions({ wrappingStrategy: 'auto' });
		editor.executeEdits('test', [{ range: new Range(1, 1, 1, 1), text: 'W'.repeat(10_000 - text.length) }]);
		const atLimit = firstLineLength();
		editor.executeEdits('test', [{ range: new Range(1, 1, 1, 1), text: 'W' }]);
		const afterPaste = firstLineLength();
		editor.setValue(text + '\n'.repeat(500));
		const manyLines = firstLineLength();
		editor.executeEdits('test', [{ range: new Range(500, 1, 501, 1), text: '' }]);
		const afterDelete = firstLineLength();
		editor.executeEdits('test', [{ range: new Range(500, 1, 500, 1), text: '\n' }]);
		const afterInsert = firstLineLength();
		editor.updateOptions({ wrappingStrategy: 'advanced' });
		const explicit = firstLineLength();
		editor.updateOptions({ wrappingStrategy: 'simple', accessibilitySupport: 'on' });
		assert.deepStrictEqual({ atLimit, afterPaste, manyLines, afterDelete, afterInsert, explicit, accessible: firstLineLength() }, {
			atLimit: measured, afterPaste: simple, manyLines: simple, afterDelete: measured, afterInsert: simple, explicit: measured, accessible: measured
		});
	});

	test('automatic wrapping measures a line only once for a batch of replacements', () => {
		const { editor } = createProportionalFontEditor('start\n' + 'W'.repeat(9_000));
		const viewModel = editor._getViewModel()!;
		const getLineContent = sinon.spy(viewModel.model, 'getLineContent');
		try {
			viewModel.model.applyEdits(Array.from({ length: 999 }, (_, i) => ({
				range: new Range(2, 2 * i + 1, 2, 2 * i + 2),
				text: 'i'
			})));
			assert.deepStrictEqual({ reads: getLineContent.withArgs(2).callCount, wrapped: viewModel.getLineCount() > 2 }, {
				reads: 1, wrapped: true
			});
		} finally {
			getLineContent.restore();
		}
	});

	test('automatic wrapping includes injected text and rewraps untouched lines when decorations change', () => {
		const { editor } = createProportionalFontEditor('W'.repeat(100) + '\nx');
		const viewModel = editor._getViewModel()!;
		const firstLineLength = () => viewModel.getLineLength(1);
		const measured = firstLineLength();
		editor.updateOptions({ wrappingStrategy: 'simple' });
		const simple = firstLineLength();
		assert.ok(measured < simple);
		editor.updateOptions({ wrappingStrategy: 'auto' });

		const range = new Range(2, 1, 2, 2);
		const remaining = 10_000 - viewModel.model.getValueLength();
		editor.createDecorationsCollection([{ range, options: { description: 'test', before: { content: 'W'.repeat(remaining) } } }]);
		const atLimit = firstLineLength();
		const after = editor.createDecorationsCollection([{ range, options: { description: 'test', after: { content: 'W' } } }]);
		const aboveLimit = firstLineLength();
		after.clear();
		const restored = firstLineLength();

		editor.setValue('W');
		editor.createDecorationsCollection([{
			range: new Range(1, 1, 1, 2),
			options: { description: 'test', after: { content: 'W'.repeat(100_000) } }
		}]);
		assert.deepStrictEqual({ atLimit, aboveLimit, restored, largeInjection: firstLineLength() }, {
			atLimit: measured, aboveLimit: simple, restored: measured, largeInjection: simple
		});
	});

	test('automatic wrapping preserves the scrolled viewport across view zone remapping when injected text changes the strategy', () => {
		const { editor } = createProportionalFontEditor(('W'.repeat(100) + '\n').repeat(10) + 'line\n'.repeat(50));
		editor.changeViewZones(accessor => accessor.addZone({ afterLineNumber: 10, heightInPx: 40, domNode: document.createElement('div') }));
		const anchor = 15;
		const offset = () => editor.getScrollTop() - editor.getTopForLineNumber(anchor);
		editor.setScrollTop(editor.getTopForLineNumber(anchor) + 5);
		editor.render(true);

		const decorations = editor.createDecorationsCollection([{
			range: new Range(55, 1, 55, 2),
			options: { description: 'test', after: { content: 'W'.repeat(10_000) } }
		}]);
		editor.render(true);
		const afterAdd = offset();
		decorations.clear();
		editor.render(true);
		assert.deepStrictEqual({ afterAdd, afterRemove: offset() }, { afterAdd: 5, afterRemove: 5 });
	});

	test('issue #146841: widgets do not keep the DOM of a detached view alive', () => {
		const disposables = new DisposableStore();
		const container = document.createElement('div');
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));

		const instantiationService = createCodeEditorServices(disposables);
		const editor = disposables.add(instantiationService.createInstance(CodeEditorWidget, container, {}, { contributions: [] }));
		const model = disposables.add(createTextModel('line1\nline2'));
		editor.setModel(model);

		const contentWidgetNode = document.createElement('div');
		const overflowingContentWidgetNode = document.createElement('div');
		const overlayWidgetNode = document.createElement('div');
		const glyphMarginWidgetNode = document.createElement('div');
		const widgetNodes = [contentWidgetNode, overflowingContentWidgetNode, overlayWidgetNode, glyphMarginWidgetNode];
		editor.addContentWidget({ getId: () => 'test.content', getDomNode: () => contentWidgetNode, getPosition: () => null });
		editor.addContentWidget({ getId: () => 'test.overflowingContent', allowEditorOverflow: true, getDomNode: () => overflowingContentWidgetNode, getPosition: () => null });
		editor.addOverlayWidget({ getId: () => 'test.overlay', getDomNode: () => overlayWidgetNode, getPosition: () => null });
		editor.addGlyphMarginWidget({ getId: () => 'test.glyph', getDomNode: () => glyphMarginWidgetNode, getPosition: () => ({ lane: GlyphMarginLane.Center, zIndex: 0, range: new Range(1, 1, 1, 1) }) });
		const connectedBeforeDetach = widgetNodes.map(node => node.isConnected);

		editor.setModel(null);
		const parentsAfterDetach = widgetNodes.map(node => node.parentElement);

		editor.setModel(model);
		const connectedAfterReattach = widgetNodes.map(node => node.isConnected);

		assert.deepStrictEqual({ connectedBeforeDetach, parentsAfterDetach, connectedAfterReattach }, {
			connectedBeforeDetach: [true, true, true, true],
			parentsAfterDetach: [null, null, null, null],
			connectedAfterReattach: [true, true, true, true],
		});

		disposables.dispose();
	});

	test('mouse down just below an empty line at a sub-pixel editor offset targets that line', () => {
		const container = document.createElement('div');
		container.style.position = 'fixed';
		container.style.top = '0.1px';
		container.style.left = '0';
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));

		const instantiationService = createCodeEditorServices(disposables);
		const editor = disposables.add(instantiationService.createInstance(CodeEditorWidget, container, { lineHeight: 20, padding: { top: 12, bottom: 12 }, minimap: { enabled: false } }, { contributions: [] }));
		editor.setModel(disposables.add(createTextModel('')));
		editor.layout({ width: 400, height: 64 });
		editor.render(true);

		const targets: { type: MouseTargetType; position: Position | null }[] = [];
		disposables.add(editor.onMouseDown(e => targets.push({ type: e.target.type, position: e.target.position })));

		// The empty line spans vertical offsets 12 to 32 of an editor at a fractional page offset. Chromium
		// paints and hit tests the composited lines layer at whole pixels, so at the first whole pixel after
		// the line it hits the `.view-lines` container. The editor's unrounded mouse math still maps that
		// pixel into the line, where hit testing an empty line finds no text.
		const viewLines = container.querySelector<HTMLElement>('.view-lines')!;
		const editorRect = container.querySelector('.monaco-editor')!.getBoundingClientRect();
		const init: MouseEventInit = { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: Math.round(editorRect.left + 200), clientY: Math.floor(editorRect.top + 32) };
		viewLines.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1 }));
		viewLines.dispatchEvent(new PointerEvent('pointerup', init));
		viewLines.dispatchEvent(new MouseEvent('mouseup', init));

		assert.deepStrictEqual(targets, [{ type: MouseTargetType.CONTENT_EMPTY, position: new Position(1, 1) }]);
	});

	test('issue #271597: an overflowing content widget as wide as the window keeps clear of both window edges', () => {
		const container = document.createElement('div');
		container.style.position = 'fixed';
		container.style.top = '0';
		container.style.left = '0';
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));

		const windowWidth = mainWindow.innerWidth;
		const instantiationService = createCodeEditorServices(disposables);
		const editor = disposables.add(instantiationService.createInstance(CodeEditorWidget, container, { fixedOverflowWidgets: true, minimap: { enabled: false } }, { contributions: [] }));
		editor.setModel(disposables.add(createTextModel('line1\nline2\nline3')));
		editor.layout({ width: windowWidth, height: 200 });

		const widgetNode = document.createElement('div');
		widgetNode.style.width = `${windowWidth}px`;
		widgetNode.style.height = '20px';
		editor.addContentWidget({
			getId: () => 'test.wideOverflowingContent',
			allowEditorOverflow: true,
			getDomNode: () => widgetNode,
			getPosition: () => ({ position: new Position(2, 1), preference: [ContentWidgetPositionPreference.BELOW] })
		});
		editor.render(true);

		const rect = widgetNode.getBoundingClientRect();
		assert.deepStrictEqual({ left: rect.left, right: rect.right }, { left: 15, right: windowWidth - 15 });
	});

});
