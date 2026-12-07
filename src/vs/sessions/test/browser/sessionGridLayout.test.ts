/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener, append } from '../../../base/browser/dom.js';
import { Direction, ISerializedGrid, IView, Sizing } from '../../../base/browser/ui/grid/grid.js';
import { mainWindow } from '../../../base/browser/window.js';
import { Event } from '../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { GRID_GAP_SASH_CLASS } from '../../../workbench/browser/parts/partGrid/partGridGap.js';
import { ISessionGridEntry, ISessionGridView, SessionGridLayout } from '../../../workbench/browser/parts/sessions/sessionGridLayout.js';
import { getSessionDropDirection, getSessionDropZone } from '../../../workbench/contrib/sessions/browser/parts/sessionDropTarget.js';
import { ISessionGridState, isSessionGridState, projectSessionGrid } from '../../../workbench/browser/parts/sessions/sessionGridState.js';
import '../../../workbench/browser/media/style.css';
import '../../browser/media/workbench.css';
import '../../../workbench/contrib/sessions/browser/parts/media/chatCompositeBar.css';
import '../../../workbench/browser/parts/sessions/media/sessionsPart.css';
import '../../../workbench/contrib/sessions/browser/parts/media/sessionsGridContent.css';
import '../../../workbench/browser/media/part.css';

suite('Sessions - Grid Layout', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class View implements ISessionGridView {
		readonly element = document.createElement('input');
		readonly minimumWidth = 80;
		readonly minimumHeight = 80;
		readonly maximumWidth = Number.POSITIVE_INFINITY;
		readonly maximumHeight = Number.POSITIVE_INFINITY;
		readonly onDidChange = Event.None;
		visible = true;
		size = { width: 0, height: 0 };
		readonly contentGaps: number[] = [];
		onLayoutContainer: (() => void) | undefined;
		onLayoutContents: (() => void) | undefined;
		onVisibilityChange: ((visible: boolean) => void) | undefined;
		layout(width: number, height: number): void {
			this.layoutContainer(width, height);
			this.layoutContents();
		}
		layoutContainer(width: number, height: number): void {
			this.size = { width, height };
			this.onLayoutContainer?.();
		}
		layoutContents(gap = 0): void {
			this.contentGaps.push(gap);
			this.onLayoutContents?.();
		}
		setVisible(visible: boolean): void {
			this.visible = visible;
			this.onVisibilityChange?.(visible);
		}
	}

	function harness(scheduleLayout?: (callback: () => void) => IDisposable) {
		const grid = store.add(new SessionGridLayout(scheduleLayout));
		document.body.appendChild(grid.element);
		store.add(toDisposable(() => grid.element.remove()));
		const a = { id: 'a', view: new View() };
		const b = { id: 'b', view: new View() };
		const c = { id: 'c', view: new View(), placement: { reference: 'b', direction: Direction.Down } };
		grid.reconcile([a, b], 'a');
		grid.layout(1200, 600, 0, 0, false);
		grid.resize('a', 400, 600);
		return { grid, a, b, c };
	}

	function sizes(grid: SessionGridLayout) {
		return grid.order.map(id => ({ id, ...grid.getSize(id) }));
	}

	test('commits every leaf geometry before child layout and ignores unchanged allocations', () => {
		const { grid, a, b } = harness();
		const operations: string[] = [];
		for (const entry of [a, b]) {
			entry.view.onLayoutContainer = () => operations.push(`geometry ${entry.id}`);
			entry.view.onLayoutContents = () => operations.push(`contents ${entry.id}`);
		}
		grid.layout(1400, 700, 0, 0, false);
		grid.layout(1400, 700, 0, 0, false);
		assert.deepStrictEqual(operations, ['geometry a', 'geometry b', 'contents a', 'contents b']);
	});

	test('insets adjacent views by the configured gap and restores flush compact allocations', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'a');
		const leafElements = new Map([a, b, c].map(entry => [entry.id, entry.view.element.parentElement!]));
		const grippers = () => Array.from(grid.element.querySelectorAll<HTMLElement>('.monaco-sash'))
			.filter(sash => sash.closest('.monaco-grid-view')?.parentElement === grid.element)
			.map(sash => sash.classList.contains(GRID_GAP_SASH_CLASS));
		const snapshot = () => ({
			hasGaps: grid.element.classList.contains('session-grid-has-gaps'),
			grippers: grippers(),
			views: [a, b, c].map(entry => {
				const style = leafElements.get(entry.id)!.style;
				return {
					size: entry.view.size,
					insets: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
				};
			}),
		});

		grid.layout(1200, 600, 0, 0, false, 4);
		const gapped = snapshot();
		grid.toggleMaximized('a');
		const maximized = {
			hasGaps: grid.element.classList.contains('session-grid-has-gaps'),
			grippers: grippers(),
			size: a.view.size,
			insets: snapshot().views[0].insets,
		};
		grid.toggleMaximized('a');
		grid.layout(1200, 600, 0, 0, false);
		const compact = snapshot();

		assert.deepStrictEqual({ gapped, maximized, compact }, {
			gapped: {
				hasGaps: true,
				grippers: [true, true],
				views: [
					{ size: { width: 398, height: 600 }, insets: ['0px', '2px', '0px', '0px'] },
					{ size: { width: 798, height: 298 }, insets: ['0px', '0px', '2px', '2px'] },
					{ size: { width: 798, height: 298 }, insets: ['2px', '0px', '0px', '2px'] },
				],
			},
			maximized: {
				hasGaps: false,
				grippers: [false, false],
				size: { width: 1200, height: 600 },
				insets: ['0px', '0px', '0px', '0px'],
			},
			compact: {
				hasGaps: false,
				grippers: [false, false],
				views: [
					{ size: { width: 400, height: 600 }, insets: ['0px', '0px', '0px', '0px'] },
					{ size: { width: 800, height: 300 }, insets: ['0px', '0px', '0px', '0px'] },
					{ size: { width: 800, height: 300 }, insets: ['0px', '0px', '0px', '0px'] },
				],
			},
		});
	});

	for (const gap of [1, 4, 7, 8, 16]) {
		test(`centers thin split-chat sashes and meets adjoining ${gap}px gap midpoints`, () => {
			const { grid, a, b, c } = harness();
			const root = document.createElement('div');
			root.className = 'monaco-workbench agent-sessions-workbench';
			root.style.cssText = '--vscode-sash-size: 4px; --vscode-sash-hover-size: 4px; width: 1200px; height: 600px; position: relative;';
			const part = root.appendChild(document.createElement('div'));
			part.className = 'part sessionspart';
			part.style.cssText = 'width: 1200px; height: 600px;';
			part.appendChild(grid.element);
			document.body.appendChild(root);
			store.add(toDisposable(() => root.remove()));
			grid.reconcile([a, b, c], 'a');
			grid.layout(1200, 600, 0, 0, false, gap);
			const bounds = (view: View) => {
				const leaf = view.element.parentElement!;
				const rect = leaf.getBoundingClientRect();
				const css = mainWindow.getComputedStyle(leaf);
				return {
					left: rect.left + Number.parseFloat(css.borderLeftWidth),
					right: rect.right - Number.parseFloat(css.borderRightWidth),
					top: rect.top + Number.parseFloat(css.borderTopWidth),
					bottom: rect.bottom - Number.parseFloat(css.borderBottomWidth),
				};
			};
			const aBounds = bounds(a.view);
			const bBounds = bounds(b.view);
			const cBounds = bounds(c.view);
			const gapped = Array.from(grid.element.querySelectorAll<HTMLElement>(`.monaco-sash.${GRID_GAP_SASH_CLASS}`))
				.map(sash => {
					const vertical = sash.classList.contains('vertical');
					const rect = sash.getBoundingClientRect();
					const hover = mainWindow.getComputedStyle(sash, '::before');
					const size = vertical ? rect.width : rect.height;
					const center = (vertical ? rect.left : rect.top) + size / 2;
					const expectedCenter = vertical ? (aBounds.right + bBounds.left) / 2 : (bBounds.bottom + cBounds.top) / 2;
					return {
						size,
						hoverSize: Number.parseFloat(vertical ? hover.width : hover.height),
						centerOffset: center - expectedCenter,
						meetsCrossing: vertical || Math.abs(rect.left - (aBounds.right + bBounds.left) / 2) < 0.01,
					};
				});
			grid.layout(1200, 600, 0, 0, false, 0);
			assert.deepStrictEqual({
				gapped,
				cleared: Array.from(grid.element.querySelectorAll<HTMLElement>('.monaco-sash')).every(sash => !sash.classList.contains(GRID_GAP_SASH_CLASS)
					&& sash.style.getPropertyValue('--agents-grid-gap-offset') === ''
					&& !sash.classList.contains('workbench-sash-start-at-gap') && !sash.classList.contains('workbench-sash-end-at-gap')),
			}, {
				gapped: Array.from({ length: 2 }, () => ({ size: 4, hoverSize: 4, centerOffset: 0, meetsCrossing: true })),
				cleared: true,
			});
		});
	}

	test('hides the gripper when a constrained session sash is disabled', () => {
		const { grid, a, b } = harness();
		const workbench = mainWindow.document.createElement('div');
		workbench.classList.add('agent-sessions-workbench');
		workbench.style.setProperty('--vscode-foreground', '#ffffff');
		workbench.style.setProperty('--vscode-spacing-size20', '2px');
		workbench.style.setProperty('--vscode-cornerRadius-circle', '50%');
		workbench.style.setProperty('--agents-floating-panel-gap', '4px');
		const sessionsPart = mainWindow.document.createElement('div');
		sessionsPart.classList.add('part', 'sessionspart');
		sessionsPart.appendChild(grid.element);
		workbench.appendChild(sessionsPart);
		mainWindow.document.body.appendChild(workbench);
		store.add(toDisposable(() => workbench.remove()));

		grid.reconcile([a, b], 'a');
		const snapshot = () => {
			const sash = grid.element.querySelector<HTMLElement>(`.monaco-sash.${GRID_GAP_SASH_CLASS}`);
			assert.ok(sash);
			return {
				disabled: sash.classList.contains('disabled'),
				gripper: mainWindow.getComputedStyle(sash, '::after').content,
			};
		};
		grid.layout(400, 600, 0, 0, false, 4);
		const resizable = snapshot();
		grid.layout(160, 600, 0, 0, false, 4);
		const constrained = {
			...snapshot(),
			contentWidths: [a.view.size.width, b.view.size.width],
			wrapperWidths: [grid.getSize('a')?.width, grid.getSize('b')?.width],
		};
		grid.layout(400, 600, 0, 0, false, 4);

		assert.deepStrictEqual({ resizable, constrained, restored: snapshot() }, {
			resizable: { disabled: false, gripper: '""' },
			constrained: {
				disabled: true,
				gripper: 'none',
				contentWidths: [80, 80],
				wrapperWidths: [82, 82],
			},
			restored: { disabled: false, gripper: '""' },
		});
	});

	test('idle grippers recede across session, side-pane and panel sashes without disabling resizing', () => {
		const { grid } = harness();
		const workbench = append(document.body, $('.monaco-workbench.agent-sessions-workbench'));
		append(append(workbench, $('.part.sessionspart')), grid.element);
		append(workbench, $('.monaco-sash.vertical.sessions-side-pane-divider'));
		const splitView = append(workbench, $('.monaco-split-view2.vertical'));
		append(append(splitView, $('.sash-container')), $('.monaco-sash.horizontal'));
		append(append(append(append(splitView, $('.monaco-scrollable-element')), $('.split-view-container')), $('.split-view-view')), $('.part.panel'));
		store.add(toDisposable(() => workbench.remove()));
		grid.layout(400, 600, 0, 0, false, 4);
		const sashes = Array.from(workbench.querySelectorAll<HTMLElement>('.monaco-sash'));
		const snapshot = () => sashes.map(sash => ({
			opacity: mainWindow.getComputedStyle(sash, '::after').opacity,
			pointerEvents: mainWindow.getComputedStyle(sash).pointerEvents
		}));
		const visible = snapshot();
		workbench.setAttribute('data-sash-grippers-hidden', '');
		const hidden = snapshot();
		workbench.removeAttribute('data-sash-grippers-hidden');
		const restored = snapshot();
		const transitions = () => sashes.map(sash => {
			const style = mainWindow.getComputedStyle(sash, '::after');
			return { property: style.transitionProperty, duration: style.transitionDuration };
		});
		workbench.classList.add('monaco-enable-motion');
		const motionEnabled = transitions();
		workbench.setAttribute('data-sash-grippers-hidden', '');
		const fadeOut = transitions();
		workbench.removeAttribute('data-sash-grippers-hidden');
		const fadeIn = transitions();
		workbench.classList.replace('monaco-enable-motion', 'monaco-reduce-motion');
		assert.deepStrictEqual({ visible, hidden, restored, motionEnabled, fadeOut, fadeIn, reducedMotion: transitions() }, {
			visible: Array.from({ length: 3 }, () => ({ opacity: '1', pointerEvents: 'auto' })),
			hidden: Array.from({ length: 3 }, () => ({ opacity: '0', pointerEvents: 'auto' })),
			restored: Array.from({ length: 3 }, () => ({ opacity: '1', pointerEvents: 'auto' })),
			motionEnabled: Array.from({ length: 3 }, () => ({ property: 'opacity', duration: '0.15s' })),
			fadeOut: Array.from({ length: 3 }, () => ({ property: 'opacity', duration: '0.3s' })),
			fadeIn: Array.from({ length: 3 }, () => ({ property: 'opacity', duration: '0.15s' })),
			reducedMotion: Array.from({ length: 3 }, () => ({ property: 'all', duration: '0s' }))
		});
	});

	test('updates constraints when the density gap changes', () => {
		const { grid, a, b } = harness();
		const leaves = Reflect.get(grid, 'leaves') as ReadonlyMap<string, IView>;
		const events: number[] = [];
		store.add(leaves.get('a')!.onDidChange(() => events.push(leaves.get('a')!.minimumWidth)));
		const snapshot = () => ({
			constraints: [leaves.get('a')!.minimumWidth, leaves.get('b')!.minimumWidth],
			contentWidths: [a.view.size.width, b.view.size.width],
			wrapperWidths: [grid.getSize('a')?.width, grid.getSize('b')?.width],
		});

		grid.layout(160, 600, 0, 0, false, 4);
		const gapped = snapshot();
		grid.layout(160, 600, 0, 0, false);
		const compact = snapshot();
		grid.layout(160, 600, 0, 0, false, 4);

		assert.deepStrictEqual({ gapped, compact, restored: snapshot(), events }, {
			gapped: {
				constraints: [82, 82],
				contentWidths: [80, 80],
				wrapperWidths: [82, 82],
			},
			compact: {
				constraints: [80, 80],
				contentWidths: [80, 80],
				wrapperWidths: [80, 80],
			},
			restored: {
				constraints: [82, 82],
				contentWidths: [80, 80],
				wrapperWidths: [82, 82],
			},
			events: [82, 80, 82],
		});
	});

	test('updates constraints when the grid topology changes', () => {
		const { grid, a, b, c } = harness();
		const leaves = Reflect.get(grid, 'leaves') as ReadonlyMap<string, IView>;
		const bEvents: { width: number; height: number }[] = [];
		store.add(leaves.get('b')!.onDidChange(() => bEvents.push({
			width: leaves.get('b')!.minimumWidth,
			height: leaves.get('b')!.minimumHeight,
		})));

		grid.reconcile([a, b, c], 'a');
		grid.layout(160, 160, 0, 0, false, 4);
		const nested = {
			constraints: [b, c].map(entry => {
				const leaf = leaves.get(entry.id)!;
				return { width: leaf.minimumWidth, height: leaf.minimumHeight };
			}),
			contentSizes: [b, c].map(entry => entry.view.size),
			wrapperSizes: [b, c].map(entry => grid.getSize(entry.id)),
		};

		grid.reconcile([a, b], 'a');
		grid.layout(160, 160, 0, 0, false, 4);

		assert.deepStrictEqual({
			nested,
			flattenedConstraint: {
				width: leaves.get('b')!.minimumWidth,
				height: leaves.get('b')!.minimumHeight,
			},
			flattenedContentSize: b.view.size,
			flattenedWrapperSize: grid.getSize('b'),
			bEvents,
		}, {
			nested: {
				constraints: [{ width: 82, height: 82 }, { width: 82, height: 82 }],
				contentSizes: [{ width: 80, height: 80 }, { width: 80, height: 80 }],
				wrapperSizes: [{ width: 82, height: 82 }, { width: 82, height: 82 }],
			},
			flattenedConstraint: { width: 82, height: 80 },
			flattenedContentSize: { width: 80, height: 160 },
			flattenedWrapperSize: { width: 82, height: 160 },
			bEvents: [{ width: 82, height: 82 }, { width: 82, height: 80 }],
		});
	});

	test('propagates density gap changes when a single leaf keeps the same geometry', () => {
		const { grid, a } = harness();
		grid.reconcile([a], 'a');
		grid.layout(1200, 600, 0, 0, false);
		a.view.contentGaps.length = 0;

		grid.layout(1200, 600, 0, 0, false, 4);
		grid.layout(1200, 600, 0, 0, false);

		assert.deepStrictEqual(a.view.contentGaps, [4, 0]);
	});

	test('coalesces direct grid allocations into one cancellable frame using the latest dimensions', () => {
		const frames = new Set<() => void>();
		const { grid, a } = harness(callback => {
			frames.add(callback);
			return toDisposable(() => frames.delete(callback));
		});
		const leaves = Reflect.get(grid, 'leaves') as ReadonlyMap<string, IView>;
		const leaf = leaves.get('a')!;
		const layouts: { width: number; height: number }[] = [];
		a.view.onLayoutContents = () => layouts.push(a.view.size);
		leaf.layout(450, 650, 0, 0);
		leaf.layout(500, 700, 0, 0);
		const beforeFrame = { frames: frames.size, layouts: layouts.length, size: a.view.size };
		[...frames][0]();
		leaf.layout(500, 700, 0, 0);
		[...frames][0]();
		leaf.layout(600, 800, 0, 0);
		const cancelled = [...frames][0];
		grid.dispose();
		cancelled();
		leaf.layout(700, 900, 0, 0);
		assert.deepStrictEqual({ beforeFrame, layouts, frames: frames.size }, {
			beforeFrame: { frames: 1, layouts: 0, size: { width: 400, height: 600 } },
			layouts: [{ width: 500, height: 700 }],
			frames: 0,
		});
	});

	test('reentrant geometry changes settle before child reads and keep the latest allocation', () => {
		const { grid, a, b } = harness();
		const layouts: { id: string; width: number; height: number }[] = [];
		a.view.onLayoutContainer = () => {
			a.view.onLayoutContainer = undefined;
			grid.layout(1500, 750, 0, 0, false);
		};
		for (const entry of [a, b]) {
			entry.view.onLayoutContents = () => layouts.push({ id: entry.id, ...entry.view.size });
		}
		grid.layout(1300, 650, 0, 0, false);
		assert.deepStrictEqual(layouts, sizes(grid));
	});

	test('reentrant child invalidations do not lay out siblings at superseded dimensions', () => {
		const { grid, a, b } = harness();
		const layouts: { id: string; width: number; height: number }[] = [];
		a.view.onLayoutContents = () => {
			a.view.onLayoutContents = () => layouts.push({ id: 'a', ...a.view.size });
			grid.layout(1500, 750, 0, 0, false);
		};
		b.view.onLayoutContents = () => layouts.push({ id: 'b', ...b.view.size });
		grid.layout(1300, 650, 0, 0, false);
		assert.deepStrictEqual(layouts, sizes(grid));
	});

	test('removed leaves receive no pending geometry or child work', () => {
		const { grid, a, b } = harness();
		const operations: string[] = [];
		a.view.onLayoutContainer = () => {
			a.view.onLayoutContainer = undefined;
			grid.reconcile([a], 'a');
		};
		b.view.onLayoutContainer = () => operations.push('geometry');
		b.view.onLayoutContents = () => operations.push('contents');
		grid.layout(1300, 650, 0, 0, false);
		assert.deepStrictEqual({ order: grid.order, operations }, { order: ['a'], operations: [] });
	});

	test('a view removed by its visibility notification receives no subsequent child layout', () => {
		const { grid, a, b } = harness();
		grid.toggleMaximized('b');
		let layouts = 0;
		a.view.onLayoutContents = () => layouts++;
		a.view.onVisibilityChange = visible => {
			if (visible) {
				grid.reconcile([b], 'b');
			}
		};
		grid.toggleMaximized('b');
		assert.deepStrictEqual({ layouts, remaining: sizes(grid) }, {
			layouts: 0, remaining: [{ id: 'b', width: 1200, height: 600 }],
		});
	});

	test('connected-tab styling preserves complete panel frames and exposed grid corners', () => {
		const root = document.createElement('div');
		root.className = 'monaco-workbench agent-sessions-workbench mac modern-ui-tabs modern-ui-connected-editor-tabs nopanel noeditorpane nosidebar';
		root.style.cssText = '--vscode-cornerRadius-large: 8px; --vscode-agents-layout-floatingPanelGap: 4px; --vscode-strokeThickness: 1px; --window-corner-radius: 16px; --modern-ui-connected-tab-border: #445566;';
		const card = document.createElement('div');
		card.className = 'part sessionspart sessions-chat-surface agents-part-card agents-card-surface';
		root.appendChild(card);
		document.body.appendChild(root);
		store.add(toDisposable(() => root.remove()));
		const grid = store.add(new SessionGridLayout());
		card.appendChild(grid.element);
		const entry = (id: string): ISessionGridEntry => {
			const element = document.createElement('div');
			element.className = 'session-view';
			return {
				id,
				view: {
					element,
					minimumWidth: 80, maximumWidth: Number.POSITIVE_INFINITY,
					minimumHeight: 80, maximumHeight: Number.POSITIVE_INFINITY,
					onDidChange: Event.None,
					layout: () => { },
					layoutContainer: (width, height) => {
						element.style.width = `${width}px`;
						element.style.height = `${height}px`;
					},
					layoutContents: () => { },
				},
			};
		};
		const a = entry('a');
		const b = entry('b');
		const c = { ...entry('c'), placement: { reference: 'b', direction: Direction.Down } };
		const d = { ...entry('d'), placement: { reference: 'a', direction: Direction.Down } };
		const corners = () => [a, b, c, d].map(({ view }) => {
			const style = mainWindow.getComputedStyle(view.element, '::after');
			return [style.borderBottomLeftRadius, style.borderBottomRightRadius];
		});
		grid.reconcile([a, b], 'a');
		grid.layout(1200, 600, 20, 100, false, 4);
		grid.reconcile([a, d, b, c], 'a');
		const split = corners();
		const frames = [a, b, c, d].map(({ view }) => {
			const style = mainWindow.getComputedStyle(view.element, '::after');
			return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
		});
		grid.reconcile([d, a, c, b].map(({ id, view }) => ({ id, view })), 'a');
		const reordered = corners();
		grid.toggleMaximized('c');
		const maximized = corners();
		grid.toggleMaximized('c');
		const unmaximized = corners();
		grid.layout(1600, 800, 40, 200, false);
		const resized = corners();
		grid.reconcile([a], 'a');
		const single = corners()[0];

		assert.deepStrictEqual({ split, frames, reordered, maximized, unmaximized, resized, single }, {
			split: [['7px', '7px'], ['7px', '7px'], ['7px', '11px'], ['11px', '7px']],
			frames: [
				['1px', '1px', '1px', '1px'],
				['1px', '1px', '1px', '1px'],
				['1px', '1px', '1px', '1px'],
				['1px', '1px', '1px', '1px'],
			],
			reordered: [['11px', '7px'], ['7px', '11px'], ['7px', '7px'], ['7px', '7px']],
			maximized: [['7px', '7px'], ['7px', '7px'], ['11px', '11px'], ['7px', '7px']],
			unmaximized: [['11px', '7px'], ['7px', '11px'], ['7px', '7px'], ['7px', '7px']],
			resized: [['11px', '7px'], ['7px', '11px'], ['7px', '7px'], ['7px', '7px']],
			single: ['11px', '11px'],
		});
	});

	test('nested insertion and removal preserve an unrelated user-sized column', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'b');
		const split = sizes(grid);
		grid.reconcile([a, b], 'b');
		assert.deepStrictEqual({ split, closed: sizes(grid) }, {
			split: [{ id: 'a', width: 400, height: 600 }, { id: 'b', width: 800, height: 300 }, { id: 'c', width: 800, height: 300 }],
			closed: [{ id: 'a', width: 400, height: 600 }, { id: 'b', width: 800, height: 600 }],
		});
	});

	test('directional moves preserve live content and owned focus across parents', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'c');
		c.view.element.value = 'unsent input';
		c.view.element.focus();
		grid.reconcile([a, { ...c, placement: { reference: 'a', direction: Direction.Down } }, b], 'c');
		assert.deepStrictEqual({
			order: grid.order, above: grid.neighbor('c', Direction.Up), right: grid.neighbor('c', Direction.Right),
			focused: document.activeElement === c.view.element, input: c.view.element.value,
		}, { order: ['a', 'c', 'b'], above: 'a', right: 'b', focused: true, input: 'unsent input' });
	});

	test('explicit placement is not overwritten by the model order when a chat pane is appended', () => {
		const { grid, a, b } = harness();
		grid.element.style.width = '1200px';
		grid.element.style.height = '600px';
		const c = { id: 'c', view: new View() };
		grid.reconcile([a, b, c], 'a');
		grid.layout(1200, 600, 0, 0, false, 4);
		const child = { id: 'child', view: new View(), placement: { reference: b.id, direction: Direction.Down } };
		const entries = [a, b, c, child];
		grid.reconcile(entries, child.id);
		const snapshot = () => ({
			order: grid.order,
			allocations: [a, b, c, child].map(entry => {
				const leaf = entry.view.element.parentElement!;
				return { id: entry.id, allocated: [leaf.clientWidth, leaf.clientHeight], laidOut: [entry.view.size.width, entry.view.size.height] };
			}),
		});
		const placed = snapshot();
		grid.reconcile(entries, b.id);
		const expected = {
			order: ['a', 'b', 'child', 'c'],
			allocations: [
				{ id: 'a', allocated: [398, 600], laidOut: [398, 600] },
				{ id: 'b', allocated: [396, 298], laidOut: [396, 298] },
				{ id: 'c', allocated: [398, 600], laidOut: [398, 600] },
				{ id: 'child', allocated: [396, 298], laidOut: [396, 298] },
			],
		};
		assert.deepStrictEqual({ placed, afterFocus: snapshot() }, { placed: expected, afterFocus: expected });
		grid.reconcile([b, c, child], child.id);
		assert.deepStrictEqual({
			order: grid.order,
			geometry: [b, c, child].map(entry => ({ id: entry.id, ...entry.view.size })),
		}, {
			order: ['b', 'child', 'c'],
			geometry: [{ id: 'b', width: 398, height: 298 }, { id: 'c', width: 798, height: 600 }, { id: 'child', width: 398, height: 298 }],
		});
	});

	test('closing a restored parent preserves the topology of retained panes despite binding order', () => {
		const { grid, a, b } = harness();
		const child = { id: 'child', view: new View(), placement: { reference: b.id, direction: Direction.Left } };
		grid.reconcile([a, b, child], child.id);
		grid.resize(child.id, 300, 600);
		const saved = grid.serialize()!;
		const restored = harness();
		const restoredChild = { id: child.id, view: new View() };
		restored.grid.reconcile([restored.a, restored.b, restoredChild], child.id);
		restored.grid.restore(saved);
		restoredChild.view.element.value = 'retained draft';
		restoredChild.view.element.focus();
		grid.reconcile([b, child], child.id);
		restored.grid.reconcile([restored.b, restoredChild], child.id);
		assert.deepStrictEqual({
			geometry: restored.grid.serialize(),
			sizes: sizes(restored.grid),
			connected: restoredChild.view.element.isConnected,
			focused: document.activeElement === restoredChild.view.element,
			input: restoredChild.view.element.value,
		}, { geometry: grid.serialize(), sizes: sizes(grid), connected: true, focused: true, input: 'retained draft' });
	});

	test('reordering and balanced arrangement never steal external focus', () => {
		const { grid, a, b, c } = harness();
		const outside = document.createElement('input');
		document.body.appendChild(outside);
		store.add(toDisposable(() => outside.remove()));
		outside.focus();
		grid.reconcile([{ id: c.id, view: c.view }, a, b], 'a');
		grid.arrange();
		assert.deepStrictEqual({ order: grid.order, focused: document.activeElement === outside }, { order: ['c', 'a', 'b'], focused: true });
	});

	test('even sizes keep the arrangement, live content and focus, and leave maximization', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'c');
		grid.resize('c', 800, 200);
		c.view.element.value = 'unsent input';
		c.view.element.focus();
		grid.toggleMaximized('c');
		grid.evenSizes();
		assert.deepStrictEqual({
			geometry: sizes(grid), maximized: grid.maximized,
			focused: document.activeElement === c.view.element, input: c.view.element.value,
		}, {
			geometry: [{ id: 'a', width: 600, height: 600 }, { id: 'b', width: 600, height: 300 }, { id: 'c', width: 600, height: 300 }],
			maximized: undefined, focused: true, input: 'unsent input',
		});
	});

	test('distributed sizing evens the row or column a pane opens in, moves within or into, or leaves', () => {
		const { grid, a, b } = harness();
		grid.resize('a', 300, 600);
		const c = { id: 'c', view: new View() };
		grid.reconcile([a, b, c], 'c', Sizing.Distribute);
		const opened = sizes(grid);
		grid.resize('a', 300, 600);
		grid.reconcile([a, b, { ...c, placement: { reference: a.id, direction: Direction.Left } }], 'c', Sizing.Distribute);
		const reordered = sizes(grid);
		grid.reconcile([a, b, { ...c, placement: { reference: b.id, direction: Direction.Down } }], 'c', Sizing.Distribute);
		const moved = sizes(grid);
		grid.reconcile([a, b], 'b', Sizing.Distribute);
		assert.deepStrictEqual({ opened, reordered, moved, closed: sizes(grid) }, {
			opened: [{ id: 'a', width: 400, height: 600 }, { id: 'b', width: 400, height: 600 }, { id: 'c', width: 400, height: 600 }],
			reordered: [{ id: 'c', width: 400, height: 600 }, { id: 'a', width: 400, height: 600 }, { id: 'b', width: 400, height: 600 }],
			moved: [{ id: 'a', width: 600, height: 600 }, { id: 'b', width: 600, height: 300 }, { id: 'c', width: 600, height: 300 }],
			closed: [{ id: 'a', width: 600, height: 600 }, { id: 'b', width: 600, height: 600 }],
		});
	});

	test('swapping two panes keeps the size of each place, and moves no other pane, a detached one included', () => {
		const { grid, a, b } = harness();
		const child = { id: 'child', view: new View(), placement: { reference: b.id, direction: Direction.Left } };
		grid.reconcile([a, b, child], 'b');
		grid.resize('a', 300, 600);
		b.view.element.value = 'unsent input';
		b.view.element.focus();
		const before = sizes(grid);
		const removals = new MutationObserver(() => { });
		removals.observe(grid.element, { childList: true, subtree: true });
		const moved = () => removals.takeRecords().flatMap(record => [...record.removedNodes]).map(node => [a, b, child].find(entry => entry.view.element === node)?.id ?? 'other');
		grid.swap('a', 'b', true);
		// The panes then give the swapped slots in their new order, the detached pane still after them.
		grid.reconcile([b, a, child], 'b');
		const slots = { geometry: sizes(grid), moved: moved(), laidOut: [a, b].map(entry => entry.view.size.width) };
		// A detached pane keeps its place in the order of the panes.
		grid.swap('child', 'b', false);
		grid.reconcile([b, a, child], 'b');
		const detached = { geometry: sizes(grid), moved: moved() };
		removals.disconnect();
		assert.deepStrictEqual({
			before, slots, detached,
			focused: document.activeElement === b.view.element, input: b.view.element.value,
		}, {
			before: [{ id: 'a', width: 300, height: 600 }, { id: 'child', width: 400, height: 600 }, { id: 'b', width: 500, height: 600 }],
			slots: { geometry: [{ id: 'b', width: 300, height: 600 }, { id: 'child', width: 400, height: 600 }, { id: 'a', width: 500, height: 600 }], moved: ['b', 'a'], laidOut: [500, 300] },
			detached: { geometry: [{ id: 'child', width: 300, height: 600 }, { id: 'b', width: 400, height: 600 }, { id: 'a', width: 500, height: 600 }], moved: ['b', 'child'] },
			focused: true, input: 'unsent input',
		});
	});

	test('swapping a pane of a row with a pane of a column gives each the width and height of its new place', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'a');
		const before = sizes(grid);
		grid.swap('a', 'c', true);
		grid.reconcile([c, b, a], 'a');
		assert.deepStrictEqual({ before, after: sizes(grid), below: grid.neighbor('b', Direction.Down), left: grid.neighbor('b', Direction.Left) }, {
			before: [{ id: 'a', width: 400, height: 600 }, { id: 'b', width: 800, height: 300 }, { id: 'c', width: 800, height: 300 }],
			after: [{ id: 'c', width: 400, height: 600 }, { id: 'b', width: 800, height: 300 }, { id: 'a', width: 800, height: 300 }],
			below: 'a', left: 'c',
		});
	});

	test('a new leaf can reference another leaf later in the same update', () => {
		const { grid, a } = harness();
		const b = { id: 'new-b', view: new View() };
		const c = { id: 'new-c', view: new View(), placement: { reference: b.id, direction: Direction.Up } };
		grid.reconcile([a, c, b], 'a');
		assert.deepStrictEqual({ order: grid.order, below: grid.neighbor(c.id, Direction.Down) }, { order: ['a', 'new-c', 'new-b'], below: b.id });
	});

	test('unequal nested geometry and maximization round-trip with existing views', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'c');
		grid.resize('c', 800, 220);
		grid.toggleMaximized('c');
		const state = grid.serialize()!;
		grid.arrange();
		grid.restore(state);
		const maximized = grid.maximized;
		grid.toggleMaximized('c');
		assert.deepStrictEqual({ maximized, sizes: sizes(grid), view: c.view.element.isConnected }, {
			maximized: 'c',
			sizes: [{ id: 'a', width: 400, height: 600 }, { id: 'b', width: 800, height: 380 }, { id: 'c', width: 800, height: 220 }],
			view: true,
		});
	});

	test('phone projection is reversible, including activation and structural edits', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'b');
		const desktop = grid.serialize();
		grid.layout(390, 780, 0, 0, true);
		const phone = { visibility: [a, b, c].map(entry => entry.view.visible), size: b.view.size, geometry: grid.serialize() };
		grid.reconcile([a, b, c], 'c');
		const switched = { visibility: [a, b, c].map(entry => entry.view.visible), size: c.view.size };
		grid.reconcile([a, c], 'c');
		grid.layout(1200, 600, 0, 0, false);
		assert.deepStrictEqual({ phone, switched, desktop: sizes(grid) }, {
			phone: { visibility: [false, true, false], size: { width: 390, height: 780 }, geometry: desktop },
			switched: { visibility: [false, false, true], size: { width: 390, height: 780 } },
			desktop: [{ id: 'a', width: 400, height: 600 }, { id: 'c', width: 800, height: 600 }],
		});
	});

	for (const exit of ['toggle', 'activate', 'insert', 'resize'] as const) {
		test(`maximized viewport resize keeps live and restored geometry identical after ${exit}`, () => {
			const live = harness();
			live.grid.reconcile([live.a, live.b, live.c], 'a');
			live.grid.resize('c', 800, 220);
			live.grid.toggleMaximized('a');
			live.grid.layout(1800, 900, 0, 0, false);
			const state = live.grid.serialize()!;
			const restored = harness();
			restored.grid.reconcile([restored.a, restored.b, restored.c], 'a');
			restored.grid.layout(1800, 900, 0, 0, false);
			restored.grid.restore(state);
			for (const { grid, a, b, c } of [live, restored]) {
				switch (exit) {
					case 'toggle': grid.toggleMaximized('a'); break;
					case 'activate': grid.reconcile([a, b, c], 'b'); break;
					case 'insert': grid.reconcile([a, b, c, { id: 'd', view: new View(), placement: { reference: 'c', direction: Direction.Down } }], 'a'); break;
					case 'resize': grid.resize('a', 650, 900); break;
				}
			}
			assert.deepStrictEqual({ geometry: live.grid.serialize(), maximized: live.grid.maximized }, { geometry: restored.grid.serialize(), maximized: undefined });
		});
	}

	test('neighbor queries do not change maximization or geometry', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'a');
		grid.toggleMaximized('a');
		const state = grid.serialize();
		const neighbor = grid.neighbor('a', Direction.Right);
		assert.deepStrictEqual({ neighbor, state: grid.serialize(), maximized: grid.maximized }, { neighbor: 'b', state, maximized: 'a' });
	});

	test('maximization projects a single live view while canonical desktop geometry scales', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'a');
		grid.resize('c', 800, 220);
		a.view.element.value = 'Keep this input';
		a.view.element.focus();
		grid.toggleMaximized('a');
		grid.layout(1800, 900, 0, 0, false);
		const desktop = { size: a.view.size, visibility: [a, b, c].map(entry => entry.view.visible), geometry: sizes(grid) };
		grid.layout(390, 780, 0, 0, true);
		const phone = { size: a.view.size, geometry: sizes(grid) };
		grid.layout(1800, 900, 0, 0, false);
		grid.toggleMaximized('a');
		assert.deepStrictEqual({ desktop, phone, restored: [a, b, c].map(entry => entry.view.size), focused: document.activeElement === a.view.element, input: a.view.element.value }, {
			desktop: {
				size: { width: 1800, height: 900 }, visibility: [true, false, false], geometry: [
					{ id: 'a', width: 600, height: 900 }, { id: 'b', width: 1200, height: 570 }, { id: 'c', width: 1200, height: 330 },
				]
			},
			phone: { size: { width: 390, height: 780 }, geometry: desktop.geometry },
			restored: [{ width: 600, height: 900 }, { width: 1200, height: 570 }, { width: 1200, height: 330 }],
			focused: true, input: 'Keep this input',
		});
	});

	test('focus restored during a phone transition does not expand a temporarily narrow pane', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'b');
		grid.arrange();
		store.add(addDisposableListener(b.view.element, 'focus', () => grid.expand('b')));
		b.view.element.focus();
		const original = grid.serialize();
		grid.layout(390, 780, 0, 0, true);
		grid.layout(160, 600, 0, 0, false);
		grid.layout(1200, 600, 0, 0, false);
		assert.deepStrictEqual({ geometry: grid.serialize(), focused: document.activeElement === b.view.element }, { geometry: original, focused: true });
	});

	test('a phone-born grid restores desktop geometry without compressing its sizes', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'b');
		const state = grid.serialize()!;
		const restored = store.add(new SessionGridLayout());
		const entries: ISessionGridEntry[] = ['a', 'b', 'c'].map(id => ({ id, view: new View() }));
		restored.reconcile(entries, 'b');
		restored.layout(390, 780, 0, 0, true);
		restored.restore(state);
		const phoneState = restored.serialize();
		restored.layout(1200, 600, 0, 0, false);
		assert.deepStrictEqual({ phoneState, desktop: sizes(restored) }, { phoneState: state, desktop: sizes(grid) });
	});

	test('a fresh phone-born grid has usable desktop allocations before its first save', () => {
		const grid = store.add(new SessionGridLayout());
		grid.reconcile(['a', 'b'].map(id => ({ id, view: new View() })), 'a');
		grid.layout(390, 780, 0, 0, true);
		assert.deepStrictEqual(sizes(grid), [{ id: 'a', width: 500, height: 800 }, { id: 'b', width: 500, height: 800 }]);
	});

	test('maximizing outside a nested branch preserves that hidden branch on reload', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'a');
		grid.resize('c', 800, 220);
		const original = grid.serialize();
		grid.toggleMaximized('a');
		const maximized = grid.serialize()!;
		grid.arrange();
		grid.restore(maximized);
		grid.toggleMaximized('a');
		assert.deepStrictEqual(grid.serialize(), original);
	});

	test('pruning and remapping persisted leaves retains nesting and removes duplicates', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'a');
		const state = grid.serialize()!;
		const partial = projectSessionGrid(state, id => id === 'b' ? undefined : id)!;
		grid.reconcile([a, c], 'a');
		grid.restore(partial);
		assert.deepStrictEqual({ order: grid.order, right: grid.neighbor('a', Direction.Right), sizes: sizes(grid) }, {
			order: ['a', 'c'], right: 'c', sizes: [{ id: 'a', width: 400, height: 600 }, { id: 'c', width: 800, height: 600 }],
		});
	});

	test('losing a maximized leaf reveals the surviving panes', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'c');
		grid.toggleMaximized('c');
		const state = grid.serialize()!;
		grid.reconcile([a, b], 'a');
		grid.restore(state);
		assert.deepStrictEqual({ maximized: grid.maximized, visible: [a, b].map(entry => entry.view.visible), sizes: sizes(grid) }, {
			maximized: undefined, visible: [true, true],
			sizes: [{ id: 'a', width: 400, height: 600 }, { id: 'b', width: 800, height: 600 }],
		});
	});

	test('a partial restore does not leave a singleton branch that prevents closing its child', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], c.id);
		const partial = projectSessionGrid(grid.serialize()!, id => id === b.id ? undefined : id)!;
		grid.reconcile([a, c], c.id);
		grid.restore(partial);
		const restored = sizes(grid);
		grid.reconcile([a], a.id);
		assert.deepStrictEqual({ restored, closed: sizes(grid) }, {
			restored: [{ id: a.id, width: 400, height: 600 }, { id: c.id, width: 800, height: 600 }],
			closed: [{ id: a.id, width: 1200, height: 600 }],
		});
	});

	test('pruning a singleton branch preserves the orientation and proportions of its nested split', () => {
		const { grid, a, b, c } = harness();
		const d = { id: 'd', view: new View(), placement: { reference: c.id, direction: Direction.Right } };
		grid.reconcile([a, b, c, d], c.id);
		const original = grid.serialize()!;
		const originalJson = JSON.stringify(original);
		const partial = projectSessionGrid(original, id => id === b.id ? undefined : id)!;
		grid.reconcile([a, c, d], c.id);
		grid.restore(partial);
		const restored = sizes(grid);
		grid.reconcile([a, c], c.id);
		assert.deepStrictEqual({ restored, removed: sizes(grid), originalUnchanged: JSON.stringify(original) === originalJson }, {
			restored: [{ id: a.id, width: 400, height: 600 }, { id: c.id, width: 400, height: 600 }, { id: d.id, width: 400, height: 600 }],
			removed: [{ id: a.id, width: 400, height: 600 }, { id: c.id, width: 800, height: 600 }],
			originalUnchanged: true,
		});
	});

	test('redirected duplicate leaves retain maximization on their surviving binding', () => {
		const { grid, a, b, c } = harness();
		grid.reconcile([a, b, c], 'c');
		grid.toggleMaximized('c');
		const state = projectSessionGrid(grid.serialize()!, id => id === 'c' ? 'b' : id)!;
		grid.reconcile([a, b], 'b');
		grid.restore(state);
		assert.deepStrictEqual({ maximized: grid.maximized, visible: [a, b].map(entry => entry.view.visible) }, { maximized: 'b', visible: [false, true] });
	});

	test('a pane saved maximized over a pane the grid no longer has restores unmaximized, and maximizes again once that pane is back', () => {
		const { grid, a, b } = harness();
		grid.toggleMaximized('a');
		const state = grid.serialize()!;
		const published = () => ({ maximized: grid.maximized, published: grid.maximizedPane.get(), visible: [a, b].map(entry => entry.view.visible) });
		grid.reconcile([a], 'a');
		grid.restore(state);
		const alone = published();
		grid.reconcile([a, b], 'a');
		grid.restore(state);
		assert.deepStrictEqual({ alone, back: published() }, {
			alone: { maximized: undefined, published: undefined, visible: [true, false] },
			back: { maximized: 'a', published: 'a', visible: [true, false] },
		});
	});

	test('two saved panes bound to one pane restore it unmaximized', () => {
		const { grid, a } = harness();
		grid.toggleMaximized('b');
		const state = projectSessionGrid(grid.serialize()!, id => id === 'b' ? 'a' : id)!;
		grid.reconcile([a], 'a');
		grid.restore(state);
		assert.deepStrictEqual({ maximized: grid.maximized, published: grid.maximizedPane.get(), visible: a.view.visible }, { maximized: undefined, published: undefined, visible: true });
	});

	test('a maximized pane stays maximized through the phone layout', () => {
		const { grid } = harness();
		grid.toggleMaximized('a');
		grid.layout(390, 780, 0, 0, true);
		const phone = grid.maximizedPane.get();
		grid.layout(1200, 600, 0, 0, false);
		assert.deepStrictEqual({ phone, desktop: grid.maximizedPane.get() }, { phone: 'a', desktop: 'a' });
	});

	test('state validation rejects malformed geometry before constructing a grid', () => {
		const { grid } = harness();
		const state: ISessionGridState = { version: 1, grid: grid.serialize()!, sessions: [{ id: 'a', resource: 'test:a', sticky: true }, { id: 'b', sticky: false }], active: 'a' };
		const invalidGrid = (overrides: Partial<ISerializedGrid>) => isSessionGridState({ ...state, grid: { ...state.grid, ...overrides } });
		assert.deepStrictEqual([
			isSessionGridState(state), isSessionGridState({ ...state, version: 2 }),
			isSessionGridState({ ...state, active: 'missing' }), invalidGrid({ width: Infinity }),
			invalidGrid({ root: { type: 'leaf', size: 1, data: { id: 'missing' } } }),
			isSessionGridState({ ...state, sessions: [state.sessions[0], state.sessions[0]] }),
			isSessionGridState({ ...state, sessions: [{ ...state.sessions[0], resource: '' }, state.sessions[1]] }),
			isSessionGridState({ ...state, sessions: [state.sessions[0]], grid: { ...state.grid, root: { type: 'leaf', size: 1, data: { id: 'a' } } } }),
		], [true, false, false, false, false, false, false, false]);
	});

	test('drop direction uses normalized nearest edges, including corners and the center', () => {
		assert.deepStrictEqual([
			[10, 200], [990, 200], [500, 10], [500, 390], [100, 40], [500, 200],
		].map(([x, y]) => getSessionDropDirection(x, y, 1000, 400)), ['left', 'right', 'up', 'down', 'left', 'left']);
	});

	test('drop zone opens in the view in its middle, and beside it within a quarter of an edge', () => {
		assert.deepStrictEqual([
			[10, 200], [990, 200], [500, 10], [500, 390], [240, 200], [260, 200], [500, 200],
		].map(([x, y]) => getSessionDropZone(x, y, 1000, 400)), ['left', 'right', 'up', 'down', 'left', 'center', 'center']);
	});
});
