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
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../platform/configuration/test/common/testConfigurationService.js';
import { NullHoverService } from '../../../platform/hover/test/browser/nullHoverService.js';
import { MockContextKeyService, MockKeybindingService } from '../../../platform/keybinding/test/common/mockKeybindingService.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../workbench/contrib/sessions/common/sessionCommands.js';
import { LayoutEdgeTabsPosition, SESSIONS_LAYOUT_EDGE_TABS_POSITION_SETTING, SESSIONS_SIDE_PANE_AUTO_HIDE_SESSIONS_LIST_SETTING } from '../../../workbench/contrib/sessions/common/sessionConfig.js';
import { Parts } from '../../../workbench/services/layout/browser/layoutService.js';
import { getLayoutEdgeTabs, ILayoutEdgeTab, ILayoutEdgeTabsState, LayoutEdgeTabs } from '../../browser/layoutEdgeTabs.contribution.js';
import { ViewportClass } from '../../browser/layoutPolicy.js';
import { IAgentWorkbenchLayoutService, SidePaneWidth } from '../../browser/workbench.js';

suite('Sessions - Layout edge tabs', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('a single chevron swaps the side pane width and a double chevron closes or opens it wide, with links where the Sessions list follows', () => {
		const describe = (tab: ILayoutEdgeTab) => `${tab.edge ? 'edge' : 'boundary'}: ${tab.segments.map(segment => segment.action + (segment.linked ? ' (linked)' : '')).join(', ')}`;
		const tabs = (state: ILayoutEdgeTabsState) => {
			const { left, right } = getLayoutEdgeTabs(state);
			return { left: describe(left), right: describe(right) };
		};

		assert.deepStrictEqual({
			sessionsListAndChat: tabs({ sessionsListVisible: true, sidePaneVisible: false, sidePaneWidth: undefined, linked: false }),
			sessionsListAndChatLinked: tabs({ sessionsListVisible: true, sidePaneVisible: false, sidePaneWidth: undefined, linked: true }),
			wideSidePaneLinked: tabs({ sessionsListVisible: false, sidePaneVisible: true, sidePaneWidth: 'wide', linked: true }),
			narrowSidePaneLinked: tabs({ sessionsListVisible: false, sidePaneVisible: true, sidePaneWidth: 'narrow', linked: true }),
			allPartsWithoutRoomToSwap: tabs({ sessionsListVisible: true, sidePaneVisible: true, sidePaneWidth: undefined, linked: true }),
		}, {
			sessionsListAndChat: { left: 'boundary: hideSessionsList', right: 'edge: openSidePanel, openSidePanelWide' },
			sessionsListAndChatLinked: { left: 'boundary: hideSessionsList', right: 'edge: openSidePanel (linked), openSidePanelWide (linked)' },
			wideSidePaneLinked: { left: 'edge: showSessionsList (linked)', right: 'boundary: widenChat, closeSidePanel (linked)' },
			narrowSidePaneLinked: { left: 'edge: showSessionsList (linked)', right: 'boundary: widenSidePanel, closeSidePanel (linked)' },
			allPartsWithoutRoomToSwap: { left: 'boundary: hideSessionsList', right: 'boundary: closeSidePanel' },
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
		]);
		const state = { sessionsListVisible: true, sidePaneVisible: true, sidePaneWidth: 'wide' as SidePaneWidth | undefined };
		const calls: string[] = [];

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
				return part !== Parts.SIDEBAR_PART || state.sessionsListVisible;
			}
			override isSidePaneVisible(): boolean { return state.sidePaneVisible; }
			override getSidePaneWidth(): SidePaneWidth | undefined { return state.sidePaneWidth; }
			override setSidePaneWidth(width: SidePaneWidth): void { calls.push(`setSidePaneWidth: ${width}`); }
			override isEditorMaximized(): boolean { return false; }
		};
		const commandService = new class extends mock<ICommandService>() {
			override executeCommand<R>(commandId: string): Promise<R | undefined> {
				calls.push(commandId);
				return Promise.resolve(undefined);
			}
		};
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		const tabs = disposables.add(new LayoutEdgeTabs(container, layoutService, configurationService, new MockContextKeyService(), commandService, NullHoverService, new MockKeybindingService()));
		const [leftTab, rightTab] = container.querySelectorAll<HTMLElement>('.sessions-layout-edge-tab');
		return { tabs, parts, state, calls, configurationService, leftTab, rightTab };
	}

	test('places each tab on its boundary of the chat, or at an edge of the chat while the part beyond it is hidden, at the chosen position', async () => {
		const { tabs, parts, state, configurationService, leftTab, rightTab } = createTabs();
		const describe = (tab: HTMLElement) => ({
			left: tab.style.left,
			top: tab.style.top,
			segments: [...tab.querySelectorAll('.sessions-layout-edge-tab-segment')].map(segment => segment.getAttribute('aria-label')),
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

		// 16px wide tabs centered on the boundaries at 280px and 700px of a chat from 40px to 600px; 24px per segment.
		assert.deepStrictEqual({ middle, top, bottom, chatOnly, sessionsListAndChatLinked }, {
			middle: {
				left: { left: '272px', top: '308px', segments: ['Hide Sessions List'] },
				right: { left: '692px', top: '296px', segments: ['Widen Chat', 'Close Side Panel'] },
			},
			top: {
				left: { left: '272px', top: '88px', segments: ['Hide Sessions List'] },
				right: { left: '692px', top: '88px', segments: ['Widen Chat', 'Close Side Panel'] },
			},
			bottom: {
				left: { left: '272px', top: '552px', segments: ['Hide Sessions List'] },
				right: { left: '692px', top: '528px', segments: ['Widen Chat', 'Close Side Panel'] },
			},
			chatOnly: {
				left: { left: '0px', top: '308px', segments: ['Show Sessions List'] },
				right: { left: '984px', top: '296px', segments: ['Open Side Panel', 'Open Side Panel Wide'] },
			},
			sessionsListAndChatLinked: {
				left: { left: '272px', top: '308px', segments: ['Hide Sessions List'] },
				right: { left: '984px', top: '296px', segments: ['Open Side Panel. Linked to the Sessions list: opening the side panel hides the Sessions list.', 'Open Side Panel Wide. Linked to the Sessions list: opening the side panel hides the Sessions list.'] },
			},
		});
	});

	test('runs the layout commands, and opens the side pane at the width its segment shows', async () => {
		const { tabs, state, calls, rightTab } = createTabs();
		const clickSegment = async (index: number) => {
			rightTab.querySelectorAll<HTMLElement>('.sessions-layout-edge-tab-segment')[index].click();
			await timeout(0);
		};

		await clickSegment(1);
		Object.assign(state, { sidePaneVisible: false, sidePaneWidth: undefined });
		tabs.layout();
		await clickSegment(1);

		assert.deepStrictEqual(calls, [
			TOGGLE_SIDE_PANEL_COMMAND_ID,
			TOGGLE_SIDE_PANEL_COMMAND_ID,
			'setSidePaneWidth: wide',
		]);
	});
});
