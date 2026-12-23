/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, IDimension } from '../../../../../base/browser/dom.js';
import { EventType as TouchEventType } from '../../../../../base/browser/touch.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { AgentWorkbenchLayout } from '../../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { LayoutTelemetryContribution } from '../../browser/layoutTelemetry.js';

suite('Sessions - Layout telemetry', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function place(element: HTMLElement, left: number, top: number, width: number, height: number): HTMLElement {
		element.style.cssText = `position: absolute; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px;`;
		return element;
	}

	function createLayout() {
		// A 1000x600 window: the Sessions list, the chat above a tall bottom panel, and the side pane with Details on its right.
		const container = append(mainWindow.document.body, $('.monaco-workbench'));
		container.style.cssText = 'position: fixed; left: 0; top: 0; width: 1000px; height: 600px;';
		disposables.add(toDisposable(() => container.remove()));
		const sessionsList = place(append(container, $('div')), 0, 40, 280, 560);
		const chat = place(append(container, $('div')), 284, 40, 416, 200);
		const panel = place(append(container, $('div')), 284, 244, 416, 356);
		const sidePane = place(append(container, $('div')), 704, 40, 296, 560);
		const details = place(append(sidePane, $('div')), 150, 0, 146, 560);
		// Takes the place of the chat while it shows.
		const customView = place(append(container, $('div')), 284, 40, 416, 200);
		const sash = (parent: HTMLElement, orientation: 'vertical' | 'horizontal', left: number, top: number, width: number, height: number) => place(append(parent, $(`.monaco-sash.${orientation}`)), left, top, width, height);
		const sashes = {
			// Full height, so its middle lies beside the bottom panel rather than the chat.
			sessionsList: sash(container, 'vertical', 280, 40, 4, 560),
			sidePane: sash(container, 'vertical', 700, 40, 4, 560),
			panel: sash(container, 'horizontal', 284, 240, 416, 4),
			details: sash(sidePane, 'vertical', 146, 0, 4, 560),
			// Between two chats of the session grid, within the chat area.
			chatGroups: sash(chat, 'vertical', 206, 0, 4, 200),
		};
		const parts = new Map([
			[Parts.SIDEBAR_PART, sessionsList],
			[Parts.SESSIONS_PART, chat],
			[Parts.PANEL_PART, panel],
			[Parts.EDITOR_PART, sidePane],
			[Parts.AUXILIARYBAR_PART, details],
			[Parts.CUSTOM_VIEW_GRID_PART, customView],
		]);
		const hidden = new Set<Parts>([Parts.CUSTOM_VIEW_GRID_PART]);
		const state = { panelAlignment: 'center' as 'center' | 'justify', editorMaximized: false };

		let dimension: IDimension = { width: 1000, height: 600 };
		const onDidLayoutMainContainer = disposables.add(new Emitter<IDimension>());
		const layoutService = new class extends mock<IAgentWorkbenchLayoutService>() {
			override readonly agentWorkbenchLayout = AgentWorkbenchLayout.Desktop;
			override readonly mainContainer = container;
			override get mainContainerDimension() { return dimension; }
			override readonly onDidLayoutMainContainer = onDidLayoutMainContainer.event;
			override getContainer(targetWindow: Window): HTMLElement;
			override getContainer(targetWindow: Window, part: Parts): HTMLElement | undefined;
			override getContainer(_targetWindow: Window, part?: Parts): HTMLElement | undefined {
				return part === undefined ? container : parts.get(part);
			}
			override isVisible(part: Parts): boolean { return !hidden.has(part); }
			override isSidePaneVisible(): boolean { return !hidden.has(Parts.EDITOR_PART); }
			override isEditorMaximized(): boolean { return state.editorMaximized; }
			override getPanelAlignment() { return state.panelAlignment; }
		};
		const events: { name: string; data: unknown }[] = [];
		const telemetryService = new class extends mock<ITelemetryService>() {
			override publicLog2(name: string, data?: unknown): void { events.push({ name, data }); }
		};
		disposables.add(new LayoutTelemetryContribution(layoutService, telemetryService));
		const resizeWindow = (size: IDimension) => {
			dimension = size;
			onDidLayoutMainContainer.fire(size);
		};
		return { container, parts: { sessionsList, chat, panel, sidePane, details, customView }, sashes, sash, hidden, state, events, resizeWindow };
	}

	const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));

	async function gesture(sash: HTMLElement, layout: () => void, options?: { readonly doubleClick?: boolean; readonly tap?: boolean }): Promise<void> {
		sash.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		layout();
		sash.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
		if (options?.doubleClick) {
			sash.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		}
		if (options?.tap) {
			// Taps of touch gestures do not bubble.
			sash.dispatchEvent(new CustomEvent(TouchEventType.Tap));
		}
		await nextFrame();
		await nextFrame();
	}

	const boundariesMoved = (events: readonly { name: string; data: unknown }[]) => events.map(event => event.name === 'vscodeAgents.layout/boundaryMoved' ? event.data : event);

	test('reports each sash gesture that moves a boundary between parts, with the sizes it leaves', async () => {
		const { parts, sashes, events } = createLayout();

		await gesture(sashes.sessionsList, () => {
			parts.sessionsList.style.width = '300px';
			Object.assign(parts.chat.style, { left: '304px', width: '396px' });
		});
		// A sash within the chat area moves no boundary, whatever the layout does meanwhile.
		await gesture(sashes.chatGroups, () => parts.chat.style.width = '394px');
		// A click that leaves the boundary in place.
		await gesture(sashes.sidePane, () => { });
		// The second click of a double-click resets the boundary.
		await gesture(sashes.sidePane, () => {
			parts.chat.style.width = '346px';
			Object.assign(parts.sidePane.style, { left: '654px', width: '346px' });
		}, { doubleClick: true });
		await gesture(sashes.details, () => Object.assign(parts.details.style, { left: '100px', width: '246px' }));
		await gesture(sashes.panel, () => Object.assign(parts.panel.style, { top: '194px', height: '406px' }));

		const sizes = { windowWidth: 1000, windowHeight: 600, sessionsListWidth: 300, detailsHeight: 560, panelHeight: 356, editorMaximized: false };
		assert.deepStrictEqual(boundariesMoved(events), [
			{ ...sizes, chatWidth: 396, sidePaneWidth: 296, detailsWidth: 146, boundary: 'sessionsList', reset: false },
			{ ...sizes, chatWidth: 346, sidePaneWidth: 346, detailsWidth: 146, boundary: 'sidePane', reset: true },
			{ ...sizes, chatWidth: 346, sidePaneWidth: 346, detailsWidth: 246, boundary: 'details', reset: false },
			{ ...sizes, chatWidth: 346, sidePaneWidth: 346, detailsWidth: 246, panelHeight: 406, boundary: 'panel', reset: false },
		]);
	});

	test('reports reopening a collapsed Sessions list or side pane, and moving Details docked below the editor', async () => {
		const { parts, sashes, sash, hidden, events } = createLayout();

		// The Sessions list collapsed: its sash lies at the left edge of the window, beside the chat.
		hidden.add(Parts.SIDEBAR_PART);
		parts.sessionsList.style.width = '0px';
		Object.assign(parts.chat.style, { left: '4px', width: '696px' });
		sashes.sessionsList.style.left = '0px';
		await gesture(sashes.sessionsList, () => {
			hidden.delete(Parts.SIDEBAR_PART);
			parts.sessionsList.style.width = '280px';
			Object.assign(parts.chat.style, { left: '284px', width: '416px' });
		});
		// The side pane collapsed: its sash lies at the right edge of the window, beside the chat.
		hidden.add(Parts.EDITOR_PART).add(Parts.AUXILIARYBAR_PART);
		parts.chat.style.width = '712px';
		sashes.sidePane.style.left = '996px';
		await gesture(sashes.sidePane, () => {
			hidden.delete(Parts.EDITOR_PART);
			hidden.delete(Parts.AUXILIARYBAR_PART);
			parts.chat.style.width = '416px';
		});
		// Details below the editor, with a sash on their top edge that sets their height.
		place(parts.details, 0, 360, 296, 200);
		const detailsBelow = sash(parts.sidePane, 'horizontal', 0, 356, 296, 4);
		await gesture(detailsBelow, () => place(parts.details, 0, 260, 296, 300));

		const sizes = { windowWidth: 1000, windowHeight: 600, sessionsListWidth: 280, chatWidth: 416, sidePaneWidth: 296, panelHeight: 356, editorMaximized: false, reset: false };
		assert.deepStrictEqual(boundariesMoved(events), [
			{ ...sizes, detailsWidth: 146, detailsHeight: 560, boundary: 'sessionsList' },
			{ ...sizes, detailsWidth: 146, detailsHeight: 560, boundary: 'sidePane' },
			{ ...sizes, detailsWidth: 296, detailsHeight: 300, boundary: 'details' },
		]);
	});

	test('recognizes a touch double tap, and the boundaries beside a custom view in place of the chat', async () => {
		const { parts, sashes, sash, hidden, events } = createLayout();

		// The second tap soon after the first resets the boundary.
		await gesture(sashes.panel, () => { }, { tap: true });
		await gesture(sashes.panel, () => Object.assign(parts.panel.style, { top: '194px', height: '406px' }), { tap: true });
		hidden.add(Parts.SESSIONS_PART).delete(Parts.CUSTOM_VIEW_GRID_PART);
		await gesture(sashes.sessionsList, () => {
			parts.sessionsList.style.width = '300px';
			Object.assign(parts.customView.style, { left: '304px', width: '396px' });
		});
		// A sash within the custom view moves no boundary.
		const withinCustomView = sash(parts.customView, 'vertical', 0, 0, 4, 200);
		await gesture(withinCustomView, () => parts.sessionsList.style.width = '320px');

		const sizes = { windowWidth: 1000, windowHeight: 600, sidePaneWidth: 296, detailsWidth: 146, detailsHeight: 560, panelHeight: 406, editorMaximized: false };
		assert.deepStrictEqual(boundariesMoved(events), [
			{ ...sizes, sessionsListWidth: 280, chatWidth: 416, boundary: 'panel', reset: true },
			{ ...sizes, sessionsListWidth: 300, chatWidth: 0, boundary: 'sessionsList', reset: false },
		]);
	});

	test('recognizes the boundaries beside a maximized editor or bottom panel, which hide the chat', async () => {
		const { container, parts, sash, hidden, state, events } = createLayout();

		// The editor maximized over the Sessions list and the chat, above a bottom panel across the whole width.
		state.panelAlignment = 'justify';
		state.editorMaximized = true;
		hidden.add(Parts.SIDEBAR_PART).add(Parts.SESSIONS_PART);
		place(parts.sidePane, 4, 40, 996, 356);
		place(parts.details, 850, 0, 146, 356);
		place(parts.panel, 4, 400, 996, 200);
		await gesture(sash(container, 'horizontal', 4, 396, 996, 4), () => {
			parts.sidePane.style.height = parts.details.style.height = '256px';
			Object.assign(parts.panel.style, { top: '300px', height: '300px' });
		});
		// The collapsed Sessions list's sash lies at the left edge of the window.
		await gesture(sash(container, 'vertical', 0, 40, 4, 560), () => {
			hidden.delete(Parts.SIDEBAR_PART);
			Object.assign(parts.sidePane.style, { left: '284px', width: '716px' });
			Object.assign(parts.panel.style, { left: '284px', width: '716px' });
		});
		// With the panel centered, it stays in the column of the chat, left of the maximized editor.
		state.panelAlignment = 'center';
		hidden.add(Parts.SIDEBAR_PART);
		place(parts.panel, 4, 40, 300, 560);
		place(parts.sidePane, 308, 40, 692, 560);
		place(parts.details, 546, 0, 146, 560);
		await gesture(sash(container, 'vertical', 304, 40, 4, 560), () => {
			parts.panel.style.width = '350px';
			Object.assign(parts.sidePane.style, { left: '358px', width: '642px' });
		});
		// The bottom panel maximized, beside the Sessions list.
		state.editorMaximized = false;
		hidden.delete(Parts.SIDEBAR_PART);
		hidden.add(Parts.EDITOR_PART).add(Parts.AUXILIARYBAR_PART);
		place(parts.panel, 284, 40, 716, 560);
		await gesture(sash(container, 'vertical', 280, 40, 4, 560), () => {
			parts.sessionsList.style.width = '300px';
			Object.assign(parts.panel.style, { left: '304px', width: '696px' });
		});

		const sizes = { windowWidth: 1000, windowHeight: 600, chatWidth: 0, reset: false };
		assert.deepStrictEqual(boundariesMoved(events), [
			{ ...sizes, sessionsListWidth: 0, sidePaneWidth: 996, detailsWidth: 146, detailsHeight: 256, panelHeight: 300, editorMaximized: true, boundary: 'panel' },
			{ ...sizes, sessionsListWidth: 280, sidePaneWidth: 716, detailsWidth: 146, detailsHeight: 256, panelHeight: 300, editorMaximized: true, boundary: 'sessionsList' },
			{ ...sizes, sessionsListWidth: 0, sidePaneWidth: 642, detailsWidth: 146, detailsHeight: 560, panelHeight: 560, editorMaximized: true, boundary: 'sidePane' },
			{ ...sizes, sessionsListWidth: 300, sidePaneWidth: 0, detailsWidth: 0, detailsHeight: 0, panelHeight: 560, editorMaximized: false, boundary: 'sessionsList' },
		]);
	});

	test('reports the window size once per window session, after the user adjusted it and kept it for a few seconds', () => runWithFakedTimers({}, async () => {
		const { events, resizeWindow } = createLayout();
		const delay = LayoutTelemetryContribution.WINDOW_SIZE_SETTLE_DELAY;

		// Layouts at the size the window opened at are no adjustment.
		resizeWindow({ width: 1000, height: 600 });
		await timeout(delay + 1);
		const unchanged = events.length;
		resizeWindow({ width: 1200, height: 700 });
		await timeout(delay - 1);
		// Still resizing.
		resizeWindow({ width: 1000, height: 600 });
		await timeout(delay - 1);
		const whileResizing = events.length;
		// A layout at the same size, such as when a part shows, does not delay the report.
		resizeWindow({ width: 1000, height: 600 });
		await timeout(2);
		resizeWindow({ width: 1400, height: 800 });
		await timeout(delay + 1);

		assert.deepStrictEqual({ unchanged, whileResizing, events }, {
			unchanged: 0,
			whileResizing: 0,
			events: [{
				name: 'vscodeAgents.layout/windowSizeAdjusted',
				data: { windowWidth: 1000, windowHeight: 600, sessionsListWidth: 280, chatWidth: 416, sidePaneWidth: 296, detailsWidth: 146, detailsHeight: 560, panelHeight: 356, editorMaximized: false, fullScreen: false },
			}],
		});
	}));
});
