/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IAICustomizationItemsModel } from '../../../chat/browser/aiCustomization/aiCustomizationItemsModel.js';
import { AICustomizationManagementSection } from '../../../chat/common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService } from '../../../chat/common/customizationHarnessService.js';
import { CustomizationCountWidget } from '../../browser/customizationCountWidget.js';
import { CUSTOMIZATION_ITEMS, observeCustomizationCount } from '../../browser/customizationItems.js';
import { IAgentHostCustomizationService } from '../../../chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';

suite('CustomizationCountWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let viewport: HTMLElement;
	let container: HTMLElement;
	let counter: CustomizationCountWidget;
	let reduced: boolean;
	let motionChanged: Emitter<void>;

	setup(async () => {
		viewport = DOM.append(mainWindow.document.body, DOM.$('div'));
		viewport.style.cssText = 'position: fixed; top: 0; left: 0; width: 100px; height: 25px; overflow: auto;';
		const content = DOM.append(viewport, DOM.$('div'));
		content.style.height = '100px';
		container = DOM.append(content, DOM.$('span'));
		container.style.cssText = 'font: 12.3px/20px monospace;';
		store.add(toDisposable(() => viewport.remove()));
		reduced = false;
		motionChanged = store.add(new Emitter<void>());
		const accessibilityService = new class extends TestAccessibilityService {
			override onDidChangeReducedMotion = motionChanged.event;
			override isMotionReduced() { return reduced; }
		};
		counter = store.add(new CustomizationCountWidget(container, accessibilityService));
		counter.setCount(124);
		await waitForIntersection(true);
	});

	async function waitForIntersection(visible: boolean): Promise<void> {
		await new Promise<void>(resolve => {
			const observer = new mainWindow.IntersectionObserver(([entry]) => {
				if ((entry.intersectionRatio > 0) === visible) {
					observer.disconnect();
					resolve();
				}
			}, { threshold: Number.EPSILON });
			store.add(toDisposable(() => observer.disconnect()));
			observer.observe(container);
		});
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
	}

	const value = () => container.querySelector('.customization-count-value')?.textContent;
	const display = () => container.querySelector('.customization-count-display')?.textContent;
	const rails = () => [...container.querySelectorAll('.customization-count-rail')].map(rail => rail.textContent);
	const animations = () => container.getAnimations({ subtree: true });
	const settle = () => timeout(150);

	function paintedDigits(): string {
		return [...container.querySelectorAll('.customization-count-digit')].map(digit => {
			const viewport = digit.getBoundingClientRect();
			const cell = [...digit.querySelectorAll('.customization-count-rail > span')].find(cell => {
				const bounds = cell.getBoundingClientRect();
				const center = bounds.top + bounds.height / 2;
				return center > viewport.top && center < viewport.bottom;
			});
			return cell?.textContent ?? '';
		}).join('').trim();
	}

	test('renders initial and unchanged counts without motion', () => {
		counter.setCount(124);
		counter.setCount(124);
		assert.deepStrictEqual({ value: value(), rails: rails(), animations: animations().length }, {
			value: '124', rails: [], animations: 0,
		});
	});

	test('rolls only changed digits upwards with an immediate accessible value', async () => {
		counter.setCount(124);
		counter.setCount(125);
		const pending = { value: value(), display: display(), animations: animations().length };
		await settle();
		const running = animations();
		const during = {
			value: value(),
			rails: rails(),
			decorative: container.querySelector('.customization-count-digits')?.getAttribute('aria-hidden'),
			duration: running.map(animation => animation.effect?.getTiming().duration),
			keyframes: running.map(animation => animation.effect instanceof KeyframeEffect ? animation.effect.getKeyframes().map(frame => frame.transform) : []),
		};
		await new Promise<void>(resolve => {
			running[0].addEventListener('finish', () => resolve(), { once: true });
			running[0].finish();
		});
		assert.deepStrictEqual({ pending, during, after: { value: value(), rails: rails(), animations: animations().length } }, {
			pending: { value: '125', display: '124', animations: 0 },
			during: { value: '125', rails: ['1', '2', '45'], decorative: 'true', duration: [360], keyframes: [['translateY(0px)', 'translateY(-50%)']] },
			after: { value: '125', rails: [], animations: 0 },
		});
	});

	test('keeps unchanged digits aligned at the handoff to the reel', async () => {
		const position = (text: Node, offset: number) => {
			const range = mainWindow.document.createRange();
			range.setStart(text, offset);
			range.setEnd(text, offset + 1);
			const rect = range.getBoundingClientRect();
			return { left: rect.left, top: rect.top };
		};
		const staticDigits = [...container.querySelectorAll('.customization-count-display > span')].slice(0, 2);
		const before = staticDigits.map(cell => position(cell.firstChild!, 0));
		counter.setCount(125);
		await settle();
		const columns = [...container.querySelectorAll('.customization-count-rail > span')].slice(0, 2);
		const after = columns.map(cell => position(cell.firstChild!, 0));
		assert.deepStrictEqual(after.map(({ left, top }, index) => [
			Math.round((left - before[index].left) * 4),
			Math.round((top - before[index].top) * 4),
		]), [[0, 0], [0, 0]]);
	});

	test('rolls decreases downwards and snaps to the latest count when interrupted', async () => {
		counter.setCount(125, false);
		counter.setCount(124);
		await settle();
		const outgoing = animations();
		const decreasing = {
			rails: rails(),
			keyframes: outgoing.map(animation => animation.effect instanceof KeyframeEffect ? animation.effect.getKeyframes().map(frame => frame.transform) : []),
		};
		counter.setCount(125);
		await settle();
		assert.deepStrictEqual({ decreasing, cancelled: outgoing.map(animation => animation.playState), value: value(), rails: rails(), animations: animations().length }, {
			decreasing: { rails: ['1', '2', '45'], keyframes: [['translateY(-50%)', 'translateY(0px)']] },
			cancelled: ['idle'], value: '125', rails: [], animations: 0,
		});
	});

	test('ignores a transient dip and rolls once to the latest lasting value', async () => {
		counter.setCount(5, false);
		counter.setCount(3);
		await timeout(60);
		const dipped = { value: value(), display: display(), animations: animations().length };
		counter.setCount(5);
		await settle();
		const restored = { value: value(), display: display(), animations: animations().length };
		counter.setCount(3);
		counter.setCount(6);
		await settle();
		assert.deepStrictEqual({ dipped, restored, display: display(), rails: rails() }, {
			dipped: { value: '3', display: '5', animations: 0 },
			restored: { value: '5', display: '5', animations: 0 },
			display: '6', rails: ['56'],
		});
	});

	test('keeps the badge visible through a transient zero and gives a newer value its own settling window', async () => {
		counter.setCount(5, false);
		counter.setCount(0);
		const zero = { count: value(), visible: container.checkVisibility(), display: display() };
		counter.setCount(6);
		await timeout(100);
		counter.setCount(3);
		await timeout(75);
		const lateDip = { display: display(), animations: animations().length };
		counter.setCount(6);
		await settle();
		assert.deepStrictEqual({ zero, lateDip, rails: rails() }, {
			zero: { count: '', visible: true, display: '5' },
			lateDip: { display: '5', animations: 0 },
			rails: ['56'],
		});
	});

	test('carries and borrows across digit boundaries', async () => {
		const endpoints = () => {
			const running = animations();
			for (const animation of running) {
				animation.currentTime = 0;
			}
			const start = paintedDigits();
			for (const animation of running) {
				animation.finish();
			}
			return { start, end: paintedDigits() };
		};
		counter.setCount(99, false);
		counter.setCount(100);
		await settle();
		const carry = endpoints();
		counter.setCount(99);
		await settle();
		assert.deepStrictEqual({ carry, borrow: endpoints() }, {
			carry: { start: '99', end: '100' },
			borrow: { start: '100', end: '99' },
		});
	});

	test('cancels on collapse and does not roll again on reveal or while clipped', async () => {
		counter.setCount(125);
		await settle();
		const active = animations();
		viewport.style.display = 'none';
		await waitForIntersection(false);
		viewport.style.display = '';
		await waitForIntersection(true);
		const revealed = { value: value(), cancelled: active.map(animation => animation.playState), animations: animations().length };
		viewport.scrollTop = 45;
		await waitForIntersection(false);
		counter.setCount(126);
		assert.deepStrictEqual({ revealed, clipped: { value: value(), animations: animations().length } }, {
			revealed: { value: '125', cancelled: ['idle'], animations: 0 },
			clipped: { value: '126', animations: 0 },
		});
	});

	test('renders zero and the first nonzero count without rolling', () => {
		counter.setCount(0, false);
		const empty = { value: value(), animations: animations().length };
		counter.setCount(1);
		assert.deepStrictEqual({ empty, restored: { value: value(), animations: animations().length } }, {
			empty: { value: '', animations: 0 },
			restored: { value: '1', animations: 0 },
		});
	});

	test('settles a zero without blinking when reduced motion is enabled', async () => {
		counter.setCount(5, false);
		counter.setCount(0);
		reduced = true;
		motionChanged.fire();
		const state = () => ({ value: value(), display: display(), visible: container.checkVisibility(), animations: animations().length });
		const pending = state();
		await timeout(60);
		counter.setCount(5);
		await settle();
		const recovered = state();
		counter.setCount(0);
		await settle();
		assert.deepStrictEqual({ pending, recovered, settled: state() }, {
			pending: { value: '', display: '5', visible: true, animations: 0 },
			recovered: { value: '5', display: '5', visible: true, animations: 0 },
			settled: { value: '', display: '', visible: false, animations: 0 },
		});
	});

	test('keeps initial and switched-session discovery still until all counted categories settle', async () => {
		const session = observableValue(store, URI.parse('test:/session-a'));
		const skills = observableValue(store, 120);
		const instructions = observableValue(store, 4);
		const configs = CUSTOMIZATION_ITEMS.filter(config => config.modelSection === AICustomizationManagementSection.Skills || config.modelSection === AICustomizationManagementSection.Instructions);
		let skillsPending = new DeferredPromise<void>();
		let instructionsPending = new DeferredPromise<void>();
		let mcpPending = new DeferredPromise<void>();
		const mcpCount = observableValue(store, 0);
		const mcpConfigs = CUSTOMIZATION_ITEMS.filter(config => config.isMcp);
		store.add(observeCustomizationCount(
			upcastPartial<ICustomizationHarnessService>({ activeSessionResource: session, activeHarness: constObservable('test') }),
			upcastPartial<IAICustomizationItemsModel>({ whenSectionLoaded: section => (section === AICustomizationManagementSection.Skills ? skillsPending : instructionsPending).p }),
			upcastPartial<IAgentHostCustomizationService>({ whenCustomizationsReady: async () => { await mcpPending.p; return true; } }),
			() => [...configs, ...mcpConfigs],
			(config, reader) => (config.isMcp ? mcpCount : config.modelSection === AICustomizationManagementSection.Skills ? skills : instructions).read(reader),
			(count, animate) => counter.setCount(count, animate),
		));
		await timeout(0);
		skills.set(121, undefined);
		const initial = { count: value(), animations: animations().length };

		const oldPending = [skillsPending, instructionsPending, mcpPending];
		skillsPending = new DeferredPromise<void>();
		instructionsPending = new DeferredPromise<void>();
		mcpPending = new DeferredPromise<void>();
		session.set(URI.parse('test:/session-b'), undefined);
		await Promise.all(oldPending.map(promise => promise.complete()));
		await timeout(0);
		skills.set(128, undefined);
		await skillsPending.complete();
		instructions.set(7, undefined);
		const switched = { count: value(), animations: animations().length };

		await instructionsPending.complete();
		await timeout(0);
		mcpCount.set(3, undefined);
		await settle();
		const mcpSnapshot = { count: value(), display: display(), animations: animations().length };
		await mcpPending.complete();
		await timeout(0);
		skills.set(129, undefined);
		await settle();
		assert.deepStrictEqual({ initial, switched, mcpSnapshot, live: { count: value(), animations: animations().length } }, {
			initial: { count: '125', animations: 0 },
			switched: { count: '135', animations: 0 },
			mcpSnapshot: { count: '138', display: '138', animations: 0 },
			live: { count: '139', animations: 1 },
		});
	});

	test('keeps section and total counts still through a refetch scheduled by the first snapshot', async () => {
		const session = constObservable(URI.parse('test:/session'));
		const skills = observableValue(store, 3);
		const mcpCount = observableValue(store, 1);
		const snapshot = new DeferredPromise<void>();
		const refetch = new DeferredPromise<void>();
		let sectionLoad = Promise.resolve();
		const harness = upcastPartial<ICustomizationHarnessService>({ activeSessionResource: session, activeHarness: constObservable('test') });
		const items = upcastPartial<IAICustomizationItemsModel>({ whenSectionLoaded: () => sectionLoad });
		const host = upcastPartial<IAgentHostCustomizationService>({ whenCustomizationsReady: async () => { await snapshot.p; return true; } });
		const sectionConfigs = CUSTOMIZATION_ITEMS.filter(config => config.modelSection === AICustomizationManagementSection.Skills);
		const totalConfigs = [...sectionConfigs, ...CUSTOMIZATION_ITEMS.filter(config => config.isMcp)];
		const observe = (configs: typeof sectionConfigs) => {
			const updates: [number, boolean][] = [];
			store.add(observeCustomizationCount(harness, items, host, () => configs, (config, reader) => (config.isMcp ? mcpCount : skills).read(reader),
				(count, animate) => updates.push([count, animate])));
			return updates;
		};
		const sectionUpdates = observe(sectionConfigs);
		const totalUpdates = observe(totalConfigs);
		await timeout(0);
		sectionLoad = refetch.p;
		await snapshot.complete();
		await timeout(0);
		skills.set(5, undefined);
		await refetch.complete();
		await timeout(0);
		skills.set(6, undefined);

		assert.deepStrictEqual({ sectionUpdates, totalUpdates }, {
			sectionUpdates: [[3, false], [5, false], [6, true]],
			totalUpdates: [[4, false], [6, false], [7, true]],
		});
	});

	test('stops active motion immediately when reduced motion is enabled and on disposal', async () => {
		counter.setCount(124);
		counter.setCount(125);
		await settle();
		const active = animations();
		reduced = true;
		motionChanged.fire();
		counter.setCount(126);
		const reducedState = { value: value(), rails: rails(), animations: animations().length };
		reduced = false;
		counter.setCount(127);
		await settle();
		const beforeDispose = animations();
		counter.dispose();
		assert.deepStrictEqual({ reducedState, cancelled: active.map(animation => animation.playState), disposed: beforeDispose.map(animation => animation.playState), remaining: animations().length }, {
			reducedState: { value: '126', rails: [], animations: 0 },
			cancelled: ['idle'], disposed: ['idle'], remaining: 0,
		});
	});

	test('stops without replaying when the header expands during motion', async () => {
		counter.setCount(124);
		counter.setCount(125);
		await settle();
		const active = animations();
		counter.setCount(125, false);
		counter.setCount(125);
		assert.deepStrictEqual({ value: value(), cancelled: active.map(animation => animation.playState), rails: rails(), animations: animations().length }, {
			value: '125', cancelled: ['idle'], rails: [], animations: 0,
		});
	});
});
