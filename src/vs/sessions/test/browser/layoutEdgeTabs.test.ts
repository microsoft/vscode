/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { timeout } from '../../../base/common/async.js';
import { Event } from '../../../base/common/event.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { constObservable } from '../../../base/common/observable.js';
import { mock } from '../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../base/test/common/virtualScheduling/runWithFakedTimers.js';
import { IMenuService } from '../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { TestInstantiationService } from '../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { MockContextKeyService, MockKeybindingService } from '../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../platform/telemetry/common/telemetryUtils.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { Parts } from '../../../workbench/services/layout/browser/layoutService.js';
import { SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID } from '../../browser/layoutActions.js';
import { getLayoutEdgeTabs, ILayoutEdgeTab, ILayoutEdgeTabSegment, ILayoutEdgeTabsState, LayoutEdgeTabs } from '../../browser/layoutEdgeTabs.contribution.js';
import { ILayoutEdgeTabsService, LayoutEdgeTabsService } from '../../browser/layoutEdgeTabsService.js';
import { ViewportClass } from '../../browser/layoutPolicy.js';
import { IAgentWorkbenchLayoutService, LinkedLayoutChange, LinkedLayoutEffect, SidePaneWidth } from '../../browser/workbench.js';

suite('Sessions - Layout edge tabs', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('chevrons move the side pane boundary to the next stop and double chevrons to the last one, saying what else the layout does', () => {
		const describeSegment = (segment: ILayoutEdgeTabSegment) => {
			const flags = [...(segment.double ? ['double'] : []), ...(segment.linkedEffect ? [segment.linkedEffect] : [])];
			return flags.length ? `${segment.action} (${flags.join(', ')})` : segment.action;
		};
		const describe = (tab: ILayoutEdgeTab | undefined) => tab ? `${tab.edge ? 'edge' : 'boundary'}: ${tab.segments.map(describeSegment).join(', ')}` : 'none';
		const tabs = (state: Partial<ILayoutEdgeTabsState>) => {
			const { left, right } = getLayoutEdgeTabs({ sessionsListVisible: true, sidePaneVisible: false, sidePaneMaximized: false, sidePaneWidth: undefined, sidePaneOpensAtEitherWidth: true, linkedEffects: {}, ...state });
			return { left: describe(left), right: describe(right) };
		};
		const sidePane = { sessionsListVisible: false, sidePaneVisible: true } as const;

		assert.deepStrictEqual({
			sessionsListAndChat: tabs({}),
			sessionsListAndChatLinked: tabs({ linkedEffects: { openSidePaneAtPanelStop: 'hideSessionsList', openSidePaneAtEditorStop: 'hideSessionsList' } }),
			// Only the editor stop needs the width of the Sessions list.
			sessionsListAndChatAdaptive: tabs({ linkedEffects: { openSidePaneAtEditorStop: 'hideSessionsList' } }),
			sessionsListInPlaceOfSidePane: tabs({ linkedEffects: { hideSessionsList: 'reopenSidePane', openSidePaneAtPanelStop: 'hideSessionsList', openSidePaneAtEditorStop: 'hideSessionsList' } }),
			closedWithoutStops: tabs({ sidePaneOpensAtEitherWidth: false, linkedEffects: { openSidePane: 'hideSessionsList' } }),
			wideSidePaneInPlaceOfSessionsList: tabs({ ...sidePane, sidePaneWidth: 'wide', linkedEffects: { showSessionsList: 'narrowSidePane', moveSidePaneToPanelStop: 'showSessionsList', closeSidePane: 'showSessionsList' } }),
			narrowSidePaneBesideSessionsList: tabs({ sidePaneVisible: true, sidePaneWidth: 'narrow', linkedEffects: { hideSessionsList: 'widenSidePane', moveSidePaneToEditorStop: 'hideSessionsList' } }),
			detailsOnly: tabs({ sidePaneVisible: true }),
			maximizedSidePane: tabs({ ...sidePane, sidePaneMaximized: true, linkedEffects: { closeSidePane: 'showSessionsList' } }),
		}, {
			sessionsListAndChat: { left: 'boundary: hideSessionsList', right: 'edge: openNarrowSidePanel, openWideSidePanel (double)' },
			sessionsListAndChatLinked: { left: 'boundary: hideSessionsList', right: 'edge: openNarrowSidePanel (hideSessionsList), openWideSidePanel (double, hideSessionsList)' },
			sessionsListAndChatAdaptive: { left: 'boundary: hideSessionsList', right: 'edge: openNarrowSidePanel, openWideSidePanel (double, hideSessionsList)' },
			sessionsListInPlaceOfSidePane: { left: 'boundary: hideSessionsList (reopenSidePane)', right: 'edge: openNarrowSidePanel (hideSessionsList), openWideSidePanel (double, hideSessionsList)' },
			// Without editor content, or without room for the two widths, the side pane reopens without stops.
			closedWithoutStops: { left: 'boundary: hideSessionsList', right: 'edge: openSidePanel (hideSessionsList)' },
			wideSidePaneInPlaceOfSessionsList: { left: 'edge: showSessionsList (narrowSidePane)', right: 'boundary: widenChat (showSessionsList), closeSidePanel (double, showSessionsList)' },
			narrowSidePaneBesideSessionsList: { left: 'boundary: hideSessionsList (widenSidePane)', right: 'boundary: widenSidePanel (hideSessionsList), closeSidePanel' },
			detailsOnly: { left: 'boundary: hideSessionsList', right: 'boundary: closeSidePanel' },
			maximizedSidePane: { left: 'none', right: 'edge: restoreSidePanel, closeSidePanel (double, showSessionsList)' },
		});
	});

	function createTabs() {
		const container = append(mainWindow.document.body, $('.monaco-workbench'));
		container.style.cssText = 'position: fixed; left: 0; top: 0; width: 1000px; height: 600px;';
		disposables.add(toDisposable(() => container.remove()));
		const createPart = (left: number, width: number) => {
			const element = append(container, $('div'));
			element.style.cssText = `position: absolute; left: ${left}px; top: 40px; width: ${width}px; height: 560px;`;
			return element;
		};
		const parts = new Map([
			[Parts.SIDEBAR_PART, createPart(0, 280)],
			[Parts.SESSIONS_PART, createPart(280, 420)],
			[Parts.EDITOR_PART, createPart(700, 300)],
			[Parts.AUXILIARYBAR_PART, createPart(850, 150)],
		]);
		const state = { sessionsListVisible: true, sidePaneVisible: true, sidePaneMaximized: false, sidePaneWidth: 'wide' as SidePaneWidth | undefined, sidePaneOpensAtEitherWidth: true, linkedEffects: {} as { [change in LinkedLayoutChange]?: LinkedLayoutEffect } };
		const calls: string[] = [];
		const resizeObservers = new Set<TestResizeObserver>();
		class TestResizeObserver implements ResizeObserver {
			private readonly targets = new Set<Element>();
			constructor(private readonly callback: ResizeObserverCallback) { resizeObservers.add(this); }
			observe(target: Element): void { this.targets.add(target); }
			unobserve(target: Element): void { this.targets.delete(target); }
			disconnect(): void { this.targets.clear(); }
			resize(target: Element): void {
				if (this.targets.has(target)) {
					this.callback([], this);
				}
			}
		}
		const resize = (target: Element) => resizeObservers.forEach(observer => observer.resize(target));

		const layoutService = new class extends mock<IAgentWorkbenchLayoutService>() {
			override readonly viewportClass = constObservable<ViewportClass>('desktop');
			override readonly onDidLayoutMainContainer = Event.None;
			override readonly onDidChangePartVisibility = Event.None;
			override readonly onDidChangeEditorMaximized = Event.None;
			override getContainer(targetWindow: Window): HTMLElement;
			override getContainer(targetWindow: Window, part: Parts): HTMLElement | undefined;
			override getContainer(_targetWindow: Window, part?: Parts): HTMLElement | undefined {
				return part === undefined ? container : parts.get(part);
			}
			override isVisible(part: Parts): boolean {
				switch (part) {
					case Parts.SIDEBAR_PART: return state.sessionsListVisible;
					case Parts.SESSIONS_PART: return !state.sidePaneMaximized;
					case Parts.CUSTOM_VIEW_GRID_PART: return false;
					default: return true;
				}
			}
			override isSidePaneVisible(): boolean { return state.sidePaneVisible; }
			override getSidePaneWidth(): SidePaneWidth | undefined { return state.sidePaneWidth; }
			override setSidePaneWidth(width: SidePaneWidth): void { calls.push(`setSidePaneWidth ${width}`); }
			override canOpenSidePaneAtEitherWidth(): boolean { return state.sidePaneOpensAtEitherWidth; }
			override isEditorMaximized(): boolean { return state.sidePaneMaximized; }
			override getLinkedLayoutEffect(change: LinkedLayoutChange): LinkedLayoutEffect | undefined { return state.linkedEffects[change]; }
		};
		const commandService = new class extends mock<ICommandService>() {
			override executeCommand<R>(commandId: string, ...args: unknown[]): Promise<R | undefined> {
				calls.push(args.length ? `${commandId} ${JSON.stringify(args)}` : commandId);
				return Promise.resolve(undefined);
			}
		};
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentWorkbenchLayoutService, layoutService);
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(ICommandService, commandService);
		instantiationService.stub(IKeybindingService, new MockKeybindingService());
		instantiationService.stub(IContextKeyService, new MockContextKeyService());
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() { });
		instantiationService.stub(IMenuService, new class extends mock<IMenuService>() { });
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		const layoutEdgeTabsService = disposables.add(new LayoutEdgeTabsService());
		instantiationService.stub(ILayoutEdgeTabsService, layoutEdgeTabsService);
		const tabs = disposables.add(instantiationService.createInstance(LayoutEdgeTabs, container, TestResizeObserver));
		const [leftTab, rightTab] = container.querySelectorAll<HTMLElement>('.sessions-layout-edge-tab');
		return { tabs, container, parts, state, calls, configurationService, layoutEdgeTabsService, leftTab, rightTab, resize };
	}

	const segmentSelector = '.action-label';
	const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));

	test('places each tab on its boundary of the chat, or at an edge of the chat while the part beyond it is hidden, below the middle', async () => {
		const { tabs, parts, state, leftTab, rightTab } = createTabs();
		const describe = (tab: HTMLElement) => tab.classList.contains('hidden') ? 'hidden' : ({
			left: tab.style.left,
			top: tab.style.top,
			segments: [...tab.querySelectorAll(segmentSelector)].map(segment => segment.getAttribute('aria-label') + (segment.classList.contains('double') ? ' (double)' : '')),
		});
		const placed = () => {
			tabs.layout();
			return { left: describe(leftTab), right: describe(rightTab) };
		};

		const sessionsListChatAndSidePane = placed();
		// The Sessions list and the side pane hide, and the chat takes the window's width.
		Object.assign(state, { sessionsListVisible: false, sidePaneVisible: false, sidePaneWidth: undefined });
		parts.get(Parts.SESSIONS_PART)!.style.cssText = 'position: absolute; left: 0; top: 40px; width: 1000px; height: 560px;';
		const chatOnly = placed();
		// While the Sessions list shows, opening the side pane hides it.
		state.sessionsListVisible = true;
		parts.get(Parts.SESSIONS_PART)!.style.cssText = 'position: absolute; left: 280px; top: 40px; width: 720px; height: 560px;';
		state.linkedEffects = { openSidePaneAtPanelStop: 'hideSessionsList', openSidePaneAtEditorStop: 'hideSessionsList' };
		const sessionsListAndChatLinked = placed();
		// A maximized side pane covers the Sessions list and the chat.
		Object.assign(state, { sessionsListVisible: false, sidePaneVisible: true, sidePaneMaximized: true });
		parts.get(Parts.EDITOR_PART)!.style.cssText = 'position: absolute; left: 0; top: 40px; width: 1000px; height: 560px;';
		const maximized = placed();

		// 14px wide tabs centered on the boundaries at 280px and 700px of a chat from 40px to 600px, 12px below its middle
		// to clear the grip of the sash; 20px per segment.
		assert.deepStrictEqual({ sessionsListChatAndSidePane, chatOnly, sessionsListAndChatLinked, maximized }, {
			sessionsListChatAndSidePane: {
				left: { left: '273px', top: '332px', segments: ['Hide Sessions List'] },
				right: { left: '693px', top: '332px', segments: ['Widen Chat', 'Close Side Panel (double)'] },
			},
			chatOnly: {
				left: { left: '0px', top: '332px', segments: ['Show Sessions List'] },
				right: { left: '986px', top: '332px', segments: ['Open Narrow Side Panel', 'Open Wide Side Panel (double)'] },
			},
			sessionsListAndChatLinked: {
				left: { left: '273px', top: '332px', segments: ['Hide Sessions List'] },
				right: { left: '986px', top: '332px', segments: ['Open Narrow Side Panel\nLinked to the Sessions list: also hides the Sessions list to make room.', 'Open Wide Side Panel\nLinked to the Sessions list: also hides the Sessions list to make room. (double)'] },
			},
			maximized: {
				left: 'hidden',
				right: { left: '0px', top: '332px', segments: ['Restore Side Panel', 'Close Side Panel (double)'] },
			},
		});
	});

	test('keeps clear of the controls at the edges of the chat, below them or above them where the boundary leaves no room below', async () => {
		const { container, layoutEdgeTabsService, leftTab, resize } = createTabs();
		// A turn switcher centered on the transcript at the left edge of the chat, like the one of the prompt timeline.
		const transcript = append(container, $('div'));
		transcript.style.cssText = 'position: absolute; left: 281px; top: 40px; width: 300px; height: 560px;';
		const turnSwitcher = append(transcript, $('div'));
		turnSwitcher.style.cssText = 'position: absolute; left: 4px; top: 50%; transform: translateY(-50%); width: 16px; height: 60px;';
		const placedAfterResize = async (target: HTMLElement) => {
			resize(target);
			await nextFrame();
			return leftTab.style.top;
		};

		const registration = layoutEdgeTabsService.keepClearOf(turnSwitcher);
		await nextFrame();
		const below = leftTab.style.top;
		// The transcript, which positions the turn switcher, takes the lower half of the chat.
		Object.assign(transcript.style, { top: '300px', height: '300px' });
		const movedAway = await placedAfterResize(transcript);
		turnSwitcher.style.height = '280px';
		const above = await placedAfterResize(turnSwitcher);
		turnSwitcher.style.display = 'none';
		const hidden = await placedAfterResize(turnSwitcher);
		// A turn switcher in another window, such as an auxiliary window, at the same position in its own viewport.
		const otherDocument = append(container, $<HTMLIFrameElement>('iframe')).contentDocument!;
		const otherTurnSwitcher = otherDocument.body.appendChild(otherDocument.createElement('div'));
		otherTurnSwitcher.style.cssText = 'position: absolute; left: 285px; top: 290px; width: 16px; height: 60px;';
		const otherRegistration = layoutEdgeTabsService.keepClearOf(otherTurnSwitcher);
		await nextFrame();
		const otherWindow = leftTab.style.top;
		otherRegistration.dispose();
		turnSwitcher.style.display = '';
		registration.dispose();
		await nextFrame();

		// The tab below the middle of the Sessions list boundary spans 273px to 287px and 332px to 352px.
		assert.deepStrictEqual({ below, movedAway, above, hidden, otherWindow, unregistered: leftTab.style.top }, {
			below: '358px',
			movedAway: '332px',
			above: '282px',
			hidden: '332px',
			otherWindow: '332px',
			unregistered: '332px',
		});
	});

	test('shows a tab only while the pointer rests near the sash of its boundary or near the tab, until it moves elsewhere', async () => {
		const { tabs, parts, leftTab, rightTab } = createTabs();
		const shown = () => [leftTab, rightTab].filter(tab => tab.classList.contains('revealed')).map(tab => tab === leftTab ? 'left' : 'right').join() || 'none';
		const movePointer = (x: number, y: number, buttons = 0) => {
			mainWindow.document.body.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, buttons, pointerType: 'mouse', bubbles: true }));
			return shown();
		};
		const pointerOut = (relatedTarget: EventTarget | null) => {
			mainWindow.document.body.dispatchEvent(new PointerEvent('pointerout', { relatedTarget, pointerType: 'mouse', bubbles: true }));
			return shown();
		};

		// The pointer shows a tab within 14px either side of its boundary at 280px or 700px, 2px of sash and 12px more. The tabs
		// span 273px to 287px and 693px to 707px across, and 332px to 352px and 332px to 372px down; the pointer shows them
		// within 24px of that.
		const steps = {
			inTheChat: movePointer(500, 300),
			onTheSessionsListSashNearTheTop: movePointer(281, 60),
			onTheSidePaneSash: movePointer(700, 100),
			alongTheSashToTheTab: movePointer(701, 350),
			nearTheTab: movePointer(728, 390),
			pastTheHoverAreaOfTheTab: movePointer(735, 360),
			nearTheHiddenTab: movePointer(672, 312),
			nearTheSashAwayFromTheTab: movePointer(712, 100),
			onTheScrollbarOfTheChatBesideTheSash: movePointer(690, 200),
			pastTheHoverAreaOfTheSash: movePointer(716, 100),
			nearTheSashWithAButtonPressed: movePointer(690, 200, 1),
			boundaryMovedAwayFromThePointer: (() => {
				movePointer(700, 200);
				// Such as after Widen Chat moved the boundary to its other stop.
				parts.get(Parts.SESSIONS_PART)!.style.cssText = 'position: absolute; left: 280px; top: 40px; width: 570px; height: 560px;';
				parts.get(Parts.EDITOR_PART)!.style.cssText = 'position: absolute; left: 850px; top: 40px; width: 150px; height: 560px;';
				tabs.layout();
				return shown();
			})(),
			outOfTheWindow: `${movePointer(850, 300)}, then ${pointerOut(null)}`,
		};

		assert.deepStrictEqual(steps, {
			inTheChat: 'none',
			onTheSessionsListSashNearTheTop: 'left',
			onTheSidePaneSash: 'right',
			alongTheSashToTheTab: 'right',
			nearTheTab: 'right',
			pastTheHoverAreaOfTheTab: 'none',
			nearTheHiddenTab: 'right',
			nearTheSashAwayFromTheTab: 'right',
			onTheScrollbarOfTheChatBesideTheSash: 'right',
			pastTheHoverAreaOfTheSash: 'none',
			nearTheSashWithAButtonPressed: 'none',
			boundaryMovedAwayFromThePointer: 'none',
			outOfTheWindow: 'right, then none',
		});
	});

	test('follows the pointer over a webview, which reports it, and treats it as gone over a frame that does not', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { container, layoutEdgeTabsService, leftTab, rightTab } = createTabs();
		const shown = () => [leftTab, rightTab].filter(tab => tab.classList.contains('revealed')).map(tab => tab === leftTab ? 'left' : 'right').join() || 'none';
		const frame = append(container, $('iframe'));
		// The window's client area starts at 100px, 50px on the screen.
		const movePointer = (x: number, y: number) => mainWindow.document.body.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, screenX: x + 100, screenY: y + 50, pointerType: 'mouse', bubbles: true }));
		const pointerOntoTheFrame = () => mainWindow.document.body.dispatchEvent(new PointerEvent('pointerout', { relatedTarget: frame, pointerType: 'mouse', bubbles: true }));
		const reportFromTheWebview = (x: number, y: number, pressed = false) => layoutEdgeTabsService.movePointerOverEmbeddedContent({ screenX: x + 100, screenY: y + 50, pressed });

		// The tab spans 693px to 707px across and 332px to 372px down.
		movePointer(700, 350);
		pointerOntoTheFrame();
		const ontoTheWebview = shown();
		reportFromTheWebview(720, 350);
		await timeout(LayoutEdgeTabs.FRAME_REPORT_GRACE * 2);
		const nearTheTab = shown();
		// The window may tell about the webview only once the pointer is over it already.
		pointerOntoTheFrame();
		await timeout(LayoutEdgeTabs.FRAME_REPORT_GRACE * 2);
		const toldLate = shown();
		reportFromTheWebview(900, 100);
		const awayFromTheTab = shown();
		// Such as while selecting text in the webview.
		reportFromTheWebview(725, 360, true);
		const nearTheTabWithAButtonHeld = shown();
		reportFromTheWebview(725, 360);
		const backNearTheTab = shown();
		movePointer(700, 350);
		pointerOntoTheFrame();
		const ontoAFrameThatDoesNotReport = shown();
		await timeout(LayoutEdgeTabs.FRAME_REPORT_GRACE * 2);

		assert.deepStrictEqual({ ontoTheWebview, nearTheTab, toldLate, awayFromTheTab, nearTheTabWithAButtonHeld, backNearTheTab, ontoAFrameThatDoesNotReport, afterAWhile: shown() }, {
			ontoTheWebview: 'right',
			nearTheTab: 'right',
			toldLate: 'right',
			awayFromTheTab: 'none',
			nearTheTabWithAButtonHeld: 'none',
			backNearTheTab: 'right',
			ontoAFrameThatDoesNotReport: 'right',
			afterAWhile: 'none',
		});
	}));

	test('shows a tab after the hover delay of the sashes unless the pointer leaves first, or right away when a touch presses near it, until a touch presses elsewhere', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { container, configurationService, leftTab, rightTab } = createTabs();
		await configurationService.setUserConfiguration('workbench.sash.hoverDelay', 300);
		const shown = () => [leftTab, rightTab].filter(tab => tab.classList.contains('revealed')).map(tab => tab === leftTab ? 'left' : 'right').join() || 'none';
		const point = (type: string, pointerType: string, x: number, relatedTarget: EventTarget | null = null) => mainWindow.document.body.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 300, pointerType, relatedTarget, bubbles: true }));

		point('pointermove', 'mouse', 280);
		const atFirst = shown();
		await timeout(200);
		const before = shown();
		// Moving along the sash keeps the delay running.
		point('pointermove', 'mouse', 282);
		await timeout(100);
		const after = shown();
		// Moving on into a frame, which reports no pointer moves to the window, before the delay is up.
		point('pointermove', 'mouse', 700);
		await timeout(100);
		point('pointerout', 'mouse', 700, append(container, $('iframe')));
		await timeout(300);
		const intoAWebviewBeforeTheDelay = shown();
		point('pointerdown', 'touch', 700);
		const touch = shown();
		// The touch ends with a pointerout without a related target.
		point('pointerout', 'touch', 700);
		const touchEnded = shown();
		point('pointerdown', 'touch', 500);
		const touchElsewhere = shown();
		point('pointerdown', 'pen', 700);
		point('pointerout', 'pen', 700);

		assert.deepStrictEqual({ atFirst, before, after, intoAWebviewBeforeTheDelay, touch, touchEnded, touchElsewhere, penEnded: shown() }, { atFirst: 'none', before: 'none', after: 'left', intoAWebviewBeforeTheDelay: 'none', touch: 'right', touchEnded: 'right', touchElsewhere: 'none', penEnded: 'right' });
	}));

	test('shows no tab while a mouse button is held, also when the layout changes, until it is released', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { tabs, configurationService, leftTab, rightTab } = createTabs();
		await configurationService.setUserConfiguration('workbench.sash.hoverDelay', 300);
		const shown = () => [leftTab, rightTab].filter(tab => tab.classList.contains('revealed')).map(tab => tab === leftTab ? 'left' : 'right').join() || 'none';
		const point = (type: string, buttons: number) => mainWindow.document.body.dispatchEvent(new PointerEvent(type, { clientX: 700, clientY: 300, buttons, pointerType: 'mouse', bubbles: true }));

		// Pressing on the side pane sash before the delay is up, such as to drag it, and holding still while the layout changes.
		point('pointermove', 0);
		await timeout(100);
		point('pointerdown', 1);
		tabs.layout();
		await timeout(400);
		const whileHeld = shown();
		point('pointerup', 0);
		await timeout(400);

		assert.deepStrictEqual({ whileHeld, released: shown() }, { whileHeld: 'none', released: 'right' });
	}));

	test('runs the layout command of each segment', async () => {
		const { tabs, state, calls, rightTab } = createTabs();
		const clickSegment = async (index: number) => {
			rightTab.querySelectorAll<HTMLElement>(segmentSelector)[index].click();
			await timeout(0);
		};

		await clickSegment(0);
		await clickSegment(1);
		Object.assign(state, { sidePaneVisible: false, sidePaneWidth: undefined });
		tabs.layout();
		await clickSegment(0);
		await clickSegment(1);
		state.sidePaneOpensAtEitherWidth = false;
		tabs.layout();
		await clickSegment(0);

		assert.deepStrictEqual(calls, [
			// Widen Chat
			SWAP_CHAT_AND_SIDE_PANEL_WIDTHS_COMMAND_ID,
			// Close Side Panel
			TOGGLE_SIDE_PANEL_COMMAND_ID,
			// Open Narrow Side Panel opens it at the right stop, even if it closed while maximized.
			`${TOGGLE_SIDE_PANEL_COMMAND_ID} [{"restoreMaximized":false}]`,
			'setSidePaneWidth narrow',
			// Open Wide Side Panel
			`${TOGGLE_SIDE_PANEL_COMMAND_ID} [{"restoreMaximized":false}]`,
			'setSidePaneWidth wide',
			// Open Side Panel, which reopens without stops
			`${TOGGLE_SIDE_PANEL_COMMAND_ID} [{"restoreMaximized":false}]`,
		]);
	});
	test('updates the swap when the Details docked beside the side pane content resize', async () => {
		const { state, parts, rightTab, resize } = createTabs();
		const segments = () => [...rightTab.querySelectorAll(segmentSelector)].map(segment => segment.getAttribute('aria-label'));

		const before = segments();
		// Wider Details leave no room for the two widths, without resizing the side pane.
		state.sidePaneWidth = undefined;
		resize(parts.get(Parts.AUXILIARYBAR_PART)!);
		await nextFrame();
		const wideDetails = segments();
		state.sidePaneWidth = 'narrow';
		resize(parts.get(Parts.AUXILIARYBAR_PART)!);
		await nextFrame();

		assert.deepStrictEqual({ before, wideDetails, narrowDetails: segments() }, {
			before: ['Widen Chat', 'Close Side Panel'],
			wideDetails: ['Close Side Panel'],
			narrowDetails: ['Widen Side Panel', 'Close Side Panel'],
		});
	});
});
