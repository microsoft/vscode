/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isFullscreen } from '../../../../base/browser/browser.js';
import { addDisposableListener, EventType, getWindow, isHTMLElement, scheduleAtNextAnimationFrame } from '../../../../base/browser/dom.js';
import { EventType as TouchEventType } from '../../../../base/browser/touch.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isDefined } from '../../../../base/common/types.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { Parts } from '../../../../workbench/services/layout/browser/layoutService.js';
import { AgentWorkbenchLayout } from '../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';

/** A boundary between the parts of the desktop Agents window that a sash moves. */
type LayoutBoundary = 'sessionsList' | 'sidePane' | 'details' | 'panel';

/** The parts of the desktop Agents window whose sizes the boundaries set, and the custom view that can take the chat's place. */
type LayoutPart = Parts.SIDEBAR_PART | Parts.SESSIONS_PART | Parts.EDITOR_PART | Parts.AUXILIARYBAR_PART | Parts.PANEL_PART | Parts.CUSTOM_VIEW_GRID_PART;
const LAYOUT_PARTS: readonly LayoutPart[] = [Parts.SIDEBAR_PART, Parts.SESSIONS_PART, Parts.EDITOR_PART, Parts.AUXILIARYBAR_PART, Parts.PANEL_PART, Parts.CUSTOM_VIEW_GRID_PART];

/** The size of the window and of its parts, in CSS pixels with zoom applied. Hidden parts measure 0. */
interface ILayoutSizes {
	readonly windowWidth: number;
	readonly windowHeight: number;
	readonly sessionsListWidth: number;
	readonly chatWidth: number;
	readonly sidePaneWidth: number;
	readonly detailsWidth: number;
	readonly detailsHeight: number;
	readonly panelHeight: number;
	readonly editorMaximized: boolean;
}

type LayoutSizesClassification = {
	windowWidth: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The width of the window in CSS pixels, with zoom applied.' };
	windowHeight: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The height of the window in CSS pixels, with zoom applied.' };
	sessionsListWidth: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The width of the Sessions list, or 0 while it is hidden.' };
	chatWidth: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The width of the chat area, with all chats of the session grid, or 0 while it is hidden, such as while a custom view takes its place.' };
	sidePaneWidth: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The width of the side pane, including docked Details, or 0 while it is closed.' };
	detailsWidth: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The width of Details (the Changes and Files views), or 0 while hidden.' };
	detailsHeight: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The height of Details, which a sash sets while Details are docked above or below the editor, or 0 while hidden.' };
	panelHeight: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'The height of the bottom panel, or 0 while it is hidden.' };
	editorMaximized: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the editor area of the side pane is maximized over the Sessions list and the chat.' };
};

type WindowSizeAdjustedEvent = ILayoutSizes & {
	fullScreen: boolean;
};

type WindowSizeAdjustedClassification = LayoutSizesClassification & {
	owner: 'chrmarti';
	comment: 'The size of the desktop Agents window and of its parts once per window session, after the user first changed the window size and kept it for a few seconds. Shows the size the user works at, unlike the size the window opened at.';
	fullScreen: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the window is full screen.' };
};

type LayoutBoundaryMovedEvent = ILayoutSizes & {
	boundary: LayoutBoundary;
	reset: boolean;
};

type LayoutBoundaryMovedClassification = LayoutSizesClassification & {
	owner: 'chrmarti';
	comment: 'Tracks when the user moves a boundary between the parts of the desktop Agents window with a sash, and the sizes it leaves.';
	boundary: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The boundary that moved: sessionsList (between the Sessions list and the chat), sidePane (between the chat and the side pane), details (between the editor and Details) or panel (above the bottom panel).' };
	reset: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the user double-clicked the sash to reset the boundary, rather than dragging it.' };
};

interface ISashGesture {
	readonly sash: HTMLElement;
	readonly boundary: LayoutBoundary;
	/** The sizes before the gesture, or after its last reported change. */
	before: ILayoutSizes;
	reset: boolean;
}

/**
 * Reports how users size the desktop Agents window: the window size once per window session after the user adjusted it,
 * which the window size at load does not show, and each sash drag or double-click that moves a boundary between its parts.
 */
export class LayoutTelemetryContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.layoutTelemetry';

	/** How long an adjusted window keeps its size before that size is reported. */
	static readonly WINDOW_SIZE_SETTLE_DELAY = 5000;

	/** How far from the edge of a part the center of the sash on that edge may lie, across the gap between the parts. */
	private static readonly SASH_TOLERANCE = 8;

	/** How soon after a tap a second tap on the same sash resets it, as a sash counts a double tap. */
	private static readonly DOUBLE_TAP_DELAY = 250;

	private readonly windowSize = this._register(new DisposableStore());
	private readonly sashCheck = this._register(new MutableDisposable());
	private sashGesture: ISashGesture | undefined;
	private lastSashTap: { readonly sash: HTMLElement; readonly time: number } | undefined;

	constructor(
		@IAgentWorkbenchLayoutService private readonly layoutService: IAgentWorkbenchLayoutService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();
		if (layoutService.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop) {
			return;
		}

		this.reportAdjustedWindowSize();
		this.reportMovedBoundaries();
	}

	private reportAdjustedWindowSize(): void {
		const { width, height } = this.layoutService.mainContainerDimension;
		let last = { width, height };
		const report = this.windowSize.add(new RunOnceScheduler(() => {
			this.telemetryService.publicLog2<WindowSizeAdjustedEvent, WindowSizeAdjustedClassification>('vscodeAgents.layout/windowSizeAdjusted', {
				...this.getSizes(),
				fullScreen: isFullscreen(mainWindow),
			});
			this.windowSize.clear();
		}, LayoutTelemetryContribution.WINDOW_SIZE_SETTLE_DELAY));
		// Layouts at an unchanged size, such as when a part shows or hides, neither adjust the window nor delay the report.
		this.windowSize.add(this.layoutService.onDidLayoutMainContainer(dimension => {
			if (dimension.width !== last.width || dimension.height !== last.height) {
				last = { width: dimension.width, height: dimension.height };
				report.schedule();
			}
		}));
	}

	private reportMovedBoundaries(): void {
		const container = this.layoutService.mainContainer;
		const targetWindow = getWindow(container);
		this._register(addDisposableListener(container, EventType.POINTER_DOWN, e => {
			const sash = isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.monaco-sash') : null;
			const boundary = sash ? this.getBoundary(sash) : undefined;
			this.sashGesture = sash && boundary ? { sash, boundary, before: this.getSizes(), reset: false } : undefined;
		}, true));
		this._register(addDisposableListener(targetWindow, EventType.POINTER_UP, () => this.scheduleSashCheck(), true));
		this._register(addDisposableListener(targetWindow, 'pointercancel', () => this.scheduleSashCheck(), true));
		// A sash resets its boundary on a double-click, after the second click of a gesture whose drag left it in place.
		this._register(addDisposableListener(container, EventType.DBLCLICK, e => {
			if (this.sashGesture && isHTMLElement(e.target) && this.sashGesture.sash.contains(e.target)) {
				this.sashGesture.reset = true;
				this.scheduleSashCheck();
			}
		}, true));
		// On a touch screen, a sash resets its boundary on a second tap soon after the first. Taps do not bubble, but reach
		// this capturing listener.
		this._register(addDisposableListener(container, TouchEventType.Tap, e => {
			const gesture = this.sashGesture;
			if (!gesture || !isHTMLElement(e.target) || !gesture.sash.contains(e.target)) {
				this.lastSashTap = undefined;
				return;
			}
			const time = Date.now();
			if (this.lastSashTap?.sash === gesture.sash && time - this.lastSashTap.time < LayoutTelemetryContribution.DOUBLE_TAP_DELAY) {
				this.lastSashTap = undefined;
				gesture.reset = true;
				this.scheduleSashCheck();
			} else {
				this.lastSashTap = { sash: gesture.sash, time };
			}
		}, true));
	}

	/** Reports the gesture once the layout settled, if it moved its boundary since it started or since its last report. */
	private scheduleSashCheck(): void {
		if (!this.sashGesture || this.sashCheck.value) {
			return;
		}
		this.sashCheck.value = scheduleAtNextAnimationFrame(getWindow(this.layoutService.mainContainer), () => {
			this.sashCheck.clear();
			const gesture = this.sashGesture;
			if (!gesture) {
				return;
			}
			const after = this.getSizes();
			if (!isSameLayout(gesture.before, after)) {
				gesture.before = after;
				this.telemetryService.publicLog2<LayoutBoundaryMovedEvent, LayoutBoundaryMovedClassification>('vscodeAgents.layout/boundaryMoved', {
					...after,
					boundary: gesture.boundary,
					reset: gesture.reset,
				});
			}
		});
	}

	/**
	 * The boundary that a sash lies on. Sashes of the window's grid lie on an edge of the chat, or of a custom view in its
	 * place, also while the part beyond that edge is collapsed: the Sessions list is to its left, the side pane to its
	 * right and the bottom panel below it. While the editor or the bottom panel is maximized and hides the chat, the parts
	 * that remain take its place: the Sessions list is left of all of them, the side pane right of the panel when the
	 * panel is centered below the chat, and a panel across the whole width below the side pane. The sash of docked Details
	 * lies on an edge of Details within the side pane. Sashes within the content of a part, such as between the chats of
	 * the session grid, move no boundary.
	 */
	private getBoundary(sash: HTMLElement): LayoutBoundary | undefined {
		const chat = this.getPartRect(Parts.SESSIONS_PART) ?? this.getPartRect(Parts.CUSTOM_VIEW_GRID_PART);
		const sidePane = this.getPartRect(Parts.EDITOR_PART);
		const panel = this.getPartRect(Parts.PANEL_PART);
		const details = this.getPartRect(Parts.AUXILIARYBAR_PART);
		const rect = sash.getBoundingClientRect();
		const x = rect.left + rect.width / 2;
		const y = rect.top + rect.height / 2;
		const vertical = sash.classList.contains('vertical');
		const tolerance = LayoutTelemetryContribution.SASH_TOLERANCE;
		const near = (value: number, edge: number) => Math.abs(value - edge) <= tolerance;
		const overlapsVertically = (part: DOMRect) => rect.top <= part.bottom && part.top <= rect.bottom;
		const overlapsHorizontally = (part: DOMRect) => rect.left <= part.right && part.left <= rect.right;

		const inPart = (part: LayoutPart) => !!this.layoutService.getContainer(mainWindow, part)?.contains(sash);
		if (!LAYOUT_PARTS.some(inPart)) {
			const panelCentered = this.layoutService.getPanelAlignment() === 'center';
			if (vertical) {
				const content = [chat, sidePane, panel].filter(isDefined);
				if (content.some(overlapsVertically) && near(x, Math.min(...content.map(part => part.left)))) {
					return 'sessionsList';
				}
				const chatColumn = chat ?? (panelCentered ? panel : undefined);
				if (chatColumn && overlapsVertically(chatColumn) && near(x, chatColumn.right)
					|| sidePane && overlapsVertically(sidePane) && near(x, sidePane.left)) {
					return 'sidePane';
				}
				return undefined;
			}
			const abovePanel = chat ?? (panelCentered ? undefined : sidePane);
			if (abovePanel && overlapsHorizontally(abovePanel) && near(y, abovePanel.bottom)) {
				return 'panel';
			}
			return undefined;
		}
		if (details && inPart(Parts.EDITOR_PART) && !inPart(Parts.AUXILIARYBAR_PART)) {
			const onEdge = vertical
				? (near(x, details.left) || near(x, details.right)) && overlapsVertically(details)
				: (near(y, details.top) || near(y, details.bottom)) && overlapsHorizontally(details);
			if (onEdge) {
				return 'details';
			}
		}
		return undefined;
	}

	private getSizes(): ILayoutSizes {
		const { width, height } = this.layoutService.mainContainerDimension;
		const details = this.getPartRect(Parts.AUXILIARYBAR_PART);
		return {
			windowWidth: Math.round(width),
			windowHeight: Math.round(height),
			sessionsListWidth: Math.round(this.getPartRect(Parts.SIDEBAR_PART)?.width ?? 0),
			chatWidth: Math.round(this.getPartRect(Parts.SESSIONS_PART)?.width ?? 0),
			sidePaneWidth: Math.round(this.getPartRect(Parts.EDITOR_PART)?.width ?? 0),
			detailsWidth: Math.round(details?.width ?? 0),
			detailsHeight: Math.round(details?.height ?? 0),
			panelHeight: Math.round(this.getPartRect(Parts.PANEL_PART)?.height ?? 0),
			editorMaximized: this.layoutService.isEditorMaximized(),
		};
	}

	/** The rectangle of a visible part; the side pane is visible while it shows editor content or Details. */
	private getPartRect(part: LayoutPart): DOMRect | undefined {
		const visible = part === Parts.EDITOR_PART ? this.layoutService.isSidePaneVisible() : this.layoutService.isVisible(part);
		const rect = visible ? this.layoutService.getContainer(mainWindow, part)?.getBoundingClientRect() : undefined;
		return rect && rect.width > 0 && rect.height > 0 ? rect : undefined;
	}
}

function isSameLayout(a: ILayoutSizes, b: ILayoutSizes): boolean {
	return a.sessionsListWidth === b.sessionsListWidth
		&& a.chatWidth === b.chatWidth
		&& a.sidePaneWidth === b.sidePaneWidth
		&& a.detailsWidth === b.detailsWidth
		&& a.detailsHeight === b.detailsHeight
		&& a.panelHeight === b.panelHeight;
}
