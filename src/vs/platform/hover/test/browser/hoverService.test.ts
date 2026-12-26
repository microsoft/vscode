/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { timeout } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { HoverService } from '../../browser/hoverService.js';
import { IHoverService, WorkbenchHoverDelegate } from '../../browser/hover.js';
import { QuickInputHoverDelegate } from '../../../quickinput/browser/quickInput.js';
import { HoverWidget } from '../../browser/hoverWidget.js';
import { IContextMenuService } from '../../../contextview/browser/contextView.js';
import { IKeybindingService } from '../../../keybinding/common/keybinding.js';
import { ILayoutService } from '../../../layout/browser/layoutService.js';
import { IAccessibilityService } from '../../../accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../accessibility/test/common/testAccessibilityService.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { NoMatchingKb } from '../../../keybinding/common/keybindingResolver.js';
import { IMarkdownRendererService } from '../../../markdown/browser/markdownRenderer.js';
import type { IHoverWidget, IManagedHover } from '../../../../base/browser/ui/hover/hover.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { AnchorAlignment, AnchorPosition } from '../../../../base/common/layout.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import '../../browser/hover.css';

suite('HoverService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let hoverService: HoverService;
	let fixture: HTMLElement;
	let instantiationService: TestInstantiationService;

	setup(() => {
		fixture = document.createElement('div');
		mainWindow.document.body.appendChild(fixture);
		store.add(toDisposable(() => fixture.remove()));

		instantiationService = store.add(new TestInstantiationService());

		const configurationService = new TestConfigurationService();
		configurationService.setUserConfiguration('workbench.hover.delay', 0);
		configurationService.setUserConfiguration('workbench.hover.reducedDelay', 0);
		instantiationService.stub(IConfigurationService, configurationService);

		instantiationService.stub(IContextMenuService, {
			onDidShowContextMenu: Event.None
		});

		instantiationService.stub(IKeybindingService, {
			mightProducePrintableCharacter() { return false; },
			softDispatch() { return NoMatchingKb; },
			lookupKeybinding() { return undefined; },
			resolveKeyboardEvent() {
				return {
					getLabel() { return ''; },
					getAriaLabel() { return ''; },
					getElectronGlobalShortcutAccelerator() { return null; },
					getElectronMenuAccelerator() { return null; },
					getUserSettingsLabel() { return null; },
					isWYSIWYG() { return false; },
					hasMultipleChords() { return false; },
					getDispatchChords() { return [null]; },
					getSingleModifierDispatchChords() { return []; },
					getChords() { return []; }
				};
			}
		});

		instantiationService.stub(ILayoutService, {
			activeContainer: fixture,
			mainContainer: fixture,
			getContainer() { return fixture; },
			onDidLayoutContainer: Event.None
		});

		instantiationService.stub(IAccessibilityService, new TestAccessibilityService());

		instantiationService.stub(IMarkdownRendererService, {
			render() { return { element: document.createElement('div'), dispose() { } }; },
			setDefaultCodeBlockRenderer() { }
		});

		hoverService = store.add(instantiationService.createInstance(HoverService));
		instantiationService.stub(IHoverService, hoverService);
	});

	// #region Helper functions

	function createTarget(): HTMLElement {
		const target = document.createElement('div');
		target.style.width = '100px';
		target.style.height = '100px';
		fixture.appendChild(target);
		return target;
	}

	function showHover(content: string, target?: HTMLElement, options?: Partial<Parameters<typeof hoverService.showInstantHover>[0]>): IHoverWidget {
		const hover = hoverService.showInstantHover({
			content,
			target: target ?? createTarget(),
			...options
		});
		assert.ok(hover, `Hover with content "${content}" should be created`);
		return hover;
	}

	function asHoverWidget(hover: IHoverWidget): HoverWidget {
		return hover as HoverWidget;
	}

	/**
	 * Checks if a hover's DOM node is present in the document.
	 */
	function isInDOM(hover: IHoverWidget): boolean {
		return mainWindow.document.body.contains(asHoverWidget(hover).domNode);
	}

	/**
	 * Asserts that a hover is in the DOM.
	 */
	function assertInDOM(hover: IHoverWidget, message?: string): void {
		assert.ok(isInDOM(hover), message ?? 'Hover should be in the DOM');
	}

	/**
	 * Asserts that a hover is NOT in the DOM.
	 */
	function assertNotInDOM(hover: IHoverWidget, message?: string): void {
		assert.ok(!isInDOM(hover), message ?? 'Hover should not be in the DOM');
	}

	/**
	 * Creates a nested hover by appending a target element inside the parent hover's DOM.
	 */
	function createNestedHover(parentHover: IHoverWidget, content: string): IHoverWidget {
		const nestedTarget = document.createElement('div');
		asHoverWidget(parentHover).domNode.appendChild(nestedTarget);
		return showHover(content, nestedTarget);
	}

	/**
	 * Creates a chain of nested hovers up to the specified depth.
	 * Returns the array of hovers from outermost to innermost.
	 */
	function createHoverChain(depth: number): HoverWidget[] {
		const hovers: HoverWidget[] = [];
		let currentTarget: HTMLElement = createTarget();

		for (let i = 0; i < depth; i++) {
			const hover = hoverService.showInstantHover({
				content: `Hover ${i + 1}`,
				target: currentTarget
			});
			if (!hover) {
				break;
			}
			hovers.push(asHoverWidget(hover));
			currentTarget = document.createElement('div');
			asHoverWidget(hover).domNode.appendChild(currentTarget);
		}

		return hovers;
	}

	function disposeHovers(hovers: HoverWidget[]): void {
		for (const h of [...hovers].reverse()) {
			h?.dispose();
		}
	}

	// #endregion

	suite('showInstantHover', () => {
		test('should not show hover with empty content', () => {
			const target = createTarget();
			const hover = hoverService.showInstantHover({
				content: '',
				target
			});

			assert.strictEqual(hover, undefined, 'Hover should not be created for empty content');
		});

		test('should align the right edge of a hover with its target', () => {
			const target = createTarget();
			target.getBoundingClientRect = () => new DOMRect(300, 100, 100, 20);
			const hover = showHover('Right aligned hover', target, {
				position: {
					hoverPosition: HoverPosition.BELOW,
					anchorAlignment: AnchorAlignment.RIGHT,
				},
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			Object.defineProperty(hoverWidget.domNode, 'clientWidth', { configurable: true, value: 200 });

			hoverWidget.layout();

			assert.strictEqual(hoverWidget.x, 198);
			hover.dispose();
		});

		test('should centre the hover pointer on its target for odd and even hover widths', () => {
			const target = createTarget();
			target.getBoundingClientRect = () => new DOMRect(300, 100, 100, 20);
			const hover = showHover('Pointer centering', target, {
				position: { hoverPosition: HoverPosition.BELOW },
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			const pointer = hoverWidget.domNode.parentElement?.querySelector<HTMLElement>('.workbench-hover-pointer');
			assert.ok(pointer);

			const pointerOriginFor = (clientWidth: number) => {
				Object.defineProperty(hoverWidget.domNode, 'clientWidth', { configurable: true, value: clientWidth });
				hoverWidget.layout();
				return hoverWidget.x + Number.parseFloat(pointer.style.left);
			};

			// An even width halves exactly, so it pins the caret's own half width.
			const evenOrigin = pointerOriginFor(200);
			const caretHalfWidth = 350 - evenOrigin;
			const oddOrigin = pointerOriginFor(201);

			assert.deepStrictEqual({
				caretHalfWidth,
				evenWidthCaretCentre: evenOrigin + caretHalfWidth,
				oddWidthCaretCentre: oddOrigin + caretHalfWidth
			}, {
				caretHalfWidth: 3,
				evenWidthCaretCentre: 350,
				oddWidthCaretCentre: 350
			});
			hover.dispose();
		});

		test('should centre the hover pointer vertically for odd hover heights', () => {
			const target = createTarget();
			target.getBoundingClientRect = () => new DOMRect(300, 100, 100, 200);
			const hover = showHover('Pointer centering', target, {
				position: { hoverPosition: HoverPosition.RIGHT },
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			const pointer = hoverWidget.domNode.parentElement?.querySelector<HTMLElement>('.workbench-hover-pointer');
			assert.ok(pointer);

			const pointerTopFor = (clientHeight: number) => {
				Object.defineProperty(hoverWidget.domNode, 'clientHeight', { configurable: true, value: clientHeight });
				hoverWidget.layout();
				return Number.parseFloat(pointer.style.top);
			};

			const evenTop = pointerTopFor(40);
			const caretHalfHeight = 20 - evenTop;
			const oddTop = pointerTopFor(41);

			assert.deepStrictEqual({
				caretHalfHeight,
				evenHeightCaretCentre: evenTop + caretHalfHeight,
				oddHeightCaretCentre: oddTop + caretHalfHeight
			}, {
				caretHalfHeight: 3,
				evenHeightCaretCentre: 20,
				oddHeightCaretCentre: 20.5
			});
			hover.dispose();
		});

		test('should position the hover next to the part of the target visible within the clipping element', () => {
			const layoutHoverX = (clippingRect?: DOMRect) => {
				const target = createTarget();
				target.getBoundingClientRect = () => new DOMRect(0, 100, 300, 22);
				let clippingElement: HTMLElement | undefined;
				if (clippingRect) {
					clippingElement = createTarget();
					clippingElement.getBoundingClientRect = () => clippingRect;
				}

				const hover = showHover('Clipped target', target, {
					position: { hoverPosition: HoverPosition.RIGHT, clippingElement },
					appearance: { showPointer: true }
				});
				const hoverWidget = asHoverWidget(hover);
				Object.defineProperty(hoverWidget.domNode, 'clientWidth', { configurable: true, value: 200 });
				hoverWidget.layout();
				const x = hoverWidget.x;
				hover.dispose();
				return x;
			};

			// The hover sits 3px (the pointer size) to the right of the target's right edge
			assert.deepStrictEqual({
				withoutClippingElement: layoutHoverX(),
				partiallyVisible: layoutHoverX(new DOMRect(0, 0, 200, 400)),
				notVisible: layoutHoverX(new DOMRect(400, 0, 200, 400)),
			}, {
				withoutClippingElement: 303,
				partiallyVisible: 203,
				notVisible: 303,
			});
		});

		test('should size the hover pointer as a border box so its centre matches the pointer size', () => {
			const target = createTarget();
			const hover = showHover('Pointer geometry', target, {
				position: { hoverPosition: HoverPosition.BELOW },
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			const pointer = hoverWidget.domNode.parentElement?.querySelector<HTMLElement>('.workbench-hover-pointer');
			assert.ok(pointer);
			const caret = mainWindow.getComputedStyle(pointer, '::after');

			assert.deepStrictEqual({
				boxSizing: caret.boxSizing,
				width: caret.width,
				height: caret.height,
				centre: caret.transformOrigin
			}, {
				boxSizing: 'border-box',
				width: '6px',
				height: '6px',
				centre: '3px 3px'
			});
			hover.dispose();
		});

		test('should constrain a right-aligned hover to the available width', () => {
			const target = createTarget();
			let targetLeft = 100;
			target.getBoundingClientRect = () => new DOMRect(targetLeft, 100, 50, 20);
			const hover = showHover('Constrained right aligned hover', target, {
				position: {
					hoverPosition: HoverPosition.BELOW,
					anchorAlignment: AnchorAlignment.RIGHT,
				},
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			Object.defineProperty(hoverWidget.domNode, 'clientWidth', {
				configurable: true,
				get: () => Math.min(200, Number.parseFloat(hoverWidget.domNode.style.maxWidth) || 200)
			});

			hoverWidget.layout();
			const constrainedMaxWidth = hoverWidget.domNode.style.maxWidth;
			targetLeft = 300;
			hoverWidget.layout();

			assert.deepStrictEqual({
				constrainedMaxWidth,
				restoredMaxWidth: hoverWidget.domNode.style.maxWidth
			}, {
				constrainedMaxWidth: '146px',
				restoredMaxWidth: ''
			});
			hover.dispose();
		});

		test('should constrain scrollable content without clipping hover actions', () => {
			const hover = showHover('Scrollable hover', undefined, {
				appearance: { maxHeightRatio: 0.25 },
				actions: [{
					commandId: 'test.action',
					label: 'Test Action',
					run: () => { }
				}]
			});
			const hoverWidget = asHoverWidget(hover);
			const contentsDomNode = hoverWidget.domNode.querySelector<HTMLElement>('.monaco-hover-content');
			assert.ok(contentsDomNode);
			const statusBarDomNode = hoverWidget.domNode.querySelector<HTMLElement>('.hover-row.status-bar');
			assert.ok(statusBarDomNode);
			const overflowingContent = document.createElement('div');
			overflowingContent.style.height = `${mainWindow.innerHeight}px`;
			contentsDomNode.appendChild(overflowingContent);

			hoverWidget.layout();
			const expectedMaxHeight = `${mainWindow.innerHeight * 0.25}px`;
			const hoverBounds = hoverWidget.domNode.getBoundingClientRect();
			const statusBarBounds = statusBarDomNode.getBoundingClientRect();
			const heightOutsideContents = hoverWidget.domNode.offsetHeight - contentsDomNode.offsetHeight;
			// Bounds are floats, so a status bar ending exactly where the hover ends can differ from it by rounding noise at fractional positions
			const epsilon = 0.001;

			assert.deepStrictEqual({
				hoverMaxHeight: hoverWidget.domNode.style.maxHeight,
				contentsMaxHeight: contentsDomNode.style.maxHeight,
				contentOverflows: contentsDomNode.scrollHeight > contentsDomNode.clientHeight,
				statusBarIsVisible: statusBarBounds.top >= hoverBounds.top - epsilon && statusBarBounds.bottom <= hoverBounds.bottom + epsilon
			}, {
				hoverMaxHeight: expectedMaxHeight,
				contentsMaxHeight: `${Math.max(0, mainWindow.innerHeight * 0.25 - heightOutsideContents)}px`,
				contentOverflows: true,
				statusBarIsVisible: true
			});
			hover.dispose();
		});

		test('should not make short hover content scrollable', () => {
			const hover = showHover('Short hover', undefined, {
				appearance: { maxHeightRatio: 0.25 },
				actions: [{
					commandId: 'test.action',
					label: 'Test Action',
					run: () => { }
				}]
			});
			const contentsDomNode = asHoverWidget(hover).domNode.querySelector<HTMLElement>('.monaco-hover-content');
			assert.ok(contentsDomNode);

			assert.deepStrictEqual({
				contentOverflows: contentsDomNode.scrollHeight > contentsDomNode.clientHeight,
				scrollbarPadding: contentsDomNode.style.paddingRight
			}, {
				contentOverflows: false,
				scrollbarPadding: ''
			});
			hover.dispose();
		});

		test('should call onDidShow callback when hover is shown', () => {
			const target = createTarget();
			let didShowCalled = false;

			const hover = hoverService.showInstantHover({
				content: 'Test',
				target,
				onDidShow: () => { didShowCalled = true; }
			});

			assert.ok(didShowCalled, 'onDidShow should be called');
			assert.ok(hover);
			assertInDOM(hover, 'Hover should be in DOM after showing');

			hover.dispose();
			assertNotInDOM(hover, 'Hover should be removed from DOM after dispose');
		});

		test('should call onDidHide exactly once when hover is disposed', () => {
			const target = createTarget();
			let didHideCount = 0;

			const hover = hoverService.showInstantHover({
				content: 'Test',
				target,
				onDidHide: () => { didHideCount++; }
			});

			assert.ok(hover);
			hover.dispose();
			hover.dispose();

			assert.strictEqual(didHideCount, 1);
		});

		test('should call onDidHide when hover is hidden during onDidShow', () => {
			const target = createTarget();
			const calls: string[] = [];

			hoverService.showInstantHover({
				content: 'Test',
				target,
				onDidShow: () => {
					calls.push('show');
					hoverService.hideHover(true);
				},
				onDidHide: () => { calls.push('hide'); }
			});

			assert.deepStrictEqual(calls, ['show', 'hide']);
		});

		test('should deduplicate hovers by id', () => {
			const target = createTarget();

			const hover1 = hoverService.showInstantHover({
				content: 'Same content',
				target,
				id: 'same-id'
			});

			const hover2 = hoverService.showInstantHover({
				content: 'Same content',
				target,
				id: 'same-id'
			});

			assert.ok(hover1, 'First hover should be created');
			assertInDOM(hover1, 'First hover should be in DOM');
			assert.strictEqual(hover2, undefined, 'Second hover with same id should not be created');

			// Different id should create new hover
			const hover3 = hoverService.showInstantHover({
				content: 'Content 3',
				target,
				id: 'different-id'
			});

			assert.ok(hover3, 'Hover with different id should be created');
			assertInDOM(hover3, 'Third hover should be in DOM');

			hover1?.dispose();
			hover3?.dispose();
		});

		test('refreshes content-derived identity after plain-text updates', () => {
			const hover = asHoverWidget(store.add(showHover('Initial')));
			hover.updateContent('Updated');
			const duplicate = hoverService.showInstantHover({ content: 'Updated', target: createTarget() });
			if (duplicate) {
				store.add(duplicate);
			}
			const previousContent = hoverService.showInstantHover({ content: 'Initial', target: createTarget() });
			if (previousContent) {
				store.add(previousContent);
			}
			assert.deepStrictEqual({
				duplicateRejected: duplicate === undefined,
				previousContentShown: previousContent !== undefined && isInDOM(previousContent),
			}, { duplicateRejected: true, previousContentShown: true });
		});

		for (const id of ['stable-id', 'Initial']) {
			test(`preserves explicit identity ${id} after plain-text updates`, () => {
				const hover = asHoverWidget(store.add(showHover('Initial', undefined, { id })));
				hover.updateContent('Updated');
				const duplicate = hoverService.showInstantHover({ content: 'Another text', target: createTarget(), id });
				if (duplicate) {
					store.add(duplicate);
				}
				assert.deepStrictEqual({ duplicateRejected: duplicate === undefined, originalVisible: isInDOM(hover) },
					{ duplicateRejected: true, originalVisible: true });
			});
		}

		test('should apply additional classes to hover DOM', () => {
			const hover = showHover('Test', undefined, {
				additionalClasses: ['custom-class-1', 'custom-class-2']
			});

			const domNode = asHoverWidget(hover).domNode;
			assertInDOM(hover, 'Hover should be in DOM');
			assert.ok(domNode.classList.contains('custom-class-1'), 'Should have custom-class-1');
			assert.ok(domNode.classList.contains('custom-class-2'), 'Should have custom-class-2');

			hover.dispose();
			assertNotInDOM(hover, 'Hover should be removed from DOM after dispose');
		});

		test('should re-evaluate the requested side on every layout as the content size changes', () => {
			// Less room to the right of the target than to its left
			const documentWidth = mainWindow.document.documentElement.clientWidth;
			const target = createTarget();
			target.getBoundingClientRect = () => new DOMRect(documentWidth - 300, 100, 50, 20);
			const hover = showHover('Growing content', target, {
				position: { hoverPosition: HoverPosition.RIGHT },
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			const pointer = hoverWidget.domNode.parentElement?.querySelector<HTMLElement>('.workbench-hover-pointer');
			assert.ok(pointer);

			const layoutWithWidth = (clientWidth: number) => {
				Object.defineProperty(hoverWidget.domNode, 'clientWidth', { configurable: true, value: clientWidth });
				hoverWidget.layout();
				const side = ['left', 'right', 'top', 'bottom'].find(c => pointer.classList.contains(c));
				// The pointer must sit on the hover edge facing the target, which an offset left
				// over from the previous axis would override
				const style = mainWindow.getComputedStyle(pointer);
				return side === 'left' ? `right@${hoverWidget.x} pointer-left:${style.left}`
					: side === 'right' ? `left@${hoverWidget.x}`
						: side === 'top' ? `below pointer-top:${style.top}`
							: 'above';
			};

			assert.deepStrictEqual([
				layoutWithWidth(100),
				layoutWithWidth(300),
				layoutWithWidth(documentWidth),
				layoutWithWidth(documentWidth),
				layoutWithWidth(100),
			], [
				`right@${documentWidth - 250 + 3} pointer-left:-3px`,
				`left@${documentWidth - 300 - 3 - 302}`,
				'below pointer-top:-3px',
				'below pointer-top:-3px',
				`right@${documentWidth - 250 + 3} pointer-left:-3px`,
			]);
			hover.dispose();
		});

		test('should re-evaluate a requested LEFT side on every layout as the content size changes', () => {
			// Less room to the left of the target than to its right
			const documentWidth = mainWindow.document.documentElement.clientWidth;
			const target = createTarget();
			target.getBoundingClientRect = () => new DOMRect(250, 100, 50, 20);
			const hover = showHover('Growing content', target, {
				position: { hoverPosition: HoverPosition.LEFT },
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			const pointer = hoverWidget.domNode.parentElement?.querySelector<HTMLElement>('.workbench-hover-pointer');
			assert.ok(pointer);

			const layoutWithWidth = (clientWidth: number) => {
				Object.defineProperty(hoverWidget.domNode, 'clientWidth', { configurable: true, value: clientWidth });
				hoverWidget.layout();
				const side = ['left', 'right', 'top', 'bottom'].find(c => pointer.classList.contains(c));
				const style = mainWindow.getComputedStyle(pointer);
				return side === 'left' ? `right@${hoverWidget.x} pointer-left:${style.left}`
					: side === 'right' ? `left@${hoverWidget.x}`
						: side === 'top' ? `below pointer-top:${style.top}`
							: 'above';
			};

			assert.deepStrictEqual([
				layoutWithWidth(100),
				layoutWithWidth(300),
				layoutWithWidth(documentWidth),
				layoutWithWidth(documentWidth),
				layoutWithWidth(100),
			], [
				`left@${250 - 3 - 102}`,
				`right@${300 + 3} pointer-left:-3px`,
				'below pointer-top:-3px',
				'below pointer-top:-3px',
				`left@${250 - 3 - 102}`,
			]);
			hover.dispose();
		});

		test('should re-evaluate a requested ABOVE side on every layout as the content size changes', () => {
			const target = createTarget();
			// Little room above the target, so whether the content fits above does not depend on the window size
			target.getBoundingClientRect = () => new DOMRect(100, 20, 100, 22);
			const hover = showHover('Growing content', target, {
				position: { hoverPosition: HoverPosition.ABOVE },
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			const pointer = hoverWidget.domNode.parentElement?.querySelector<HTMLElement>('.workbench-hover-pointer');
			assert.ok(pointer);

			const layoutWithHeight = (height: number) => {
				Object.defineProperty(hoverWidget.domNode, 'clientHeight', { configurable: true, value: height });
				Object.defineProperty(hoverWidget.domNode, 'offsetHeight', { configurable: true, value: height });
				hoverWidget.layout();
				const style = mainWindow.getComputedStyle(pointer);
				return hoverWidget.anchor === AnchorPosition.BELOW ? `below pointer-top:${style.top}` : `above pointer-bottom:${style.bottom}`;
			};

			// Fits above, then only below once taller than the room above (even at its maximum height), then above again
			assert.deepStrictEqual([
				layoutWithHeight(10),
				layoutWithHeight(mainWindow.innerHeight),
				layoutWithHeight(10),
			], [
				'above pointer-bottom:3px',
				'below pointer-top:-3px',
				'above pointer-bottom:3px',
			]);
			hover.dispose();
		});

		test('should not choose a side using the maximum height applied by a previous layout', () => {
			const target = createTarget();
			const content = document.createElement('div');
			content.style.height = '800px';
			let targetTop = 200;
			target.getBoundingClientRect = () => new DOMRect(100, targetTop, 100, 22);
			const hover = showHover('', target, {
				content,
				position: { hoverPosition: HoverPosition.ABOVE },
				appearance: { maxHeightRatio: 0.5 }
			});
			const hoverWidget = asHoverWidget(hover);
			const innerHeightDescriptor = Object.getOwnPropertyDescriptor(mainWindow, 'innerHeight');
			const layoutWithWindowHeight = (innerHeight: number) => {
				Object.defineProperty(mainWindow, 'innerHeight', { configurable: true, value: innerHeight });
				hoverWidget.layout();
				return hoverWidget.anchor === AnchorPosition.BELOW ? 'below' : 'above';
			};

			try {
				// The content is capped to half of the window, which is still taller than the room above
				const small = layoutWithWindowHeight(600);
				targetTop = 400;
				const large = layoutWithWindowHeight(1200);
				assert.deepStrictEqual([small, large], ['below', 'below']);
			} finally {
				if (innerHeightDescriptor) {
					Object.defineProperty(mainWindow, 'innerHeight', innerHeightDescriptor);
				} else {
					delete (mainWindow as { innerHeight?: number }).innerHeight;
				}
				hover.dispose();
			}
		});

		test('should use the maximum height of the hover when choosing a vertical fallback', () => {
			const target = createTarget();
			target.getBoundingClientRect = () => new DOMRect(100, 44, 100, 22);
			const hover = showHover('Tall content', target, {
				position: { hoverPosition: HoverPosition.BELOW },
				appearance: { maxHeightRatio: 0.5 }
			});
			const hoverWidget = asHoverWidget(hover);
			// Taller than the room below the target, but not once limited to half of the window
			Object.defineProperty(hoverWidget.domNode, 'clientHeight', { configurable: true, value: mainWindow.innerHeight });
			Object.defineProperty(hoverWidget.domNode, 'offsetHeight', { configurable: true, value: mainWindow.innerHeight });
			hoverWidget.layout();

			assert.strictEqual(hoverWidget.anchor, AnchorPosition.BELOW);
			hover.dispose();
		});

		test('should keep a side hover taller than the room above its target within the window', () => {
			const target = createTarget();
			target.getBoundingClientRect = () => new DOMRect(0, 20, 100, 20);
			const hover = showHover('Tall side hover', target, {
				position: { hoverPosition: HoverPosition.RIGHT },
				appearance: { showPointer: true }
			});
			const hoverWidget = asHoverWidget(hover);
			const pointer = hoverWidget.domNode.parentElement?.querySelector<HTMLElement>('.workbench-hover-pointer');
			assert.ok(pointer);
			Object.defineProperty(hoverWidget.domNode, 'clientWidth', { configurable: true, value: 100 });
			Object.defineProperty(hoverWidget.domNode, 'clientHeight', { configurable: true, value: 300 });
			hoverWidget.layout();

			// The hover is anchored above `y`, so its top edge is `y` minus its height and borders
			const hoverTop = hoverWidget.y - 302;
			assert.deepStrictEqual({
				hoverTop,
				pointerCentre: hoverWidget.y - 300 + Number.parseFloat(pointer.style.top) + 3,
			}, {
				hoverTop: 2,
				pointerCentre: 30,
			});
			hover.dispose();
		});

		test('should position hover using viewport coordinates for a CSS-zoomed target', () => {
			const zoomed = fixture.appendChild(document.createElement('div'));
			zoomed.style.cssText = 'position: fixed; top: 0; left: 0; zoom: 1.25;';
			const clippingElement = zoomed.appendChild(document.createElement('div'));
			clippingElement.style.cssText = 'position: absolute; top: 0; left: 40px; width: 200px; height: 40px;';
			const target = clippingElement.appendChild(document.createElement('div'));
			target.style.cssText = 'position: absolute; top: 8px; left: 20px; width: 40px; height: 16px;';

			const hover = store.add(showHover('Zoomed target hover', target, {
				position: { hoverPosition: HoverPosition.BELOW, clippingElement },
			}));
			const hoverWidget = asHoverWidget(hover);
			const targetRect = target.getBoundingClientRect();

			assert.deepStrictEqual({
				alignedX: Math.abs(hoverWidget.x - targetRect.left) < 0.5,
				alignedY: Math.abs(hoverWidget.y - (targetRect.bottom - 2)) < 0.5,
			}, {
				alignedX: true,
				alignedY: true,
			});
		});

	});

	suite('hideHover', () => {
		test('should hide non-locked hover', () => {
			const hover = showHover('Test');
			assertInDOM(hover, 'Hover should be in DOM initially');

			hoverService.hideHover();

			assert.strictEqual(hover.isDisposed, true, 'Hover should be disposed after hideHover');
			assertNotInDOM(hover, 'Hover should be removed from DOM after hideHover');
		});

		test('should not hide locked hover without force flag', () => {
			const hover = showHover('Test', undefined, {
				persistence: { sticky: true }
			});
			assertInDOM(hover, 'Locked hover should be in DOM');

			hoverService.hideHover();
			assert.strictEqual(hover.isDisposed, false, 'Locked hover should not be disposed without force');
			assertInDOM(hover, 'Locked hover should remain in DOM');

			hoverService.hideHover(true);
			assert.strictEqual(hover.isDisposed, true, 'Locked hover should be disposed with force=true');
			assertNotInDOM(hover, 'Locked hover should be removed from DOM with force');
		});

		test('should cancel a delayed hover that has not been shown yet', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration('workbench.hover.delay', 500);

			const hover = hoverService.showDelayedHover({ content: 'Manage', target: createTarget() }, {});
			assert.ok(hover, 'Hover should be created');
			assertNotInDOM(hover, 'Hover should not be visible before the delay elapses');

			// Simulates something else taking over, e.g. a context menu opening
			hoverService.hideHover();

			await timeout(500);
			assertNotInDOM(hover, 'Cancelled delayed hover should never be shown');
		}));
	});

	suite('nested hovers', () => {
		for (const delayed of [false, true]) {
			test(`keeps a shown delayed parent when creating ${delayed ? 'a delayed' : 'an instant'} nested hover`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
				let parentHides = 0;
				const parent = hoverService.showDelayedHover({ content: 'Parent', target: createTarget(), onDidHide: () => parentHides++ }, {});
				assert.ok(parent);
				store.add(parent);
				await timeout(0);

				const target = mainWindow.document.createElement('div');
				target.textContent = 'Check';
				asHoverWidget(parent).domNode.appendChild(target);
				const nested = delayed
					? hoverService.showDelayedHover({ content: 'Check details', target }, {})
					: hoverService.showInstantHover({ content: 'Check details', target });
				assert.ok(nested);
				store.add(nested);
				const before = { parentVisible: isInDOM(parent), parentDisposed: parent.isDisposed, parentHides };
				await timeout(0);
				const shown = { parentVisible: isInDOM(parent), nestedVisible: isInDOM(nested), parentHides };
				parent.dispose();
				assert.deepStrictEqual({ before, shown, disposed: { parent: parent.isDisposed, nested: nested.isDisposed, parentHides } }, {
					before: { parentVisible: true, parentDisposed: false, parentHides: 0 },
					shown: { parentVisible: true, nestedVisible: true, parentHides: 0 },
					disposed: { parent: true, nested: true, parentHides: 1 },
				});
			}));
		}

		test('replaces a pending nested hover without disposing its shown delayed parent', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const parent = hoverService.showDelayedHover({ content: 'Parent', target: createTarget() }, {});
			assert.ok(parent);
			store.add(parent);
			await timeout(0);

			const targets = ['First check', 'Second check'].map(label => {
				const target = mainWindow.document.createElement('div');
				target.textContent = label;
				asHoverWidget(parent).domNode.appendChild(target);
				return target;
			});
			const first = hoverService.showDelayedHover({ content: 'First details', target: targets[0] }, {});
			assert.ok(first);
			store.add(first);
			const second = hoverService.showDelayedHover({ content: 'Second details', target: targets[1] }, {});
			assert.ok(second);
			store.add(second);
			await timeout(0);
			assert.deepStrictEqual({
				parent: { visible: isInDOM(parent), disposed: parent.isDisposed },
				first: { visible: isInDOM(first), disposed: first.isDisposed },
				second: { visible: isInDOM(second), disposed: second.isDisposed },
			}, {
				parent: { visible: true, disposed: false },
				first: { visible: false, disposed: true },
				second: { visible: true, disposed: false },
			});
		}));

		test('should keep parent hover visible when nested hover is created', () => {
			const parentHover = showHover('Parent');
			assertInDOM(parentHover, 'Parent hover should be in DOM');

			const nestedHover = createNestedHover(parentHover, 'Nested');
			assertInDOM(nestedHover, 'Nested hover should be in DOM');
			assertInDOM(parentHover, 'Parent hover should still be in DOM after nested hover created');

			assert.strictEqual(parentHover.isDisposed, false, 'Parent hover should remain visible');
			assert.strictEqual(nestedHover.isDisposed, false, 'Nested hover should be visible');

			nestedHover.dispose();
			assertNotInDOM(nestedHover, 'Nested hover should be removed from DOM after dispose');
			assertInDOM(parentHover, 'Parent hover should remain in DOM after nested is disposed');

			parentHover.dispose();
			assertNotInDOM(parentHover, 'Parent hover should be removed from DOM after dispose');
		});

		test('should dispose nested hover when parent is disposed', () => {
			const parentHover = showHover('Parent');
			const nestedHover = createNestedHover(parentHover, 'Nested');

			assertInDOM(parentHover, 'Parent hover should be in DOM');
			assertInDOM(nestedHover, 'Nested hover should be in DOM');

			parentHover.dispose();

			assert.strictEqual(nestedHover.isDisposed, true, 'Nested hover should be disposed when parent is disposed');
			assertNotInDOM(parentHover, 'Parent hover should be removed from DOM');
			assertNotInDOM(nestedHover, 'Nested hover should be removed from DOM when parent is disposed');
		});

		test('should dispose entire hover chain when root is disposed', () => {
			const hovers = createHoverChain(3);
			assert.strictEqual(hovers.length, 3, 'Should create 3 hovers');

			// Verify all hovers are in DOM
			for (let i = 0; i < hovers.length; i++) {
				assert.ok(mainWindow.document.body.contains(hovers[i].domNode), `Hover ${i + 1} should be in DOM`);
			}

			// Dispose the root hover
			hovers[0].dispose();

			// All hovers in the chain should be disposed and removed from DOM
			for (let i = 0; i < hovers.length; i++) {
				assert.strictEqual(hovers[i].isDisposed, true, `Hover ${i + 1} should be disposed`);
				assert.ok(!mainWindow.document.body.contains(hovers[i].domNode), `Hover ${i + 1} should be removed from DOM`);
			}
		});

		test('should dispose only nested hovers when middle hover is disposed', () => {
			const hovers = createHoverChain(3);
			assert.strictEqual(hovers.length, 3, 'Should create 3 hovers');

			// Verify all hovers are in DOM
			for (const h of hovers) {
				assert.ok(mainWindow.document.body.contains(h.domNode), 'All hovers should be in DOM initially');
			}

			// Dispose the middle hover
			hovers[1].dispose();

			assert.strictEqual(hovers[0].isDisposed, false, 'Root hover should remain');
			assert.ok(mainWindow.document.body.contains(hovers[0].domNode), 'Root hover should remain in DOM');

			assert.strictEqual(hovers[1].isDisposed, true, 'Middle hover should be disposed');
			assert.ok(!mainWindow.document.body.contains(hovers[1].domNode), 'Middle hover should be removed from DOM');

			assert.strictEqual(hovers[2].isDisposed, true, 'Innermost hover should be disposed');
			assert.ok(!mainWindow.document.body.contains(hovers[2].domNode), 'Innermost hover should be removed from DOM');

			hovers[0].dispose();
		});

		test('should enforce maximum nesting depth', () => {
			// Create hovers up to the max depth (3)
			const hovers = createHoverChain(3);
			assert.strictEqual(hovers.length, 3, 'Should create exactly 3 hovers (max depth)');

			// Verify all 3 hovers are in DOM
			for (const h of hovers) {
				assert.ok(mainWindow.document.body.contains(h.domNode), 'Hover should be in DOM');
			}

			// Try to create a 4th nested hover - should fail
			const nestedTarget = document.createElement('div');
			hovers[2].domNode.appendChild(nestedTarget);
			const fourthHover = hoverService.showInstantHover({
				content: 'Hover 4',
				target: nestedTarget
			});

			assert.strictEqual(fourthHover, undefined, 'Fourth hover should not be created due to max nesting depth');

			disposeHovers(hovers);
		});

		test('should allow new hover chain after disposing previous chain', () => {
			// Create and dispose a chain
			const firstChain = createHoverChain(3);
			for (const h of firstChain) {
				assert.ok(mainWindow.document.body.contains(h.domNode), 'First chain hover should be in DOM');
			}
			disposeHovers(firstChain);
			for (const h of firstChain) {
				assert.ok(!mainWindow.document.body.contains(h.domNode), 'First chain hover should be removed from DOM');
			}

			// Should be able to create a new chain
			const secondChain = createHoverChain(3);
			assert.strictEqual(secondChain.length, 3, 'Should create new chain after disposing previous');
			for (const h of secondChain) {
				assert.ok(mainWindow.document.body.contains(h.domNode), 'Second chain hover should be in DOM');
			}

			disposeHovers(secondChain);
		});

		test('hideHover should close innermost hover first', () => {
			const hovers = createHoverChain(2);

			// Verify both are in DOM
			assert.ok(mainWindow.document.body.contains(hovers[0].domNode), 'Outer hover should be in DOM');
			assert.ok(mainWindow.document.body.contains(hovers[1].domNode), 'Inner hover should be in DOM');

			hoverService.hideHover();

			// Innermost hover should be disposed and removed from DOM
			assert.strictEqual(hovers[1].isDisposed, true, 'Innermost hover should be disposed');
			assert.ok(!mainWindow.document.body.contains(hovers[1].domNode), 'Innermost hover should be removed from DOM');
			assert.strictEqual(hovers[0].isDisposed, false, 'Outer hover should remain');
			assert.ok(mainWindow.document.body.contains(hovers[0].domNode), 'Outer hover should remain in DOM');

			hoverService.hideHover();

			assert.strictEqual(hovers[0].isDisposed, true, 'Outer hover should be disposed on second call');
			assert.ok(!mainWindow.document.body.contains(hovers[0].domNode), 'Outer hover should be removed from DOM');
		});
	});

	suite('setupDelayedHover', () => {
		test('should evaluate function options on mouseover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			let callCount = 0;

			const disposable = hoverService.setupDelayedHover(target, () => {
				callCount++;
				return { content: `Call ${callCount}` };
			});

			// First mouseover
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			assert.strictEqual(callCount, 1, 'Options function should be called on first mouseover');

			await timeout(0);
			hoverService.hideHover(true);

			// Second mouseover should call function again
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			assert.strictEqual(callCount, 2, 'Options function should be called on second mouseover');

			await timeout(0);
			disposable.dispose();
			hoverService.hideHover(true);
		}));

		test('should not call onDidHide when delayed hover is never shown', () => {
			const target = createTarget();
			let didHideCount = 0;

			const disposable = hoverService.setupDelayedHover(target, {
				content: 'Test',
				onDidHide: () => { didHideCount++; }
			});

			disposable.dispose();

			assert.strictEqual(didHideCount, 0);
		});

		test('should use reduced delay when reducedDelay is true', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();

			// Configure reducedDelay to 150ms for this test
			(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration('workbench.hover.reducedDelay', 150);

			const disposable = hoverService.setupDelayedHover(target, { content: 'Reduced delay' }, { reducedDelay: true });

			// Trigger mouseover
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

			// Hover should not be visible before delay
			await timeout(75);
			const hoversBefore = mainWindow.document.querySelectorAll('.monaco-hover');
			assert.strictEqual(hoversBefore.length, 0, 'Hover should not be visible before delay completes');

			// Hover should be visible after delay
			await timeout(150);
			const hoversAfter = mainWindow.document.querySelectorAll('.monaco-hover');
			assert.strictEqual(hoversAfter.length, 1, 'Hover should be visible after reduced delay');

			disposable.dispose();
			hoverService.hideHover(true);
		}));

		test('should not show a pending hover after the target was clicked', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration('workbench.hover.delay', 500);

			const disposable = hoverService.setupDelayedHover(target, { content: 'Manage' });
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
			target.dispatchEvent(new MouseEvent('click', { bubbles: true }));

			await timeout(500);
			assert.strictEqual(mainWindow.document.querySelectorAll('.monaco-hover').length, 0, 'Pending hover should be cancelled by the click');

			disposable.dispose();
		}));

		test('should hide a hover when the mouse left the target shortly before the delay ended', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration('workbench.hover.delay', 500);
			const renderSpy = sinon.spy(HoverWidget.prototype, 'render');

			const disposable = hoverService.setupDelayedHover(target, { content: 'Session', persistence: { hideOnHover: false } });
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

			// Leave the target less than the mouseout debounce before the hover is shown, so the
			// show (render and layout) happens while the mouseout is pending
			await timeout(400);
			target.dispatchEvent(new MouseEvent('mouseleave'));
			await timeout(100);
			const hoversWhenShown = mainWindow.document.querySelectorAll('.monaco-hover').length;
			const shownHover = renderSpy.thisValues[0] as HoverWidget;
			renderSpy.restore();
			// A layout after the hover is shown (e.g. from a resize) must not keep it open either
			shownHover.layout();

			await timeout(200);
			assert.deepStrictEqual({
				hoversWhenShown,
				hoversAfterMouseOut: mainWindow.document.querySelectorAll('.monaco-hover').length
			}, {
				hoversWhenShown: 1,
				hoversAfterMouseOut: 0
			});

			disposable.dispose();
			hoverService.hideHover(true);
		}));
	});

	suite('getStickyHover', () => {
		test('returns only a visible sticky hover for the requested target', () => {
			const target = createTarget();
			const otherTarget = createTarget();
			const beforeShow = hoverService.getStickyHover(target);
			const hover = showHover('Test', target, { persistence: { sticky: true } });
			const whileVisible = hoverService.getStickyHover(target);
			const forOtherTarget = hoverService.getStickyHover(otherTarget);
			hover.dispose();

			assert.deepStrictEqual({
				beforeShow,
				matchesVisibleHover: whileVisible === hover,
				forOtherTarget,
				afterDispose: hoverService.getStickyHover(target),
			}, {
				beforeShow: undefined,
				matchesVisibleHover: true,
				forOtherTarget: undefined,
				afterDispose: undefined,
			});
		});

		test('ignores passive previews even when temporarily locked', () => {
			const target = createTarget();
			const hover = store.add(showHover('Test', target));
			asHoverWidget(hover).isLocked = true;

			assert.strictEqual(hoverService.getStickyHover(target), undefined);
		});

		test('matches each element of a structured hover target', () => {
			const firstTarget = createTarget();
			const secondTarget = createTarget();
			const hover = showHover('Test', undefined, {
				target: { targetElements: [firstTarget, secondTarget] },
				persistence: { sticky: true },
			});
			const matches = [firstTarget, secondTarget].map(target => hoverService.getStickyHover(target) === hover);
			hoverService.hideHover(true);

			assert.deepStrictEqual({
				matches,
				afterHide: [firstTarget, secondTarget].map(target => hoverService.getStickyHover(target)),
			}, {
				matches: [true, true],
				afterHide: [undefined, undefined],
			});
		});
	});

	suite('setupManagedHover', () => {

		test('preserves the status bar hover across repeated updates with functional overrides', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			let resolved = 0;
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', { instantHover: true }, (_options, focus) => {
				resolved++;
				return { persistence: { hideOnKeyDown: true, sticky: focus }, appearance: { maxHeightRatio: 0.9 } };
			}));
			let shown = 0;
			const options = { onDidShow: () => shown++ };
			const target = createTarget();
			const hover = store.add(hoverService.setupManagedHover(delegate, target, 'Initial', options));
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
			await timeout(0);
			const first = fixture.querySelector('.monaco-hover');
			assert.ok(first);
			const reused: boolean[] = [];
			for (let i = 0; i < 24; i++) {
				await hover.update(`Update ${i}${i % 2 ? '\nExtra line' : ''}`, options);
				reused.push(fixture.querySelector('.monaco-hover') === first);
			}
			assert.deepStrictEqual({ reused, shown, resolved }, { reused: Array(24).fill(true), shown: 1, resolved: 25 });
		}));

		test('detects mutations of delegate-resolved options reused across updates', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const overrides = { actions: [{ commandId: 'test.action', label: 'Initial', run: () => { } }] };
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, () => overrides));
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), 'Initial'));
			hover.show();
			await timeout(0);
			const first = fixture.querySelector('.monaco-hover');
			overrides.actions[0].label = 'Updated action';
			await hover.update('Updated');
			const current = fixture.querySelector('.monaco-hover');
			assert.deepStrictEqual({ replaced: current !== first, action: current?.querySelector('.action-container')?.textContent },
				{ replaced: true, action: 'Updated action' });
		}));

		test('updates text transformed by delegate overrides without replacing the hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, options => ({
				content: `${options.content} transformed`,
			})));
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), 'Initial'));
			hover.show();
			await timeout(0);
			const first = fixture.querySelector('.monaco-hover');
			assert.ok(first);
			await hover.update('Updated');
			const current = fixture.querySelector('.monaco-hover');
			assert.deepStrictEqual({ reused: current === first, content: current?.querySelector('.hover-contents')?.textContent },
				{ reused: true, content: 'Updated transformed' });
		}));

		test('allows the previous content on another target after a managed update', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), 'Initial'));
			hover.show();
			await timeout(0);
			await hover.update('Updated');
			const previousContent = hoverService.showInstantHover({ content: 'Initial', target: createTarget() });
			if (previousContent) {
				store.add(previousContent);
			}
			assert.deepStrictEqual({
				previousContentShown: previousContent !== undefined && isInDOM(previousContent),
			}, { previousContentShown: true });
		}));

		test('refreshes Quick Input hover hints when the text gains or loses newlines', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(QuickInputHoverDelegate));
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), 'Initial'));
			hover.show();
			await timeout(0);
			const hints: boolean[] = [!!fixture.querySelector('.monaco-hover .status-bar .info')];
			for (const content of ['First\nSecond', 'Single line']) {
				await hover.update(content);
				hints.push(!!fixture.querySelector('.monaco-hover .status-bar .info'));
			}
			assert.deepStrictEqual(hints, [false, true, false]);
		}));

		test('reevaluates content-dependent delegate actions during managed updates', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, options => ({
				actions: [{ commandId: 'test.action', label: String(options.content), run: () => { } }],
			})));
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), 'Initial'));
			hover.show();
			await timeout(0);
			await hover.update('Updated');
			assert.strictEqual(fixture.querySelector('.monaco-hover .action-container')?.textContent, 'Updated');
		}));

		test('recreates managed hovers when the delegate has not opted into content updates', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const hover = store.add(hoverService.setupManagedHover({
				delay: 0,
				showHover: options => hoverService.showInstantHover(options),
			}, createTarget(), 'Initial'));
			hover.show();
			await timeout(0);
			const first = fixture.querySelector('.monaco-hover');
			assert.ok(first);
			await hover.update('Updated');
			const current = fixture.querySelector('.monaco-hover');
			assert.deepStrictEqual({ replaced: current !== first, content: current?.querySelector('.hover-contents')?.textContent },
				{ replaced: true, content: 'Updated' });
		}));

		test('updates managed plain text without replacing its DOM or repeating onDidShow', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const target = createTarget();
			let shown = 0;
			const options = { onDidShow: () => shown++ };
			const hover = store.add(hoverService.setupManagedHover(delegate, target, 'Initial', options));
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
			await timeout(0);
			const first = fixture.querySelector<HTMLElement>('.monaco-hover');
			assert.ok(first);
			for (const content of ['Updated 1', 'Updated 2', '<img src=x onerror=alert(1)>']) {
				await hover.update(content, { ...options });
				assert.strictEqual(fixture.querySelector('.monaco-hover'), first);
				assert.strictEqual(first.querySelector('.hover-contents')?.textContent, content);
				assert.strictEqual(first.querySelector('img'), null);
			}
			assert.strictEqual(shown, 1);
			target.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: document.body }));
			await timeout(500);
			assert.strictEqual(fixture.querySelector('.monaco-hover'), null);
		}));

		test('preserves managed plain-text focus and scroll during updates', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, (_options, focus) => ({
				persistence: { sticky: focus },
			})));
			const lines = Array.from({ length: 200 }, (_, i) => 'Line ' + i).join('\n');
			const options = {};
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), lines, options));
			hover.show(true);
			await timeout(0);
			const first = fixture.querySelector<HTMLElement>('.monaco-hover');
			const contents = first?.querySelector<HTMLElement>('.monaco-hover-content');
			assert.ok(first && contents);
			contents.scrollTop = 40;
			const scrollTop = contents.scrollTop;
			const focused = document.activeElement;
			await hover.update(lines + '\nUpdated', options);
			assert.strictEqual(fixture.querySelector('.monaco-hover'), first);
			assert.strictEqual(document.activeElement, focused);
			assert.strictEqual(contents.scrollTop, scrollTop);
			await hover.update('');
			assert.strictEqual(fixture.querySelector('.monaco-hover'), null);
		}));

		test('recreates managed plain text when hover actions change', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), 'Initial'));
			hover.show();
			await timeout(0);
			const first = fixture.querySelector('.monaco-hover');
			await hover.update('Updated', { actions: [{ commandId: 'test.updated', label: 'Updated action', run: () => { } }] });
			const current = fixture.querySelector('.monaco-hover');
			assert.notStrictEqual(current, first);
			assert.ok(current?.textContent?.includes('Updated action'));
		}));

		test('refreshes hover actions mutated in a reused options object', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const options = { actions: [{ commandId: 'test.action', label: 'First', run: () => { } }] };
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), 'Initial', options));
			hover.show();
			await timeout(0);
			const first = fixture.querySelector('.monaco-hover');
			options.actions[0].label = 'Second';
			await hover.update('Updated', options);
			const current = fixture.querySelector('.monaco-hover');
			assert.deepStrictEqual({
				replaced: current !== first,
				content: current?.querySelector('.hover-contents')?.textContent,
				action: current?.querySelector('.action-container')?.textContent,
			}, { replaced: true, content: 'Updated', action: 'Second' });
		}));
		test('updates a pinned hover without losing its content or focus', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, (_options, focus) => ({
				persistence: { sticky: focus },
			})));
			const tokens: CancellationToken[] = [];
			const content = (text: string) => ({
				element: (token: CancellationToken) => {
					tokens.push(token);
					const element = mainWindow.document.createElement('div');
					element.textContent = text;
					return element;
				},
			});
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), content('Initial')));
			hover.show(true);
			await timeout(0);
			await hover.update(content('Updated'));
			const element = fixture.querySelector<HTMLElement>('.monaco-hover');
			const updated = {
				text: element?.textContent,
				focused: !!element?.contains(document.activeElement),
				cancelled: tokens.map(token => token.isCancellationRequested),
			};
			hover.hide();
			assert.deepStrictEqual({
				updated,
				afterHide: tokens.map(token => token.isCancellationRequested),
			}, { updated: { text: 'Updated', focused: true, cancelled: [true, false] }, afterHide: [true, true] });
		}));

		test('forwards onDidShow only for a displayed managed hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const calls: string[] = [];
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const hover = store.add(hoverService.setupManagedHover(delegate, createTarget(), 'Promo', {
				onDidShow: () => calls.push('show'),
			}));
			const blocker = showHover('Locked', undefined, { persistence: { sticky: true } });
			hover.show();
			await timeout(0);
			const blocked = [...calls];
			blocker.dispose();
			hover.show();
			await timeout(0);
			hover.hide();
			assert.deepStrictEqual({ blocked, calls }, { blocked: [], calls: ['show'] });
		}));

		test('shows a hover requested by show() unless it is hidden or disposed first', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const shown: string[] = [];
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const cancels = {
				hidden: (hover: IManagedHover) => hover.hide(),
				disposed: (hover: IManagedHover) => hover.dispose(),
				pressed: (_hover: IManagedHover, target: HTMLElement) => target.dispatchEvent(new MouseEvent('mousedown')),
				// The pointer leaving the target must not drop a hover shown by command.
				left: (_hover: IManagedHover, target: HTMLElement) => target.dispatchEvent(new MouseEvent('mouseleave')),
			};
			for (const [label, cancel] of Object.entries(cancels)) {
				const target = createTarget();
				const hover = store.add(hoverService.setupManagedHover(delegate, target, label, { onDidShow: () => shown.push(label) }));
				hover.show();
				cancel(hover, target);
			}
			await timeout(0);
			assert.deepStrictEqual({ shown, hovers: fixture.querySelectorAll('.monaco-hover').length }, { shown: ['left'], hovers: 1 });
		}));

		test('a second show() replaces a pending one', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const hover = store.add(hoverService.setupManagedHover(delegate, target, 'Test'));
			hover.show(false);
			hover.show(true);
			await timeout(0);
			const hovers = fixture.querySelectorAll<HTMLElement>('.monaco-hover');
			assert.deepStrictEqual({ hovers: hovers.length, focused: hovers[0]?.contains(document.activeElement) }, { hovers: 1, focused: true });
		}));

		test('should use native title attribute when showNativeHover is true', () => {
			const target = createTarget();
			const hover = hoverService.setupManagedHover(
				{ showHover: () => undefined, delay: 0, showNativeHover: true },
				target,
				'Native hover content'
			);

			assert.strictEqual(target.getAttribute('title'), 'Native hover content');

			hover.dispose();

			assert.strictEqual(target.getAttribute('title'), null, 'Title should be removed on dispose');
		});

		test('should update content dynamically', async () => {
			const target = createTarget();
			const hover = hoverService.setupManagedHover(
				{ showHover: () => undefined, delay: 0, showNativeHover: true },
				target,
				'Initial'
			);

			assert.strictEqual(target.getAttribute('title'), 'Initial');

			await hover.update('Updated');
			assert.strictEqual(target.getAttribute('title'), 'Updated');

			await hover.update('Final');
			assert.strictEqual(target.getAttribute('title'), 'Final');

			hover.dispose();
		});

		test('should update options dynamically', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const hover = store.add(hoverService.setupManagedHover(delegate, target, 'Test', {
				actions: [{ commandId: 'test.first', label: 'First', run: () => { } }]
			}));

			await hover.update('Test', {
				actions: [{ commandId: 'test.second', label: 'Second', run: () => { } }]
			});

			target.dispatchEvent(new FocusEvent('focus', { bubbles: true, relatedTarget: document.body }));
			await timeout(500);

			assert.deepStrictEqual(
				[...fixture.querySelectorAll('.monaco-hover .hover-row.status-bar .action-container')].map(e => e.textContent),
				['Second']
			);
		}));

		test('should let managed HTML content own the hover boundary padding', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			store.add(hoverService.setupManagedHover(delegate, target, {
				element: () => mainWindow.document.createElement('div'),
				contentOwnsPadding: true,
			}));

			target.dispatchEvent(new FocusEvent('focus', { bubbles: true, relatedTarget: document.body }));
			await timeout(500);

			const hover = fixture.querySelector('.monaco-hover');
			assert.deepStrictEqual({
				isCompact: hover?.classList.contains('compact'),
				contentOwnsPadding: hover?.classList.contains('managed-hover-content-owns-padding'),
			}, {
				isCompact: true,
				contentOwnsPadding: true,
			});
		}));

		test('should cancel managed HTML content when mouseleave closes the rendered hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			let contentToken: CancellationToken | undefined;
			store.add(hoverService.setupManagedHover(delegate, target, {
				element: token => {
					contentToken = token;
					return mainWindow.document.createElement('div');
				},
			}));

			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
			await timeout(0);
			const beforeHide = contentToken?.isCancellationRequested;
			target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
			await timeout(0);
			const afterMouseLeave = contentToken?.isCancellationRequested;
			hoverService.hideHover(true);

			assert.deepStrictEqual({
				beforeHide,
				afterMouseLeave,
				afterDismissal: contentToken?.isCancellationRequested,
			}, {
				beforeHide: false,
				afterMouseLeave: false,
				afterDismissal: true,
			});
		}));

		test('should focus an already visible managed hover when shown explicitly', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			store.add(hoverService.setupManagedHover(delegate, target, 'Test'));
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
			await timeout(0);
			const firstHover = fixture.querySelector<HTMLElement>('.monaco-hover');

			hoverService.showManagedHover(target);
			await timeout(0);
			const focusedHover = fixture.querySelector<HTMLElement>('.monaco-hover');

			assert.deepStrictEqual({
				firstHoverVisible: !!firstHover,
				recreated: focusedHover !== firstHover,
				focused: focusedHover?.contains(document.activeElement),
				hoverCount: fixture.querySelectorAll('.monaco-hover').length,
			}, {
				firstHoverVisible: true,
				recreated: true,
				focused: true,
				hoverCount: 1,
			});
		}));

		test('should retain replacement managed HTML content when updating a visible hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const tokens: CancellationToken[] = [];
			const hover = store.add(hoverService.setupManagedHover(delegate, target, {
				element: token => {
					tokens.push(token);
					return mainWindow.document.createElement('div');
				},
			}));
			target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
			await timeout(0);

			await hover.update({
				element: token => {
					tokens.push(token);
					return mainWindow.document.createElement('div');
				},
			});

			assert.deepStrictEqual(tokens.map(token => token.isCancellationRequested), [true, false]);
		}));

		test('should not re-show hover on focus when relatedTarget is from a dismissed hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			store.add(hoverService.setupManagedHover(delegate, target, 'Test'));

			// Show hover explicitly
			target.dispatchEvent(new FocusEvent('focus', { bubbles: true, relatedTarget: document.body }));
			await timeout(500);
			const hoversBefore = fixture.querySelectorAll('.monaco-hover');
			assert.ok(hoversBefore.length > 0, 'Hover should be visible after focus');

			// Dismiss via hoverService (simulates Esc / external dismissal)
			hoverService.hideHover(true);
			await timeout(0);

			// Simulate focus returning from the hover element
			const hoverElement = document.createElement('div');
			hoverElement.classList.add('monaco-hover');
			target.dispatchEvent(new FocusEvent('focus', { bubbles: true, relatedTarget: hoverElement }));
			await timeout(500);

			const hoversAfter = fixture.querySelectorAll('.monaco-hover');
			assert.strictEqual(hoversAfter.length, 0, 'Hover should not re-show when focus comes from dismissed hover');
		}));

		test('should not re-show hover on focus when relatedTarget is null (window reactivation)', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			store.add(hoverService.setupManagedHover(delegate, target, 'Test'));

			// Show hover via focus and dismiss externally
			target.dispatchEvent(new FocusEvent('focus', { bubbles: true, relatedTarget: document.body }));
			await timeout(500);
			hoverService.hideHover(true);
			await timeout(0);

			// Simulate focus from window reactivation (relatedTarget is null)
			target.dispatchEvent(new FocusEvent('focus', { bubbles: true, relatedTarget: null }));
			await timeout(500);

			const hovers = fixture.querySelectorAll('.monaco-hover');
			assert.strictEqual(hovers.length, 0, 'Hover should not re-show on window reactivation');
		}));

		test('should not show hover on focus restored by a closing quick input, but still on focus moves within it', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const delegate = store.add(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', undefined, {}));
			const quickInput = fixture.appendChild(document.createElement('div'));
			quickInput.classList.add('quick-input-widget');
			const quickInputBox = quickInput.appendChild(document.createElement('input'));
			const hoverCountAfterFocus = async (target: HTMLElement) => {
				store.add(hoverService.setupManagedHover(delegate, target, 'Test'));
				target.dispatchEvent(new FocusEvent('focus', { bubbles: true, relatedTarget: quickInputBox }));
				await timeout(500);
				const count = fixture.querySelectorAll('.monaco-hover').length;
				hoverService.hideHover(true);
				await timeout(0);
				return count;
			};

			const outside = createTarget();
			const quickInputButton = quickInput.appendChild(document.createElement('div'));
			assert.deepStrictEqual({
				focusLeavingQuickInput: await hoverCountAfterFocus(outside),
				focusWithinQuickInput: await hoverCountAfterFocus(quickInputButton),
			}, {
				focusLeavingQuickInput: 0,
				focusWithinQuickInput: 1,
			});
		}));
	});

	suite('showDelayedHover', () => {
		test('uses the updated content identity when deduplicating delayed hovers', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const first = hoverService.showDelayedHover({ content: 'Initial', target: createTarget() }, {});
			assert.ok(first);
			store.add(first);
			await timeout(0);
			asHoverWidget(first).updateContent('Updated');
			const duplicate = hoverService.showDelayedHover({ content: 'Updated', target: createTarget() }, {});
			if (duplicate) {
				store.add(duplicate);
			}
			assert.deepStrictEqual({ reused: duplicate === first, originalVisible: isInDOM(first) },
				{ reused: true, originalVisible: true });
		}));

		test('replaces a shown delayed hover for an unrelated target', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const first = hoverService.showDelayedHover({ content: 'First', target: createTarget() }, {});
			assert.ok(first);
			store.add(first);
			await timeout(0);
			const second = hoverService.showDelayedHover({ content: 'Second', target: createTarget() }, {});
			assert.ok(second);
			store.add(second);
			const disposedImmediately = first.isDisposed;
			await timeout(0);
			assert.deepStrictEqual({ disposedImmediately, firstVisible: isInDOM(first), secondVisible: isInDOM(second) }, {
				disposedImmediately: true, firstVisible: false, secondVisible: true,
			});
		}));

		test('should reject hover when current hover is locked and target is outside', () => {
			const lockedHover = showHover('Locked', undefined, {
				persistence: { sticky: true }
			});
			assertInDOM(lockedHover, 'Locked hover should be in DOM');

			const otherTarget = createTarget();
			const rejectedHover = hoverService.showDelayedHover({
				content: 'Should not show',
				target: otherTarget
			}, {});

			assert.strictEqual(rejectedHover, undefined, 'Should reject hover when locked hover exists');
			assertInDOM(lockedHover, 'Locked hover should remain in DOM after rejection');

			lockedHover.dispose();
			assertNotInDOM(lockedHover, 'Locked hover should be removed from DOM after dispose');
		});

		test('should use reduced delay when reducedDelay is true', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const reducedDelay = 100;

			// Configure reducedDelay setting for this test
			(instantiationService.get(IConfigurationService) as TestConfigurationService).setUserConfiguration('workbench.hover.reducedDelay', reducedDelay);

			const hover = hoverService.showDelayedHover({
				content: 'Reduced delay hover',
				target
			}, { reducedDelay: true });

			assert.ok(hover, 'Hover should be created');
			assertNotInDOM(hover, 'Hover should not be visible immediately');

			// Wait less than reduced delay - hover should still not be visible
			await timeout(reducedDelay / 2);
			assertNotInDOM(hover, 'Hover should not be visible before delay completes');

			// Wait for full delay - hover should now be visible
			await timeout(reducedDelay);
			assertInDOM(hover, 'Hover should be visible after reduced delay');

			hover.dispose();
		}));

		test('should use default delay when custom delay is undefined', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			// Default delay is set to 0 in test setup
			const hover = hoverService.showDelayedHover({
				content: 'Default delay hover',
				target
			}, {});

			assert.ok(hover, 'Hover should be created');

			// Since default delay is 0 in tests, hover should appear after minimal timeout
			await timeout(0);
			assertInDOM(hover, 'Hover should be visible with default delay');

			hover.dispose();
		}));
	});

	suite('hover locking', () => {
		test('isLocked should be settable on hover widget', () => {
			const hover = showHover('Test');
			const widget = asHoverWidget(hover);
			assertInDOM(hover, 'Hover should be in DOM');

			assert.strictEqual(widget.isLocked, false, 'Should not be locked initially');

			widget.isLocked = true;
			assert.strictEqual(widget.isLocked, true, 'Should be locked after setting');
			assertInDOM(hover, 'Hover should remain in DOM after locking');

			widget.isLocked = false;
			assert.strictEqual(widget.isLocked, false, 'Should be unlocked after unsetting');

			hover.dispose();
			assertNotInDOM(hover, 'Hover should be removed from DOM after dispose');
		});

		test('sticky option should set isLocked to true', () => {
			const hover = showHover('Test', undefined, {
				persistence: { sticky: true }
			});
			assertInDOM(hover, 'Sticky hover should be in DOM');

			assert.strictEqual(asHoverWidget(hover).isLocked, true, 'Should be locked when sticky');

			hover.dispose();
			assertNotInDOM(hover, 'Sticky hover should be removed from DOM after dispose');
		});
	});

	suite('showAndFocusLastHover', () => {
		test('should recreate last disposed hover', () => {
			const target = createTarget();
			const hover = hoverService.showInstantHover({
				content: 'Remember me',
				target
			});
			assert.ok(hover);
			assertInDOM(hover, 'Initial hover should be in DOM');

			hover.dispose();
			assertNotInDOM(hover, 'Hover should be removed from DOM after dispose');

			// Should recreate the hover - verify a new hover is shown
			hoverService.showAndFocusLastHover();

			// Verify there is a hover in the DOM (it's a new hover instance)
			const hoverElements = mainWindow.document.querySelectorAll('.monaco-hover');
			assert.ok(hoverElements.length > 0, 'A hover should be recreated and in the DOM');

			// Clean up
			hoverService.hideHover(true);

			// Verify cleanup
			const remainingHovers = mainWindow.document.querySelectorAll('.monaco-hover');
			assert.strictEqual(remainingHovers.length, 0, 'No hovers should remain in DOM after cleanup');
		});
	});

	suite('layout and resize', () => {
		teardown(() => sinon.restore());

		test('plain-text updates do not suppress dismissal when moving from the target into the hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const hover = store.add(asHoverWidget(showHover('Initial', target)));
			const hoverContainer = hover.domNode.parentElement!;
			target.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: hoverContainer }));
			hoverContainer.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: target }));
			assert.strictEqual(hover.isMouseIn, true, 'The lock tracker should still include the hover');

			await timeout(100);
			assert.strictEqual(hover.updateContent('Updated during the transition'), true);
			assert.strictEqual(hover.domNode.querySelector('.hover-contents')?.textContent, 'Updated during the transition');
			await timeout(99);
			assertInDOM(hover, 'Hover should remain until the original dismissal timer fires');
			await timeout(1);
			assertNotInDOM(hover, 'A text update must not cancel dismissal when the pointer enters the hover');
			assert.strictEqual(hover.isDisposed, true);
		}));

		test('plain-text updates do not suppress a pending mouseout dismissal', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const hover = asHoverWidget(showHover('Initial', target, { persistence: { hideOnHover: false } }));
			hover.domNode.parentElement!.dispatchEvent(new MouseEvent('mouseleave'));
			const updated = hover.updateContent('Updated while the pointer is outside');
			await timeout(200);
			assert.deepStrictEqual({ updated, disposed: hover.isDisposed, inDOM: isInDOM(hover) },
				{ updated: true, disposed: true, inDOM: false });
		}));

		function showHoverWithManualLayout(): HoverWidget {
			// Text content avoids native ResizeObserver callbacks outside the fake clock.
			return asHoverWidget(showHover('Content', undefined, {
				persistence: { hideOnHover: false }
			}));
		}

		test('layout should suppress pending mouseout so content resize does not dismiss hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const hover = showHoverWithManualLayout();
			assertInDOM(hover, 'Hover should be in DOM');
			const hoverContainer = hover.domNode.parentElement!;

			// Simulate a mouseleave on the hover container (as happens when content shrinks)
			hoverContainer.dispatchEvent(new MouseEvent('mouseleave'));

			// Before the debounce timer fires, trigger a layout (as ResizeObserver would)
			hover.layout();

			await timeout(200);

			assertInDOM(hover, 'Hover should remain in DOM after layout suppresses mouseout');

			hover.dispose();
			assertNotInDOM(hover, 'Hover should be removed from DOM after dispose');
		}));

		test('hover should still dismiss on mouseout when no layout occurs', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const hover = showHoverWithManualLayout();
			assertInDOM(hover, 'Hover should be in DOM');
			const hoverContainer = hover.domNode.parentElement!;
			const layoutSpy = sinon.spy(hover, 'layout');

			hoverContainer.dispatchEvent(new MouseEvent('mouseleave'));

			await timeout(199);
			assertInDOM(hover, 'Hover should remain in DOM until the mouseout debounce fires');
			await timeout(1);

			assert.deepStrictEqual({
				layoutCalls: layoutSpy.callCount,
				mouseIn: hover.isMouseIn,
				disposed: hover.isDisposed,
				inDOM: isInDOM(hover)
			}, {
				layoutCalls: 0,
				mouseIn: false,
				disposed: true,
				inDOM: false
			});
		}));

		test('suppression clears after mouse re-enters and a new mouseleave dismisses normally', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const hover = showHoverWithManualLayout();
			assertInDOM(hover, 'Hover should be in DOM');
			const hoverContainer = hover.domNode.parentElement!;

			// Simulate mouseleave + layout to suppress
			hoverContainer.dispatchEvent(new MouseEvent('mouseleave'));
			hover.layout();
			await timeout(200);
			assertInDOM(hover, 'Hover should remain after suppressed mouseout');

			// Mouse re-enters, clearing the suppression flag
			hoverContainer.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

			// Mouse leaves again — this time no layout, so it should dismiss
			hoverContainer.dispatchEvent(new MouseEvent('mouseleave'));
			await timeout(200);

			assertNotInDOM(hover, 'Hover should dismiss on normal mouseout after suppression was cleared');
		}));

		test('clicking outside should dismiss non-sticky hover', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const target = createTarget();
			const content = document.createElement('div');
			content.textContent = 'Content';

			const hover = hoverService.showInstantHover({
				content,
				target
			});
			assert.ok(hover);
			assertInDOM(hover, 'Hover should be in DOM');

			// Click outside the hover
			document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

			assertNotInDOM(hover, 'Non-sticky hover should be dismissed after clicking outside');
		}));
	});
});
