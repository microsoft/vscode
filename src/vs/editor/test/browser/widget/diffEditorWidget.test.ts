/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension } from '../../../../base/browser/dom.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../base/common/observable.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IAccessibilitySignalService } from '../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { TestAccessibilityService } from '../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { emptyProgressRunner, IEditorProgressService } from '../../../../platform/progress/common/progress.js';
import { MouseTargetType } from '../../../browser/editorBrowser.js';
import { IDiffProviderFactoryService } from '../../../browser/widget/diffEditor/diffProviderFactoryService.js';
import { DiffEditorOptions } from '../../../browser/widget/diffEditor/diffEditorOptions.js';
import { DiffEditorWidget } from '../../../browser/widget/diffEditor/diffEditorWidget.js';
import { DiffEditorViewModel, UnchangedRegion } from '../../../browser/widget/diffEditor/diffEditorViewModel.js';
import { CollapsedCodeOverlayWidget } from '../../../browser/widget/diffEditor/features/hideUnchangedRegionsFeature.js';
import { EditorGutter } from '../../../browser/widget/diffEditor/utils/editorGutter.js';
import { PlaceholderViewZone, RefCounted } from '../../../browser/widget/diffEditor/utils.js';
import { CodeEditorWidget } from '../../../browser/widget/codeEditor/codeEditorWidget.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { LineRange } from '../../../common/core/ranges/lineRange.js';
import { DetailedLineRangeMapping } from '../../../common/diff/rangeMapping.js';
import { EditorContextKeys } from '../../../common/editorContextKeys.js';
import { SymbolKind } from '../../../common/languages.js';
import { instantiateTextModel } from '../../common/testTextModel.js';
import { TestDiffProviderFactoryService } from '../diff/testDiffProviderFactoryService.js';
import { createCodeEditorServices, instantiateTestCodeEditor } from '../testCodeEditor.js';

suite('DiffEditorWidget2', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createDiffEditorServices() {
		const services = new ServiceCollection();
		services.set(IAccessibilitySignalService, new class extends mock<IAccessibilitySignalService>() { }());
		services.set(IEditorProgressService, new class extends mock<IEditorProgressService>() {
			override show() { return emptyProgressRunner; }
		}());
		services.set(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
		return createCodeEditorServices(disposables, services);
	}

	test('both sides expose the effective whitespace toggle state of their diff editor', () => {
		const instantiationService = createDiffEditorServices();
		const contextKeys = disposables.add(instantiationService.createInstance(ContextKeyService));
		instantiationService.stub(IContextKeyService, contextKeys);
		const widget = disposables.add(instantiationService.createInstance(DiffEditorWidget, document.createElement('div'), {
			ignoreTrimWhitespace: false,
			renderGutterMenu: false
		}, {
			originalEditor: { contributions: [] },
			modifiedEditor: { contributions: [] }
		}));
		const readBothSides = () => [widget.getOriginalEditor(), widget.getModifiedEditor()].map(editor =>
			contextKeys.getContext(editor.getContainerDomNode()).getValue(EditorContextKeys.diffEditorShowWhitespaceDifferences.key)
		);

		const initial = readBothSides();
		widget.updateOptions({ ignoreTrimWhitespace: true });
		assert.deepStrictEqual({ initial, updated: readBothSides() }, { initial: [true, true], updated: [false, false] });
	});

	function createSideBySideDiff(originalText: string, modifiedText: string) {
		const instantiationService = createDiffEditorServices();
		const container = document.createElement('div');
		document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		const original = disposables.add(instantiateTextModel(instantiationService, originalText));
		const modified = disposables.add(instantiateTextModel(instantiationService, modifiedText));
		const widget = disposables.add(instantiationService.createInstance(DiffEditorWidget, container, {
			renderGutterMenu: false,
			useInlineViewWhenSpaceIsLimited: false,
			lineHeight: 20
		}, {
			originalEditor: { contributions: [] },
			modifiedEditor: { contributions: [] }
		}));
		const model = disposables.add(RefCounted.create(widget.createViewModel({ original, modified })));
		widget.layout(new Dimension(900, 400));
		widget.setDiffModel(model);
		const frame = () => new Promise<void>(resolve => container.ownerDocument.defaultView!.requestAnimationFrame(() => resolve()));
		const left = widget.getOriginalEditor();
		const right = widget.getModifiedEditor();
		return { widget, container, left, right, modified, frame, instantiationService };
	}

	for (const [original, changed] of [['one', 'one\ntwo'], ['one\ntwo', 'one'], ['one\n', 'one'], ['one', 'one\n']]) {
		test(`reverting a connector at EOF restores ${JSON.stringify(original)} from ${JSON.stringify(changed)}`, async () => {
			const { widget, container, modified, frame } = createSideBySideDiff(original, changed);
			try {
				widget.updateOptions({ curvedConnectors: true });
				await widget.waitForDiff();
				await frame();
				container.querySelector<HTMLElement>('.curved-connectors .action-label')!.click();
				assert.strictEqual(modified.getValue(), original);
				await modified.undo();
				assert.strictEqual(modified.getValue(), changed);
			} finally {
				widget.setDiffModel(null);
			}
		});
	}

	test('independent scrolling applies only to unaligned curved diffs', async () => {
		const content = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
		const { widget, container, left, right, frame } = createSideBySideDiff(content, 'inserted\n' + content);
		widget.updateOptions({ curvedConnectors: true });
		try {
			await widget.waitForDiff();
			await frame();
			right.setScrollTop(420);
			assert.strictEqual(left.getScrollTop(), 400);
			widget.updateOptions({ synchronizeScrolling: false });
			right.setScrollTop(820);
			assert.strictEqual(left.getScrollTop(), 400);
			left.setScrollTop(100);
			assert.strictEqual(right.getScrollTop(), 820);

			widget.updateOptions({ alignChanges: true });
			await frame();
			assert.strictEqual(container.querySelector('.curved-connectors'), null);
			left.setScrollTop(500);
			assert.strictEqual(right.getScrollTop(), 500);
			widget.updateOptions({ alignChanges: false });
			await frame();
			assert.ok(container.querySelector('.curved-connectors'));
			const previous = left.getScrollTop();
			right.setScrollTop(1000);
			assert.strictEqual(left.getScrollTop(), previous);
			widget.updateOptions({ synchronizeScrolling: true });
			await frame();
			assert.strictEqual(left.getScrollTop(), 980);
			widget.updateOptions({ curvedConnectors: false, synchronizeScrolling: false });
			await frame();
			right.setScrollTop(600);
			assert.strictEqual(left.getScrollTop(), 600);
		} finally {
			widget.setDiffModel(null);
		}
	});

	test('independent scrolling only renders controls for visible endpoints', async () => {
		const lines = (side: string) => Array.from({ length: 200 }, (_, i) => `${i} ${side}\nunchanged ${i}\ncontext ${i}`).join('\n');
		const { widget, container, left, right, frame } = createSideBySideDiff(lines('old'), lines('new'));
		widget.updateOptions({ curvedConnectors: true, synchronizeScrolling: false });
		try {
			await widget.waitForDiff();
			right.setScrollTop(right.getTopForLineNumber(550));
			await frame();
			assert.strictEqual(left.getScrollTop(), 0);
			const count = container.querySelectorAll('.curved-connectors .modify').length;
			assert.ok(count > 7 && count <= 16, `Expected two viewports of changes, got ${count}`);
			const controls = [...container.querySelectorAll<HTMLElement>('.curved-connectors .connector-actions')];
			assert.ok(controls.some(c => c.inert) && controls.some(c => !c.inert));
			for (const control of controls) {
				const top = parseFloat(control.style.top);
				assert.strictEqual(control.inert, top < 0 || top >= left.getLayoutInfo().height);
			}
			right.setScrollTop(0);
			await frame();
			assert.strictEqual(container.querySelector('.curved-connectors .connector-actions[inert]'), null);
			const first = container.querySelector<HTMLElement>('.curved-connectors .action-label')!;
			first.focus();
			assert.strictEqual(document.activeElement, first);
			left.setScrollTop(left.getTopForLineNumber(550));
			await frame();
			assert.ok(left.hasTextFocus());
		} finally {
			widget.setDiffModel(null);
		}
	});

	test('curved replacements share a line tint and mark word edits on the correct side', async () => {
		const { widget, container, left, right, frame } = createSideBySideDiff(
			'const total = base;\nsame\nconst fee = amount + tax;',
			'const total = base + tax;\nsame\nconst fee = amount;',
		);
		try {
			widget.updateOptions({ curvedConnectors: true });
			await widget.waitForDiff();
			await frame();
			left.render(true);
			right.render(true);
			assert.strictEqual(container.querySelectorAll('.curved-connectors .modify').length, 2);
			assert.ok(container.querySelector('.original .line-modify'));
			assert.ok(container.querySelector('.modified .line-modify'));
			assert.ok(container.querySelector('.original .char-insert.diff-range-empty'));
			assert.ok(container.querySelector('.original .char-delete:not(.diff-range-empty)'));
			assert.ok(container.querySelector('.modified .char-delete.diff-range-empty'));
			assert.ok(container.querySelector('.modified .char-insert:not(.diff-range-empty)'));
			for (const edges of container.querySelectorAll('.connector-edges')) {
				const d = edges.getAttribute('d')!;
				assert.strictEqual(d.split('M').length, 3);
				assert.doesNotMatch(d, /[VZ]/);
			}
			widget.updateOptions({ curvedConnectors: false });
			await frame();
			assert.strictEqual(container.querySelector('.line-modify'), null);
			assert.ok(container.querySelector('.original .line-delete'));
			assert.ok(container.querySelector('.modified .line-insert'));
		} finally {
			widget.setDiffModel(null);
		}
	});

	test('curved diffs extend only changes that reach the first column into the margin', async () => {
		const { widget, container, frame, right } = createSideBySideDiff(
			'let fee = 3;\nunchanged\nconst price = 3;',
			'const fee = 3;\nunchanged\nconst price = 4;',
		);
		try {
			widget.updateOptions({ curvedConnectors: true });
			await widget.waitForDiff();
			await frame();
			right.render(true);
			assert.strictEqual(container.querySelectorAll('.connector-divider').length, 2);
			assert.strictEqual(container.querySelectorAll('.modified .connector-line-start').length, 1);
			assert.strictEqual(container.querySelector('.original .connector-line-start'), null);
			widget.updateOptions({ alignChanges: true });
			await frame();
			assert.strictEqual(container.querySelector('.connector-divider, .connector-line-start'), null);
		} finally {
			widget.setDiffModel(null);
		}
	});

	test('unchanged region controls follow the original line numbers in curved diffs', async () => {
		const context = Array.from({ length: 25 }, (_, i) => `line ${i}`).join('\n');
		const { widget, container, left, right, frame } = createSideBySideDiff(`${context}\nbefore`, `${context}\nafter`);
		try {
			const normalMargins = [left, right].map(editor => editor.getLayoutInfo().glyphMarginWidth);
			widget.updateOptions({ curvedConnectors: true, hideUnchangedRegions: { enabled: true } });
			await widget.waitForDiff();
			await frame();
			const control = () => container.querySelector<HTMLElement>('.original .diff-hidden-lines .numbers-on-right .default-control');
			assert.ok(control());
			assert.ok(container.querySelector('.curved-connectors .collapsed-region'));
			const edges = container.querySelector('.curved-connectors .collapsed-region-edges')!.getAttribute('d')!;
			assert.strictEqual(edges.split('M').length, 3);
			assert.ok(!edges.includes('Z'));
			assert.strictEqual(container.querySelector('.modified .numbers-on-right'), null);
			widget.updateOptions({ leftLineNumbersOnRight: false });
			await frame();
			assert.strictEqual(control(), null);
			widget.updateOptions({ leftLineNumbersOnRight: true });
			await frame();
			const toggle = control()!;
			assert.deepStrictEqual([toggle.tabIndex, toggle.getAttribute('aria-expanded')], [0, 'false']);
			toggle.focus();
			toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			await frame();
			left.render(true);
			right.render(true);
			assert.strictEqual(container.querySelector('.diff-hidden-lines, .curved-connectors .collapsed-region'), null);
			const layout = left.getLayoutInfo();
			assert.strictEqual(layout.contentLeft, layout.verticalScrollbarWidth + 6);
			assert.strictEqual(left.getScrolledVisiblePosition({ lineNumber: 1, column: 1 })!.left, layout.contentLeft);
			assert.strictEqual(layout.decorationsLeft, layout.contentLeft + layout.contentWidth);
			assert.strictEqual(right.getLayoutInfo().lineNumbersLeft, 0);
			for (const editor of [left, right]) {
				const fold = editor.getDomNode()!.querySelector('.fold-unchanged')!.getBoundingClientRect();
				const target = editor.getTargetAtClientPoint(fold.left + fold.width / 2, fold.top + fold.height / 2);
				assert.strictEqual(target?.type, MouseTargetType.GUTTER_LINE_DECORATIONS);
			}
			widget.updateOptions({ alignChanges: true });
			await frame();
			assert.deepStrictEqual([left, right].map(editor => editor.getLayoutInfo().glyphMarginWidth), normalMargins);
		} finally {
			widget.setDiffModel(null);
		}
	});

	test('curved connectors preserve both editors, native changes and view zones across live toggles', async () => {
		const { widget, container, left, right, modified, frame } = createSideBySideDiff(
			'one\ntwo\nthree\nfour\nfive', 'one\nadded\nalso added\ntwo\nthree\nfive',
		);
		try {
			await widget.waitForDiff();
			assert.strictEqual(container.querySelector('.curved-connectors'), null);
			const changes = widget.getLineChanges();
			const initial = left.getTopForLineNumber(2);
			const originalNumbersLeft = left.getLayoutInfo().lineNumbersLeft;
			widget.updateOptions({ curvedConnectors: true });
			await frame();
			assert.strictEqual(left.getTopForLineNumber(2), 20);
			assert.strictEqual(right.getTopForLineNumber(4), 60);
			assert.ok(initial > left.getTopForLineNumber(2));
			assert.strictEqual(container.querySelectorAll('.curved-connectors .connector-edges').length, 2);
			assert.strictEqual(container.querySelectorAll('.curved-connectors .action-label').length, 2);
			assert.ok(container.querySelector('.curved-connectors .insert')!.getAttribute('d')!.startsWith('M0 19 '));
			assert.strictEqual(container.querySelector('.diff-insert-boundary')?.getBoundingClientRect().height, 2);
			assert.strictEqual(container.querySelector('.diff-delete-boundary')?.getBoundingClientRect().height, 2);
			assert.ok(container.querySelector('.curved-connectors .delete'));
			assert.deepStrictEqual(widget.getLineChanges(), changes);
			const layout = left.getLayoutInfo();
			assert.strictEqual(layout.glyphMarginLeft, layout.verticalScrollbarWidth);
			assert.strictEqual(layout.viewportColumn, Math.floor((layout.contentWidth - 2) / left.getOption(EditorOption.fontInfo).typicalHalfwidthCharacterWidth));
			assert.strictEqual(left.getOption(EditorOption.folding), false);
			assert.strictEqual(right.getOption(EditorOption.folding), false);
			assert.ok(container.querySelector('.curved-connectors > .monaco-sash'));
			assert.ok(layout.lineNumbersLeft > layout.contentLeft + layout.contentWidth);
			assert.ok(layout.lineNumbersLeft + layout.lineNumbersWidth <= layout.width);
			assert.ok(right.getLayoutInfo().lineNumbersLeft < right.getLayoutInfo().contentLeft);
			left.render(true);
			const number = left.getDomNode()!.querySelector('.line-numbers')!.getBoundingClientRect();
			assert.strictEqual(left.getTargetAtClientPoint(number.right - 10, number.top + 8)?.type, MouseTargetType.GUTTER_LINE_NUMBERS);
			widget.updateOptions({ leftLineNumbersOnRight: false });
			assert.strictEqual(left.getLayoutInfo().lineNumbersLeft, layout.verticalScrollbarWidth + layout.glyphMarginWidth);
			assert.ok(container.querySelector('.curved-connectors'));
			widget.updateOptions({ leftLineNumbersOnRight: true });

			const zone = document.createElement('div');
			left.changeViewZones(a => a.addZone({ afterLineNumber: 2, heightInPx: 37, domNode: zone }));
			await frame();
			assert.strictEqual(left.getTopForLineNumber(4), 97);
			assert.ok(container.querySelector('.curved-connectors .delete')!.getAttribute('d')!.startsWith('M0 97 '));
			widget.updateOptions({ renderSideBySide: false });
			assert.strictEqual(container.querySelector('.curved-connectors'), null);
			assert.ok(left.getLayoutInfo().lineNumbersLeft <= left.getLayoutInfo().contentLeft);
			widget.updateOptions({ renderSideBySide: true, curvedConnectors: false });
			await frame();
			assert.strictEqual(left, widget.getOriginalEditor());
			assert.strictEqual(right, widget.getModifiedEditor());
			assert.strictEqual(container.querySelector('.curved-connectors'), null);
			assert.strictEqual(left.getTopForLineNumber(2), initial);
			assert.strictEqual(left.getLayoutInfo().lineNumbersLeft, originalNumbersLeft);
			assert.strictEqual(left.getLayoutInfo().glyphMarginLeft, 0);
			assert.ok(zone.isConnected);
			widget.updateOptions({ curvedConnectors: true });
			await frame();
			left.focus();
			container.querySelector<HTMLElement>('.curved-connectors .action-label')!.click();
			assert.ok(right.hasTextFocus());
			assert.strictEqual(modified.getValue(), 'one\ntwo\nthree\nfive');
			await modified.undo();
			assert.strictEqual(modified.getValue(), 'one\nadded\nalso added\ntwo\nthree\nfive');
		} finally {
			widget.setDiffModel(null);
		}
	});

	test('Space on a collapsed breadcrumb focuses the corresponding line in the invoking pane', async () => {
		const text = 'one\ntwo\nthree\nfour\nfive';
		const { instantiationService, widget, container, left } = createSideBySideDiff(text, text);
		try {
			await widget.waitForDiff();
			const region = new UnchangedRegion(2, 10, 3, 0, 0);
			const zone = new PlaceholderViewZone(constObservable(1), CollapsedCodeOverlayWidget.height);
			const source = {
				getBreadcrumbItems: () => [{ name: 'example', kind: SymbolKind.Function, startLineNumber: 11 }],
				getAt: () => [],
				dispose() { }
			};
			let revealed: number | undefined;
			disposables.add(instantiationService.createInstance(CollapsedCodeOverlayWidget, left, zone, region,
				region.originalUnchangedRange, false, source, line => revealed = line, constObservable(1), undefined, false));
			const crumb = container.querySelector<HTMLElement>('.breadcrumb-item')!;
			assert.deepStrictEqual([crumb.tabIndex, crumb.getAttribute('role')], [0, 'button']);
			crumb.focus();
			zone.onDomNodeTop(-1000);
			assert.ok(crumb.closest('[inert]'));
			assert.ok(left.hasTextFocus());
			zone.onDomNodeTop(20);
			crumb.focus();
			crumb.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
			assert.deepStrictEqual([revealed, left.getPosition()?.lineNumber, left.hasTextFocus()], [11, 3, true]);
		} finally {
			widget.setDiffModel(null);
		}
	});

	for (const renderSideBySide of [true, false]) {
		test(`compact disclosures expand and collapse with a persistent keyboard target (side by side: ${renderSideBySide})`, async () => {
			const instantiationService = createDiffEditorServices();
			const container = document.createElement('div');
			document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			const lines = Array.from({ length: 40 }, (_, i) => `const value${i} = ${i};`);
			const original = disposables.add(instantiateTextModel(instantiationService, lines.join('\n')));
			lines[20] = 'const value20 = 100;';
			const modified = disposables.add(instantiateTextModel(instantiationService, lines.join('\n')));
			const widget = disposables.add(instantiationService.createInstance(DiffEditorWidget, container, {
				renderSideBySide,
				renderGutterMenu: false,
				useInlineViewWhenSpaceIsLimited: false,
				hideUnchangedRegions: { enabled: true, contextLineCount: 2, minimumLineCount: 4 },
			}, {
				variant: 'compact',
				originalEditor: { contributions: [] },
				modifiedEditor: { contributions: [] },
			}));
			const model = disposables.add(RefCounted.create(widget.createViewModel({ original, modified })));
			widget.layout(new Dimension(800, 500));
			widget.setDiffModel(model);
			try {
				await widget.waitForDiff();
				assert.ok(model.object instanceof DiffEditorViewModel);
				const region = model.object.unchangedRegions.get()[0];
				const toggle = container.querySelector<HTMLElement>('.editor.modified .disclosure-toggle')!;
				const initiallyHidden = region.getHiddenModifiedRange(undefined).length;
				toggle.focus();
				toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
				const expanded = {
					hiddenLines: region.getHiddenModifiedRange(undefined).length,
					ariaExpanded: toggle.getAttribute('aria-expanded'),
					retainsFocus: document.activeElement === toggle,
					retainsControl: toggle.isConnected,
				};
				toggle.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
				assert.deepStrictEqual({
					expanded,
					collapsedHiddenLines: region.getHiddenModifiedRange(undefined).length,
					collapsedAriaExpanded: toggle.getAttribute('aria-expanded'),
				}, {
					expanded: { hiddenLines: 0, ariaExpanded: 'true', retainsFocus: true, retainsControl: true },
					collapsedHiddenLines: initiallyHidden,
					collapsedAriaExpanded: 'false',
				});
			} finally {
				widget.setDiffModel(null);
			}
		});
	}

	suite('width based layout', () => {
		test('commits temporary inline when smoothly enlarging from automatic inline', () => {
			const options = new DiffEditorOptions({
				renderSideBySide: true,
				renderSideBySideInlineBreakpoint: 900,
				useInlineViewWhenSpaceIsLimited: true,
			}, new TestAccessibilityService());

			options.setWidth(1000);
			const initiallySideBySide = options.renderSideBySide.get();
			options.setWidth(800, 1000);
			const inlineDuringResize = options.renderSideBySide.get();
			const temporaryInlineAfterShrinking = options.temporaryInlineMode.get();
			options.setWidth(1000, 1000);
			const restoredDuringResize = options.renderSideBySide.get();
			options.setWidth(800, 1000);
			const temporaryInlineAfterEndingNarrow = options.temporaryInlineMode.get();
			options.setWidth(1000, 800);
			const wideAfterInlineWasCommitted = options.renderSideBySide.get();
			const temporaryInlineMode = options.temporaryInlineMode.get();
			options.setWidth(800);
			const temporaryInlineAfterBecomingNarrow = options.temporaryInlineMode.get();
			options.setWidth(1000, 800);
			options.resetWidthBasedLayout();
			const wideAfterResettingAutomatic = options.renderSideBySide.get();
			options.setWidth(800);
			const automaticInlineResult = options.renderSideBySideInAutomaticMode.get();
			options.setWidth(1000);
			const automaticSideBySideResult = options.renderSideBySideInAutomaticMode.get();
			options.updateOptions({ renderSideBySide: false });
			options.updateOptions({ renderSideBySide: true });

			assert.deepStrictEqual({
				initiallySideBySide,
				inlineDuringResize,
				temporaryInlineAfterShrinking,
				restoredDuringResize,
				temporaryInlineAfterEndingNarrow,
				wideAfterInlineWasCommitted,
				temporaryInlineMode,
				temporaryInlineAfterBecomingNarrow,
				wideAfterResettingAutomatic,
				automaticInlineResult,
				automaticSideBySideResult,
				wideAfterExplicitlyRestoringAuto: options.renderSideBySide.get(),
			}, {
				initiallySideBySide: true,
				inlineDuringResize: false,
				temporaryInlineAfterShrinking: false,
				restoredDuringResize: true,
				temporaryInlineAfterEndingNarrow: false,
				wideAfterInlineWasCommitted: false,
				temporaryInlineMode: true,
				temporaryInlineAfterBecomingNarrow: false,
				wideAfterResettingAutomatic: true,
				automaticInlineResult: false,
				automaticSideBySideResult: true,
				wideAfterExplicitlyRestoringAuto: true,
			});
		});

		test('keeps auto layout after a non-resize layout change', () => {
			const options = new DiffEditorOptions({
				renderSideBySide: true,
				renderSideBySideInlineBreakpoint: 900,
				useInlineViewWhenSpaceIsLimited: true,
			}, new TestAccessibilityService());

			options.setWidth(800);
			const narrow = options.renderSideBySide.get();
			options.setWidth(1000);

			assert.deepStrictEqual({
				narrow,
				wideAfterLayoutChange: options.renderSideBySide.get(),
			}, {
				narrow: false,
				wideAfterLayoutChange: true,
			});
		});
	});

	suite('UnchangedRegion', () => {
		function serialize(regions: UnchangedRegion[]): unknown {
			return regions.map(r => `${r.originalUnchangedRange} - ${r.modifiedUnchangedRange}`);
		}

		test('Everything changed', () => {
			assert.deepStrictEqual(serialize(UnchangedRegion.fromDiffs(
				[new DetailedLineRangeMapping(new LineRange(1, 10), new LineRange(1, 10), [])],
				10,
				10,
				3,
				3,
			)), []);
		});

		test('Nothing changed', () => {
			assert.deepStrictEqual(serialize(UnchangedRegion.fromDiffs(
				[],
				10,
				10,
				3,
				3,
			)), [
				'[1,11) - [1,11)'
			]);
		});

		test('Change in the middle', () => {
			assert.deepStrictEqual(serialize(UnchangedRegion.fromDiffs(
				[new DetailedLineRangeMapping(new LineRange(50, 60), new LineRange(50, 60), [])],
				100,
				100,
				3,
				3,
			)), ([
				'[1,47) - [1,47)',
				'[63,101) - [63,101)'
			]));
		});

		test('Change at the end', () => {
			assert.deepStrictEqual(serialize(UnchangedRegion.fromDiffs(
				[new DetailedLineRangeMapping(new LineRange(99, 100), new LineRange(100, 100), [])],
				100,
				100,
				3,
				3,
			)), (['[1,96) - [1,96)']));
		});
	});

	suite('EditorGutter', () => {
		test('lays out its items as the editor scrolls without reading its height', () => {
			const instantiationService = createCodeEditorServices(disposables);
			const model = disposables.add(instantiateTextModel(instantiationService, Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n')));
			const editor = disposables.add(instantiateTestCodeEditor(instantiationService, model, { envConfig: { outerWidth: 400, outerHeight: 200 } }));
			assert.ok(editor instanceof CodeEditorWidget);
			// Reading it would force a layout on every scroll event.
			const domNode = document.createElement('div');
			let heightReads = 0;
			Object.defineProperty(domNode, 'clientHeight', { get: () => { heightReads++; return 200; } });
			let layouts = 0;
			disposables.add(new EditorGutter(editor, domNode, {
				getIntersectingGutterItems: () => [{ id: 'all', range: new LineRange(1, 301) }],
				createView: () => ({ layout: () => { layouts++; }, dispose: () => { } }),
			}));

			heightReads = 0;
			layouts = 0;
			for (let i = 1; i <= 10; i++) {
				editor.setScrollTop(i * 40);
			}
			assert.deepStrictEqual({ layouts, heightReads }, { layouts: 10, heightReads: 0 });
		});
	});
});
