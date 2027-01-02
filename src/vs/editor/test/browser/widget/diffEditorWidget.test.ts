/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Dimension } from '../../../../base/browser/dom.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IAccessibilitySignalService } from '../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { TestAccessibilityService } from '../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { emptyProgressRunner, IEditorProgressService } from '../../../../platform/progress/common/progress.js';
import { IDiffProviderFactoryService } from '../../../browser/widget/diffEditor/diffProviderFactoryService.js';
import { DiffEditorOptions } from '../../../browser/widget/diffEditor/diffEditorOptions.js';
import { DiffEditorWidget } from '../../../browser/widget/diffEditor/diffEditorWidget.js';
import { DiffEditorViewModel, UnchangedRegion } from '../../../browser/widget/diffEditor/diffEditorViewModel.js';
import { EditorGutter } from '../../../browser/widget/diffEditor/utils/editorGutter.js';
import { RefCounted } from '../../../browser/widget/diffEditor/utils.js';
import { CodeEditorWidget } from '../../../browser/widget/codeEditor/codeEditorWidget.js';
import { LineRange } from '../../../common/core/ranges/lineRange.js';
import { DetailedLineRangeMapping } from '../../../common/diff/rangeMapping.js';
import { EditorContextKeys } from '../../../common/editorContextKeys.js';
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

	suite('word wrap', () => {
		function createDiffEditor(width: number, wordWrap: 'on' | 'off' = 'on') {
			const services = new ServiceCollection();
			services.set(IAccessibilitySignalService, new class extends mock<IAccessibilitySignalService>() { }());
			services.set(IEditorProgressService, new class extends mock<IEditorProgressService>() {
				override show() { return emptyProgressRunner; }
			}());
			services.set(IDiffProviderFactoryService, new TestDiffProviderFactoryService());
			const instantiationService = createCodeEditorServices(disposables, services);
			const container = document.createElement('div');
			container.style.width = `${width}px`;
			document.body.appendChild(container);
			disposables.add(toDisposable(() => container.remove()));
			const widget = disposables.add(instantiationService.createInstance(DiffEditorWidget, container, {
				renderGutterMenu: false,
				wordWrap,
				useInlineViewWhenSpaceIsLimited: true,
				renderSideBySideInlineBreakpoint: 900,
			}, {
				originalEditor: { contributions: [] },
				modifiedEditor: { contributions: [] },
			}));
			const lines = Array.from({ length: 10 }, (_, i) => `const value${i} = '${'x'.repeat(300)}';`);
			const original = disposables.add(instantiateTextModel(instantiationService, lines.join('\n')));
			lines[5] = 'const value5 = 5;';
			const modified = disposables.add(instantiateTextModel(instantiationService, lines.join('\n')));
			const model = disposables.add(RefCounted.create(widget.createViewModel({ original, modified })));
			widget.setDiffModel(model);
			return widget;
		}

		function isOriginalEditorWrapping(widget: DiffEditorWidget): boolean {
			return widget.getOriginalEditor().getLayoutInfo().isViewportWrapping;
		}

		test('original editor wraps again after the diff editor was rendered inline', () => {
			const widget = createDiffEditor(0);
			try {
				const initiallyInline = !widget.renderSideBySide;
				widget.layout(new Dimension(1200, 500));
				const sideBySide = isOriginalEditorWrapping(widget);
				widget.layout(new Dimension(800, 500));
				const inline = isOriginalEditorWrapping(widget);
				widget.layout(new Dimension(1200, 500));

				assert.deepStrictEqual({
					initiallyInline,
					sideBySide,
					inline,
					sideBySideAgain: isOriginalEditorWrapping(widget),
				}, {
					initiallyInline: true,
					sideBySide: true,
					inline: false,
					sideBySideAgain: true,
				});
			} finally {
				widget.setDiffModel(null);
			}
		});

		test('word wrap override of the original editor is restored after the diff editor was rendered inline', () => {
			const widget = createDiffEditor(1200, 'off');
			try {
				widget.layout(new Dimension(1200, 500));
				widget.getOriginalEditor().updateOptions({ wordWrapOverride2: 'on' });
				widget.layout(new Dimension(800, 500));
				widget.layout(new Dimension(1200, 500));

				assert.deepStrictEqual({
					wordWrapOverride2: widget.getOriginalEditor().getRawOptions().wordWrapOverride2,
					isWrapping: isOriginalEditorWrapping(widget),
				}, {
					wordWrapOverride2: 'on',
					isWrapping: true,
				});
			} finally {
				widget.setDiffModel(null);
			}
		});
	});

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
