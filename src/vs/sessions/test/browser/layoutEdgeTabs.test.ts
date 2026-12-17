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
import { MAXIMIZE_EDITOR_AREA_COMMAND_ID, TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { LayoutEdgeTabsPosition, SESSIONS_LAYOUT_EDGE_TABS_POSITION_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING } from '../../../workbench/contrib/sessions/common/sessionConfig.js';
import { Parts } from '../../../workbench/services/layout/browser/layoutService.js';
import { getLayoutEdgeTabs, ILayoutEdgeTab, ILayoutEdgeTabsState, LayoutEdgeTabs } from '../../browser/layoutEdgeTabs.contribution.js';
import { ILayoutEdgeTabsService, LayoutEdgeTabsService } from '../../browser/layoutEdgeTabsService.js';
import { ViewportClass } from '../../browser/layoutPolicy.js';
import { IAgentWorkbenchLayoutService, SidePaneWidth } from '../../browser/workbench.js';

suite('Sessions - Layout edge tabs', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('chevrons move a boundary one step and arrows to a bar move the side pane boundary to a window edge, with links where the layout keeps them', () => {
		const describe = (tab: ILayoutEdgeTab | undefined) => tab ? `${tab.edge ? 'edge' : 'boundary'}: ${tab.segments.map(segment => segment.action + (segment.linked ? ' (linked)' : '')).join(', ')}` : 'none';
		const tabs = (state: Partial<ILayoutEdgeTabsState>) => {
			const { left, right } = getLayoutEdgeTabs({ sessionsListVisible: true, sidePaneVisible: false, sidePaneShowsEditor: false, sidePaneMaximized: false, sidePaneWidth: undefined, linked: false, sessionsListHiddenForSidePane: false, sidePaneHiddenForSessionsList: false, ...state });
			return { left: describe(left), right: describe(right) };
		};
		const sidePane = { sessionsListVisible: false, sidePaneVisible: true, sidePaneShowsEditor: true, linked: true } as const;

		assert.deepStrictEqual({
			sessionsListAndChat: tabs({}),
			sessionsListAndChatLinked: tabs({ linked: true }),
			sessionsListInPlaceOfSidePane: tabs({ linked: true, sidePaneHiddenForSessionsList: true }),
			wideSidePaneInPlaceOfSessionsList: tabs({ ...sidePane, sidePaneWidth: 'wide', sessionsListHiddenForSidePane: true }),
			narrowSidePaneInPlaceOfSessionsList: tabs({ ...sidePane, sidePaneWidth: 'narrow', sessionsListHiddenForSidePane: true }),
			sidePaneWithSessionsListHiddenByUser: tabs({ ...sidePane, sidePaneWidth: 'wide' }),
			detailsOnly: tabs({ sidePaneVisible: true, linked: true }),
			maximizedSidePane: tabs({ ...sidePane, sidePaneMaximized: true, sessionsListHiddenForSidePane: true }),
		}, {
			sessionsListAndChat: { left: 'boundary: hideSessionsList', right: 'edge: openSidePanel, openSidePanelMaximized' },
			sessionsListAndChatLinked: { left: 'boundary: hideSessionsList', right: 'edge: openSidePanel (linked), openSidePanelMaximized' },
			sessionsListInPlaceOfSidePane: { left: 'boundary: hideSessionsList (linked)', right: 'edge: openSidePanel (linked), openSidePanelMaximized' },
			wideSidePaneInPlaceOfSessionsList: { left: 'edge: showSessionsList (linked)', right: 'boundary: maximizeSidePanel, widenChat, closeSidePanel (linked)' },
			narrowSidePaneInPlaceOfSessionsList: { left: 'edge: showSessionsList (linked)', right: 'boundary: maximizeSidePanel, widenSidePanel, closeSidePanel (linked)' },
			// Closing the side pane leaves a Sessions list hidden that the user hid.
			sidePaneWithSessionsListHiddenByUser: { left: 'edge: showSessionsList (linked)', right: 'boundary: maximizeSidePanel, widenChat, closeSidePanel' },
			detailsOnly: { left: 'boundary: hideSessionsList', right: 'boundary: closeSidePanel' },
			maximizedSidePane: { left: 'none', right: 'edge: restoreSidePanel, closeSidePanel (linked)' },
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
		const state = { sessionsListVisible: true, sidePaneVisible: true, sidePaneShowsEditor: true, sidePaneMaximized: false, sidePaneWidth: 'wide' as SidePaneWidth | undefined };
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
					case Parts.EDITOR_PART: return state.sidePaneShowsEditor;
					case Parts.CUSTOM_VIEW_GRID_PART: return false;
					default: return true;
				}
			}
			override isSidePaneVisible(): boolean { return state.sidePaneVisible; }
			override getSidePaneWidth(): SidePaneWidth | undefined { return state.sidePaneWidth; }
			override isEditorMaximized(): boolean { return state.sidePaneMaximized; }
			override isSessionsListHiddenForSidePane(): boolean { return false; }
			override isSidePaneHiddenForSessionsList(): boolean { return false; }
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
		const layoutEdgeTabsService = new LayoutEdgeTabsService();
		instantiationService.stub(ILayoutEdgeTabsService, layoutEdgeTabsService);
		const tabs = disposables.add(instantiationService.createInstance(LayoutEdgeTabs, container, TestResizeObserver));
		const [leftTab, rightTab] = container.querySelectorAll<HTMLElement>('.sessions-layout-edge-tab');
		return { tabs, container, parts, state, calls, configurationService, layoutEdgeTabsService, leftTab, rightTab, resize };
	}

	const segmentSelector = '.action-label';
	const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));

	test('places each tab on its boundary of the chat, or at an edge of the chat while the part beyond it is hidden, at the chosen position', async () => {
		const { tabs, parts, state, configurationService, leftTab, rightTab } = createTabs();
		const describe = (tab: HTMLElement) => tab.classList.contains('hidden') ? 'hidden' : ({
			left: tab.style.left,
			top: tab.style.top,
			segments: [...tab.querySelectorAll(segmentSelector)].map(segment => segment.getAttribute('aria-label')),
		});
		const placed = async (position: LayoutEdgeTabsPosition) => {
			await configurationService.setUserConfiguration(SESSIONS_LAYOUT_EDGE_TABS_POSITION_SETTING, position);
			tabs.layout();
			return { left: describe(leftTab), right: describe(rightTab) };
		};

		const middle = await placed('middle');
		const top = await placed('top');
		const bottom = await placed('bottom');
		// The Sessions list and the side pane hide, and the chat takes the window's width.
		Object.assign(state, { sessionsListVisible: false, sidePaneVisible: false, sidePaneWidth: undefined });
		parts.get(Parts.SESSIONS_PART)!.style.cssText = 'position: absolute; left: 0; top: 40px; width: 1000px; height: 560px;';
		const chatOnly = await placed('middle');
		// While the Sessions list shows, opening the side pane hides it.
		state.sessionsListVisible = true;
		parts.get(Parts.SESSIONS_PART)!.style.cssText = 'position: absolute; left: 280px; top: 40px; width: 720px; height: 560px;';
		await configurationService.setUserConfiguration(SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING, true);
		const sessionsListAndChatLinked = await placed('middle');
		// A maximized side pane covers the Sessions list and the chat.
		Object.assign(state, { sessionsListVisible: false, sidePaneVisible: true, sidePaneMaximized: true });
		parts.get(Parts.EDITOR_PART)!.style.cssText = 'position: absolute; left: 0; top: 40px; width: 1000px; height: 560px;';
		const maximized = await placed('middle');

		// 14px wide tabs centered on the boundaries at 280px and 700px of a chat from 40px to 600px; 20px per segment.
		assert.deepStrictEqual({ middle, top, bottom, chatOnly, sessionsListAndChatLinked, maximized }, {
			middle: {
				left: { left: '273px', top: '310px', segments: ['Hide Sessions List'] },
				right: { left: '693px', top: '290px', segments: ['Maximize Side Panel', 'Widen Chat', 'Close Side Panel'] },
			},
			top: {
				left: { left: '273px', top: '88px', segments: ['Hide Sessions List'] },
				right: { left: '693px', top: '88px', segments: ['Maximize Side Panel', 'Widen Chat', 'Close Side Panel'] },
			},
			bottom: {
				left: { left: '273px', top: '556px', segments: ['Hide Sessions List'] },
				right: { left: '693px', top: '516px', segments: ['Maximize Side Panel', 'Widen Chat', 'Close Side Panel'] },
			},
			chatOnly: {
				left: { left: '0px', top: '310px', segments: ['Show Sessions List'] },
				right: { left: '986px', top: '300px', segments: ['Open Side Panel', 'Open Side Panel Maximized'] },
			},
			sessionsListAndChatLinked: {
				left: { left: '273px', top: '310px', segments: ['Hide Sessions List'] },
				right: { left: '986px', top: '300px', segments: ['Open Side Panel\nLinked to the Sessions list: opening the side panel hides the Sessions list.', 'Open Side Panel Maximized'] },
			},
			maximized: {
				left: 'hidden',
				right: { left: '0px', top: '300px', segments: ['Restore Side Panel', 'Close Side Panel'] },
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

		// The tab in the middle of the Sessions list boundary spans 273px to 287px and 310px to 330px.
		assert.deepStrictEqual({ below, movedAway, above, hidden, otherWindow, unregistered: leftTab.style.top }, {
			below: '358px',
			movedAway: '310px',
			above: '282px',
			hidden: '310px',
			otherWindow: '310px',
			unregistered: '310px',
		});
	});

	test('runs the layout command of each segment', async () => {
		const { tabs, state, calls, rightTab } = createTabs();
		const clickSegment = async (index: number) => {
			rightTab.querySelectorAll<HTMLElement>(segmentSelector)[index].click();
			await timeout(0);
		};

		await clickSegment(0);
		await clickSegment(2);
		Object.assign(state, { sidePaneVisible: false, sidePaneWidth: undefined });
		tabs.layout();
		await clickSegment(0);
		await clickSegment(1);

		assert.deepStrictEqual(calls, [
			MAXIMIZE_EDITOR_AREA_COMMAND_ID,
			TOGGLE_SIDE_PANEL_COMMAND_ID,
			// Open Side Panel opens it at its width, even if it closed while maximized.
			`${TOGGLE_SIDE_PANEL_COMMAND_ID} [{"restoreMaximized":false}]`,
			// Open Side Panel Maximized
			TOGGLE_SIDE_PANEL_COMMAND_ID,
			MAXIMIZE_EDITOR_AREA_COMMAND_ID,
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
			before: ['Maximize Side Panel', 'Widen Chat', 'Close Side Panel'],
			wideDetails: ['Maximize Side Panel', 'Close Side Panel'],
			narrowDetails: ['Maximize Side Panel', 'Widen Side Panel', 'Close Side Panel'],
		});
	});
});
