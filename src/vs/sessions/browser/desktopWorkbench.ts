/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ISerializableView, ISerializedNode, IViewSize } from '../../base/browser/ui/grid/grid.js';
import { alert } from '../../base/browser/ui/aria/aria.js';
import { localize } from '../../nls.js';
import { IEditorWillOpenEvent } from '../../workbench/common/editor.js';
import { Parts } from '../../workbench/services/layout/browser/layoutService.js';
import { DockedEditorInput } from '../../workbench/browser/parts/editor/dockedEditorInput.js';
import { addDisposableListener, EventType, getActiveElement, isHTMLElement } from '../../base/browser/dom.js';
import { mainWindow } from '../../base/browser/window.js';
import { clamp } from '../../base/common/numbers.js';
import { DetailsPosition, isSidePaneStopSwapEnabled } from '../../workbench/contrib/sessions/common/sessionConfig.js';
import { DockedAuxiliaryBarController } from './dockedAuxiliaryBarController.js';
import { DesktopMainEditorPart } from './parts/desktopEditorPart.js';
import { EDITOR_PART_DEFAULT_WIDTH, EDITOR_PART_MINIMUM_WIDTH } from '../../workbench/browser/parts/sessions/editorPartSizing.js';
import { Workbench, ISideBarResizeContext, SidePaneWidth } from './workbench.js';
import { AgentWorkbenchLayout } from '../../workbench/services/sessions/browser/sessionsHostLayoutService.js';

/**
 * Remembers the editor width captured around visibility transitions.
 */
export class DockedEditorSizeMemento {
	/** Editor node size captured when the editor is hidden with the detail still visible. */
	dockedEditorSizeBeforeHide: IViewSize | undefined;
}

/** Widths of the side pane at its two stops, as the panel and editor stops of {@link SidePaneWidth}, and the width that it shares with the chat. */
interface ISidePaneStops {
	readonly total: number;
	readonly panel: number;
	readonly editor: number;
}

/**
 * Desktop workbench: the auxiliary bar is docked inside the editor part (below
 * a shared tab bar) rather than being its own grid column. The editor part
 * ({@link DesktopMainEditorPart}) owns the auxiliary bar and its docked
 * controller; this workbench owns the docked width, the reveal-sync, and the
 * docked size bookkeeping.
 */
export class DesktopWorkbench extends Workbench {

	override get agentWorkbenchLayout(): AgentWorkbenchLayout {
		return AgentWorkbenchLayout.Desktop;
	}

	/** Node width past the detail width at which editor content counts as visible. */
	private static readonly _EDITOR_CONTENT_VISIBLE_THRESHOLD = 4;
	/** Share of the Sessions part and side pane width that the chat keeps when the Sessions list auto-hides for a side pane, until the user sets one. */
	private static readonly _REVEALED_SIDE_PANE_CHAT_SHARE = 0.3;
	/** Width the default share leaves the chat at least when the Sessions list auto-hides for a side pane. */
	private static readonly _REVEALED_SIDE_PANE_MIN_CHAT_WIDTH = 420;
	/** Below this difference between the panel and editor stops, the side pane has no stops. */
	private static readonly _MINIMUM_SIDE_PANE_STOP_DISTANCE = 100;
	/**
	 * Editor content width that the adaptive link of the Sessions list keeps beside it at the editor stop: the diff
	 * editor's default breakpoint for showing changes side by side.
	 */
	private static readonly _ADAPTIVE_EDITOR_CONTENT_WIDTH = 900;

	private _dockedAuxiliaryBarWidth = DockedAuxiliaryBarController.DEFAULT_WIDTH;
	/** Width of a side pane showing only Details when the user moved it to the editor stop, which they fill. */
	private _detailsOnlyWidth: number | undefined;
	private _dockedAuxiliaryBarHeight = DockedAuxiliaryBarController.DEFAULT_HEIGHT;
	private _syncingEditorVisibility = false;
	private _layingOutGrid = false;
	/** The editor node width last seen while the side pane is sized without the Sessions list; a user resize changes it. */
	private _revealedSidePaneWidth: number | undefined;
	/** Whether the user is resizing parts, by dragging a sash or with a resize command; only their widths are remembered. */
	private _resizingByUser = false;
	private _editorDefaultSize: { readonly width: number; readonly editorVisible: boolean } | undefined;
	private readonly _memento = new DockedEditorSizeMemento();

	override isEditorPaneVisible(): boolean {
		if (this._editorPaneVisibleWhileGridMoves !== undefined) {
			return this._editorPaneVisibleWhileGridMoves;
		}
		return this.workbenchGrid
			? this.workbenchGrid.isViewVisible(this.editorPartView)
			: super.isEditorPaneVisible();
	}

	override toggleSecondarySideBar(): void {
		const visible = this.toggleSidePane();
		alert(visible
			? localize('sidePaneVisible', "Side pane shown")
			: localize('sidePaneHidden', "Side pane hidden"));
	}

	override createWorkbenchLayout(): void {
		super.createWorkbenchLayout();
		// The grid does not report sash drags, so the resizes from a pointer pressed on a sash until it is released are the user's.
		this._register(addDisposableListener(this.workbenchGrid.element, EventType.POINTER_DOWN, e => {
			if (isHTMLElement(e.target) && e.target.closest('.monaco-sash')) {
				this._resizingByUser = true;
			}
		}, true));
		const onPointerEnd = () => this._resizingByUser = false;
		this._register(addDisposableListener(mainWindow, EventType.POINTER_UP, onPointerEnd, true));
		this._register(addDisposableListener(mainWindow, 'pointercancel', onPointerEnd, true));
	}

	override resizePart(part: Parts, sizeChangeWidth: number, sizeChangeHeight: number): void {
		// Resize commands, such as Increase Current View Size, resize as the user drags a sash.
		const resizingByUser = this._resizingByUser;
		this._resizingByUser = true;
		try {
			super.resizePart(part, sizeChangeWidth, sizeChangeHeight);
		} finally {
			this._resizingByUser = resizingByUser;
		}
	}

	override isSecondarySideBarVisible(): boolean {
		return this.isSidePaneVisible();
	}

	protected override readonly _defaultSidePaneState = { editor: true, auxiliaryBar: false };

	/**
	 * A docked-detail editor (Changes/Files) renders its content in the docked
	 * detail panel. While that panel is open and the editor area is closed,
	 * re-activating such an editor (closing a neighbouring tab, or clicking the
	 * tab) must not reveal the editor area. When the detail panel is closed the
	 * base reveal still runs so the content becomes visible.
	 */
	protected override revealEditorOnOpen(e: IEditorWillOpenEvent): void {
		if (!this.isRestored() && !this.partVisibility.editor) {
			return;
		}
		if (e.editor instanceof DockedEditorInput && this.partVisibility.auxiliaryBar && !this.partVisibility.editor) {
			return;
		}
		super.revealEditorOnOpen(e);
		if (this.isAuxiliaryBarFloating() && !this._isEditorPartAutoVisibilitySuppressed) {
			const part = this.editorGroupService.mainPart as DesktopMainEditorPart;
			const activeElement = getActiveElement();
			if (activeElement && part.groups.some(group => group.id === e.groupId) && part.auxiliaryBar.getContainer()?.contains(activeElement)) {
				part.handleEditorOpeningFromDetails();
			}
		}
	}

	override getDockedAuxiliaryBarWidth(): number {
		return this._dockedAuxiliaryBarWidth;
	}

	override setDockedAuxiliaryBarWidth(width: number): void {
		this._dockedAuxiliaryBarWidth = width;
		if (this.workbenchGrid && this.partVisibility.auxiliaryBar && !this.partVisibility.editor && this._isHorizontalDetailsPosition()) {
			this._runWithEditorVisibilitySyncSuspended(() => {
				this.workbenchGrid.resizeView(this.editorPartView, {
					width: this._detailsOnlyWidth ?? this._dockedAuxiliaryBarWidth,
					height: this.workbenchGrid.getViewSize(this.editorPartView).height,
				});
			});
		}
		this._layoutDockedAuxBar();
	}

	override getDockedAuxiliaryBarHeight(): number {
		return this._dockedAuxiliaryBarHeight ?? DockedAuxiliaryBarController.DEFAULT_HEIGHT;
	}

	override setDockedAuxiliaryBarHeight(height: number): void {
		this._dockedAuxiliaryBarHeight = Math.max(DockedAuxiliaryBarController.MIN_HEIGHT, height);
		this._layoutDockedAuxBar();
	}

	private _isHorizontalDetailsPosition(): boolean {
		const position = this.getDetailsPosition();
		return position === 'left' || position === 'right';
	}

	private _reservedDetailWidth(): number {
		return this._isHorizontalDetailsPosition() && !this.isAuxiliaryBarFloating() ? this._dockedAuxiliaryBarWidth : 0;
	}

	override getPreferredEditorPartWidth(): number | undefined {
		const stop = isSidePaneStopSwapEnabled(this.configurationService) ? this.getSidePaneWidth() : undefined;
		if (stop) {
			this.setSidePaneWidth(stop === 'wide' ? 'narrow' : 'wide');
			return this.workbenchGrid.getViewSize(this.editorPartView).width;
		}
		if (!this.partVisibility.editor) {
			return DockedAuxiliaryBarController.DEFAULT_WIDTH;
		}
		if (!this.partVisibility.auxiliaryBar || !this.workbenchGrid) {
			return undefined;
		}

		const sessionsWidth = this.workbenchGrid.getViewSize(this.sessionsPartView).width;
		const editorNodeWidth = this.workbenchGrid.getViewSize(this.editorPartView).width;
		const totalWidth = sessionsWidth + editorNodeWidth;
		const detailWidth = this._reservedDetailWidth();
		return Math.round(detailWidth + (totalWidth - detailWidth) / 2);
	}

	override setDetailsPosition(position: DetailsPosition): void {
		if (position !== this.getDetailsPosition()) {
			this._memento.dockedEditorSizeBeforeHide = undefined;
		}
		super.setDetailsPosition(position);
	}

	/** Re-layouts the docked auxiliary bar, which the editor part owns. */
	private _layoutDockedAuxBar(): void {
		(this.editorGroupService.mainPart as DesktopMainEditorPart).layoutDockedAuxiliaryBar();
	}

	protected override _applyLayoutContainerClass(): void {
		this.mainContainer.classList.toggle('dock-detail-panel', true);
	}

	protected override _auxiliaryBarLayoutWidth(): number {
		return this._reservedDetailWidth();
	}

	protected override _auxiliaryBarViewSize(): IViewSize {
		const floating = this._getFloatingDetails();
		if (floating) {
			return floating.getSize();
		}
		return this._isHorizontalDetailsPosition()
			? { width: this._dockedAuxiliaryBarWidth, height: this._editorPartContainer?.clientHeight ?? 0 }
			: { width: this._editorPartContainer?.clientWidth ?? 0, height: this.getDockedAuxiliaryBarHeight() };
	}

	protected override _setAuxiliaryBarViewSize(size: IViewSize): void {
		const floating = this._getFloatingDetails();
		if (floating) {
			floating.setSize(size);
			return;
		}
		if (this._isHorizontalDetailsPosition()) {
			this._dockedAuxiliaryBarWidth = Math.max(DockedAuxiliaryBarController.MIN_WIDTH, size.width);
			this._layoutDockedAuxBar();
		} else {
			this.setDockedAuxiliaryBarHeight(size.height);
		}
	}

	protected override _resizeAuxiliaryBarBy(deltaWidth: number, deltaHeight: number): void {
		const floating = this._getFloatingDetails();
		if (floating) {
			const size = floating.getSize();
			floating.setSize({ width: size.width + deltaWidth, height: size.height + deltaHeight });
			return;
		}
		if (this._isHorizontalDetailsPosition()) {
			this._dockedAuxiliaryBarWidth = Math.max(DockedAuxiliaryBarController.MIN_WIDTH, this._dockedAuxiliaryBarWidth + deltaWidth);
			this._layoutDockedAuxBar();
		} else {
			this.setDockedAuxiliaryBarHeight(this.getDockedAuxiliaryBarHeight() + deltaHeight);
		}
	}

	private _getFloatingDetails() {
		return this.isAuxiliaryBarFloating() && this.partVisibility.editor && this.partVisibility.auxiliaryBar
			? (this.editorGroupService.mainPart as DesktopMainEditorPart).floatingDetails
			: undefined;
	}

	protected override _restoreAuxiliaryBarWidth(width: number): void {
		this._dockedAuxiliaryBarWidth = Math.max(DockedAuxiliaryBarController.MIN_WIDTH, width);
	}

	protected override _restoreAuxiliaryBarHeight(height: number): void {
		this._dockedAuxiliaryBarHeight = Math.max(DockedAuxiliaryBarController.MIN_HEIGHT, height);
	}

	protected override _persistedEditorWidth(editorGridWidth: number | undefined): number | undefined {
		if (typeof editorGridWidth !== 'number') {
			return editorGridWidth;
		}
		// The docked detail panel lives inside the editor grid node only while the
		// detail (auxiliary bar) is visible. Subtract it only in that case so the
		// persisted value is the pure editor-content width — mirroring the grid
		// descriptor, which adds the detail width back only when the detail is
		// visible. Subtracting it unconditionally would shrink an Editor-only
		// session's side pane by the detail width on every reload (compounding).
		const dockedDetailWidth = this.partVisibility.auxiliaryBar ? this._reservedDetailWidth() : 0;
		return Math.max(0, editorGridWidth - dockedDetailWidth);
	}

	protected override _persistedGridViewSize(view: ISerializableView, dimension: 'width' | 'height', visible: boolean): number | undefined {
		// The docked auxiliary bar is not a grid view (it lives inside the editor
		// node), so its width comes from the docked layout state, not the grid.
		if (view === this.auxiliaryBarPartView) {
			return this._dockedAuxiliaryBarWidth;
		}
		return super._persistedGridViewSize(view, dimension, visible);
	}

	protected override _defaultSideBarSize(policySideBarSize: number): number {
		return Math.min(policySideBarSize, 280);
	}

	protected override get _defaultEditorPartWidth(): number {
		return clamp(Math.floor(this.mainContainerDimension.width / 3), EDITOR_PART_MINIMUM_WIDTH, EDITOR_PART_DEFAULT_WIDTH);
	}

	protected override get _isEditorPartAtDefaultWidth(): boolean {
		return this._editorDefaultSize !== undefined && !!this.workbenchGrid && this._editorDefaultSize.width === this.workbenchGrid.getViewSize(this.editorPartView).width;
	}

	protected override _applyEditorSplitSize(): void {
		const detailWidth = this.partVisibility.auxiliaryBar ? this._reservedDetailWidth() : 0;
		this.workbenchGrid.resizeView(this.editorPartView, {
			width: this._defaultEditorPartWidth + detailWidth,
			height: this.workbenchGrid.getViewSize(this.editorPartView).height,
		});
		this._editorDefaultSize = {
			width: this.workbenchGrid.getViewSize(this.editorPartView).width,
			editorVisible: this.partVisibility.editor,
		};
	}

	protected override _sizeRevealedSidePane(): void {
		// A Details-only pane keeps the detail width.
		if (!this.partVisibility.editor) {
			return;
		}
		const editorSize = this.workbenchGrid.getViewSize(this.editorPartView);
		const editorWidth = this._openingSidePaneWidth(this.workbenchGrid.getViewSize(this.sessionsPartView).width + editorSize.width, this.partVisibility.auxiliaryBar);
		if (editorWidth === undefined) {
			this._trackRevealedSidePaneWidth();
			return;
		}
		this._runWithEditorVisibilitySyncSuspended(() => {
			this.workbenchGrid.resizeView(this.editorPartView, { width: editorWidth, height: editorSize.height });
		});
		this._editorDefaultSize = undefined;
		this._trackRevealedSidePaneWidth();
		this._layoutDockedAuxBar();
	}

	/**
	 * The width that a side pane with editor content and `details` opens at beside the chat in `total`: the panel stop
	 * that the user chose, the share that they dragged, else 30% for the chat and at least 420px, within the minimum
	 * widths of both. Undefined where `total` cannot fit both.
	 */
	private _openingSidePaneWidth(total: number, details: boolean): number | undefined {
		const minimumWidth = this._panelStopWidth(true, details);
		const maximumWidth = total - this._minimumPartWidthForActivation(this.sessionsPartView);
		if (maximumWidth < minimumWidth) {
			return undefined;
		}
		if (this._prefersSidePanePanelStop()) {
			return minimumWidth;
		}
		const userChatShare = this._getUserSidePaneChatShare();
		const chatWidth = userChatShare !== undefined
			? Math.round(total * userChatShare)
			: Math.max(DesktopWorkbench._REVEALED_SIDE_PANE_MIN_CHAT_WIDTH, Math.round(total * DesktopWorkbench._REVEALED_SIDE_PANE_CHAT_SHARE));
		return clamp(total - chatWidth, minimumWidth, maximumWidth);
	}

	/** The chat's share of the width that it shares with the side pane, as the user last dragged or resized it. */
	private _getUserSidePaneChatShare(): number | undefined {
		const share = this._savedPartSizes.sidePaneChatShare;
		return typeof share === 'number' && share > 0 && share < 1 ? share : undefined;
	}

	/** Whether the user last chose the panel stop, which later openings with editor content keep. */
	private _prefersSidePanePanelStop(): boolean {
		return this._savedPartSizes.sidePanePanelStop === true;
	}

	override getSidePaneWidth(): SidePaneWidth | undefined {
		const stops = this._sidePaneStops();
		if (!stops) {
			return undefined;
		}
		const width = this.workbenchGrid.getViewSize(this.editorPartView).width;
		return Math.abs(width - stops.editor) < Math.abs(width - stops.panel) ? 'wide' : 'narrow';
	}

	override setSidePaneWidth(width: SidePaneWidth): void {
		const adaptive = this._sessionsListAutoHide === 'adaptive' && this._isSessionsListLinkedToSidePane();
		this._sidePaneNarrowedForSidebar = undefined;
		if (adaptive && width === 'wide' && this.partVisibility.sidebar && this._sidePaneNeedsSessionsListWidth('wide')) {
			this._hideSidebarForSidePane();
		}
		// Choosing a stop is remembered for later openings: the panel stop as such, and the editor stop as the automatic
		// width, which a width the user dragged no longer moves, where the window leaves that width apart from the panel stop.
		const remember = this._isRevealedSidePaneSized();
		const automatic = remember && width === 'wide' ? this._sidePaneStops(true) : undefined;
		const stops = automatic ?? this._sidePaneStops();
		if (!stops) {
			return;
		}
		this._resizeSidePaneTo(width === 'wide' ? stops.editor : stops.panel);
		if (remember) {
			this._savedPartSizes = width === 'narrow'
				? { ...this._savedPartSizes, sidePaneChatShare: undefined, sidePanePanelStop: true }
				: { ...this._savedPartSizes, sidePaneChatShare: automatic ? undefined : this._savedPartSizes.sidePaneChatShare, sidePanePanelStop: undefined };
		}
		if (adaptive && width === 'narrow' && this._sidebarHiddenForSidePane && this._sessionsListFitsBesidePanelStop()) {
			this._showSidebarHiddenForSidePane();
		}
	}

	private _resizeSidePaneTo(width: number): void {
		// Details showing without editor content fill the side pane, which keeps a width other than theirs.
		this._detailsOnlyWidth = this.partVisibility.editor || width === this._dockedAuxiliaryBarWidth ? undefined : width;
		const height = this.workbenchGrid.getViewSize(this.editorPartView).height;
		this._runWithEditorVisibilitySyncSuspended(() => {
			this.workbenchGrid.resizeView(this.editorPartView, { width, height });
		});
		this._editorDefaultSize = undefined;
		this._trackRevealedSidePaneWidth();
		this._layoutDockedAuxBar();
	}

	/**
	 * The two stops of the side pane, named by what they suit. At the panel stop, the side pane is as wide as its Details
	 * when it shows only Details, or as narrow as its editor content allows. At the editor stop, the chat keeps the share
	 * of their width that the user last dragged while it is less than half and leaves the stops apart, else, or where
	 * `automatic`, 30% of it and at least 420px.
	 */
	private _sidePaneStops(automatic = false): ISidePaneStops | undefined {
		if (!this.workbenchGrid || !this.isSidePaneVisible() || !this.partVisibility.sessions || this.partVisibility.customViewGrid || this.isEditorMaximized()) {
			return undefined;
		}
		const total = this.workbenchGrid.getViewSize(this.sessionsPartView).width + this.workbenchGrid.getViewSize(this.editorPartView).width;
		return this._sidePaneStopsFor(total, this.partVisibility.editor, this.partVisibility.auxiliaryBar, automatic ? undefined : this._getUserSidePaneChatShare());
	}

	override canOpenSidePaneAtEitherWidth(): boolean {
		const reopen = this._getSidePaneReopenState();
		if (!this.workbenchGrid || this.isSidePaneVisible() || !(reopen.editor || reopen.auxiliaryBar) || !this.partVisibility.sessions || this.partVisibility.customViewGrid) {
			return false;
		}
		// The side pane takes its width from the chat, and from the Sessions list when that hides for it.
		let total = this.workbenchGrid.getViewSize(this.sessionsPartView).width;
		if (this.partVisibility.sidebar && this._isSessionsListLinkedToSidePane()) {
			total += this.workbenchGrid.getViewSize(this.sideBarPartView).width;
		}
		return !!this._sidePaneStopsFor(total, reopen.editor, reopen.auxiliaryBar, this._getUserSidePaneChatShare());
	}

	private _sidePaneStopsFor(total: number, editor: boolean, details: boolean, userChatShare: number | undefined): ISidePaneStops | undefined {
		const panel = this._panelStopWidth(editor, details);
		const defaultChat = Math.max(DesktopWorkbench._REVEALED_SIDE_PANE_MIN_CHAT_WIDTH, Math.round(total * DesktopWorkbench._REVEALED_SIDE_PANE_CHAT_SHARE));
		// A share that leaves the chat more than half does not move the editor stop, nor does one that would leave it too
		// close to the panel stop.
		const chats = userChatShare !== undefined && userChatShare < 0.5 ? [Math.round(total * userChatShare), defaultChat] : [defaultChat];
		for (const chat of chats) {
			const editorStop = total - chat;
			if (editorStop - panel >= DesktopWorkbench._MINIMUM_SIDE_PANE_STOP_DISTANCE && chat >= this._minimumPartWidthForActivation(this.sessionsPartView)) {
				return { total, panel, editor: editorStop };
			}
		}
		return undefined;
	}

	/** The width of the side pane at its panel stop: as wide as its Details while it shows only Details, else as narrow as its editor content allows. */
	private _panelStopWidth(editor: boolean, details: boolean): number {
		// The active editor can need more than the editor part's minimum, such as the Settings editor; while the side pane
		// is closed, its minimum is not known.
		return editor
			? Math.max(EDITOR_PART_MINIMUM_WIDTH, this.editorPartView.minimumWidth) + (details ? this._reservedDetailWidth() : 0)
			: this._dockedAuxiliaryBarWidth;
	}

	/** The width that the adaptive link leaves the chat at least beside the Sessions list and the side pane. */
	private _readableChatWidth(): number {
		return Math.max(DesktopWorkbench._REVEALED_SIDE_PANE_MIN_CHAT_WIDTH, this._minimumPartWidthForActivation(this.sessionsPartView));
	}

	/**
	 * Whether a side pane with `editor` content and/or `details` that shares `shared` with the chat while the Sessions
	 * list shows needs the list's width. Where editor content opens, at {@link _openingSidePaneWidth}, or goes to the editor
	 * stop, the editor content must get {@link _ADAPTIVE_EDITOR_CONTENT_WIDTH} unless the user wants it narrower: at the panel
	 * stop that they chose, or at a width they dragged that leaves the chat more than half. At the panel stop, with only
	 * Details at `detailsWidth`, and wherever editor content opens, the chat must also keep {@link _readableChatWidth}.
	 */
	private _needsSessionsListWidth(shared: number, editor: boolean, details: boolean, stop: SidePaneWidth | undefined, detailsWidth: number): boolean {
		const userChatShare = this._getUserSidePaneChatShare();
		const editorContentWidth = (sidePane: number) => sidePane - (details ? this._reservedDetailWidth() : 0);
		if (stop === undefined && editor) {
			const sidePane = this._openingSidePaneWidth(shared, details);
			if (sidePane === undefined) {
				return true;
			}
			const narrow = this._prefersSidePanePanelStop() || (userChatShare !== undefined && userChatShare >= 0.5);
			return shared - sidePane < this._readableChatWidth() || (!narrow && editorContentWidth(sidePane) < DesktopWorkbench._ADAPTIVE_EDITOR_CONTENT_WIDTH);
		}
		if (stop === 'narrow' || (!editor && stop === undefined)) {
			const sidePane = editor || stop === 'narrow' ? this._panelStopWidth(editor, details) : detailsWidth;
			return shared - sidePane < this._readableChatWidth();
		}
		// Choosing the editor stop goes to its automatic width where the window leaves it apart from the panel stop.
		const stops = this._sidePaneStopsFor(shared, editor, details, undefined) ?? this._sidePaneStopsFor(shared, editor, details, userChatShare);
		if (!stops) {
			return true;
		}
		return editor && editorContentWidth(stops.editor) < DesktopWorkbench._ADAPTIVE_EDITOR_CONTENT_WIDTH;
	}

	protected override _sidePaneNeedsSessionsListWidth(stop?: SidePaneWidth): boolean {
		if (!this.workbenchGrid || !this.isSidePaneVisible()) {
			return false;
		}
		const sidePane = this.workbenchGrid.getViewSize(this.editorPartView).width;
		const shared = this.workbenchGrid.getViewSize(this.sessionsPartView).width + sidePane;
		return this._needsSessionsListWidth(shared, this.partVisibility.editor, this.partVisibility.auxiliaryBar, stop, sidePane);
	}

	protected override _closedSidePaneNeedsSessionsListWidth(stop?: SidePaneWidth): boolean {
		const reopen = this._getSidePaneReopenState();
		if (!this.workbenchGrid || this.isSidePaneVisible() || !(reopen.editor || reopen.auxiliaryBar)) {
			return false;
		}
		return this._needsSessionsListWidth(this.workbenchGrid.getViewSize(this.sessionsPartView).width, reopen.editor, reopen.auxiliaryBar, stop, this._dockedAuxiliaryBarWidth);
	}

	protected override _sidePaneRoomForSessionsList(): 'keep' | 'narrow' | 'close' {
		if (!this.workbenchGrid || !this.isSidePaneVisible()) {
			return 'keep';
		}
		const sessionsList = this._sessionsListWidthToShow();
		const chat = this.workbenchGrid.getViewSize(this.sessionsPartView).width;
		const sidePane = this.workbenchGrid.getViewSize(this.editorPartView).width;
		const readable = this._readableChatWidth();
		if (chat - sessionsList >= readable) {
			return 'keep';
		}
		const panel = this._panelStopWidth(this.partVisibility.editor, this.partVisibility.auxiliaryBar);
		return sidePane > panel && chat + sidePane - sessionsList - panel >= readable ? 'narrow' : 'close';
	}

	protected override _sessionsListFitsBesidePanelStop(): boolean {
		if (!this.workbenchGrid || !this.isSidePaneVisible()) {
			return false;
		}
		const shared = this.workbenchGrid.getViewSize(this.sessionsPartView).width + this.workbenchGrid.getViewSize(this.editorPartView).width;
		return shared - this._panelStopWidth(this.partVisibility.editor, this.partVisibility.auxiliaryBar) - this._sessionsListWidthToShow() >= this._readableChatWidth();
	}

	protected override _narrowSidePaneForSessionsList(from: number): { readonly from: number; readonly to: number } | undefined {
		if (!this.workbenchGrid || !this.isSidePaneVisible()) {
			return undefined;
		}
		const panel = this._panelStopWidth(this.partVisibility.editor, this.partVisibility.auxiliaryBar);
		if (from <= panel) {
			return undefined;
		}
		this._resizeSidePaneTo(panel);
		return { from, to: this.workbenchGrid.getViewSize(this.editorPartView).width };
	}

	protected override _widenSidePaneForSessionsList(width: number): void {
		if (this.workbenchGrid && this.isSidePaneVisible()) {
			this._resizeSidePaneTo(width);
		}
	}

	/**
	 * Whether the side pane shows editor content beside the chat as sized when it opens: without the Sessions list, or in
	 * the adaptive link also beside it.
	 */
	private _isRevealedSidePaneSized(): boolean {
		return this._sessionsListAutoHide !== 'never'
			&& !!this.workbenchGrid
			&& (!this.partVisibility.sidebar || this._sessionsListAutoHide === 'adaptive')
			&& this.partVisibility.editor
			&& this.partVisibility.sessions
			&& !this.partVisibility.customViewGrid
			&& !this.isEditorMaximized();
	}

	/** Starts following the editor node width from its current size, which no user resize set. */
	private _trackRevealedSidePaneWidth(): void {
		this._revealedSidePaneWidth = this._isRevealedSidePaneSized() ? this.workbenchGrid.getViewSize(this.editorPartView).width : undefined;
	}

	/**
	 * Remembers the chat's share of the width when the user drags the side pane's boundary or resizes it with a command while
	 * it is sized without the Sessions list, and forgets a panel stop that the user chose.
	 * Layout-driven resizes, such as window resizes, and resizes that collapse editor content into Details are not remembered.
	 */
	private _rememberUserSidePaneChatShare(nodeWidth: number): void {
		if (this._syncingEditorVisibility || this._layingOutGrid) {
			return;
		}
		if (!this._isRevealedSidePaneSized()) {
			this._revealedSidePaneWidth = undefined;
			return;
		}
		const previousWidth = this._revealedSidePaneWidth;
		this._revealedSidePaneWidth = nodeWidth;
		// Only the user's own resizes set a width: layouts, such as restoring a chat squeezed to its minimum once it is
		// activated, resize the side pane without the user choosing that width.
		if (!this._resizingByUser || previousWidth === undefined || previousWidth === nodeWidth) {
			return;
		}
		const chatWidth = this.workbenchGrid.getViewSize(this.sessionsPartView).width;
		if (nodeWidth < this._minimumPartWidthForActivation(this.editorPartView) || chatWidth < this._minimumPartWidthForActivation(this.sessionsPartView)) {
			return;
		}
		this._savedPartSizes = { ...this._savedPartSizes, sidePaneChatShare: chatWidth / (chatWidth + nodeWidth), sidePanePanelStop: undefined };
	}

	protected override _prepareSideBarResize(hidden: boolean): ISideBarResizeContext {
		// Showing or hiding the Sessions list changes the chat width without the user resizing the side pane.
		this._revealedSidePaneWidth = undefined;
		return super._prepareSideBarResize(hidden);
	}

	protected override _applySideBarResize(hidden: boolean, context: ISideBarResizeContext): void {
		super._applySideBarResize(hidden, context);
		this._trackRevealedSidePaneWidth();
	}

	protected override _editorNodeSize(effectiveEditorWidth: number, effectiveAuxBarWidth: number): number {
		// The editor part spans the editor + auxiliary bar width (the aux bar is
		// docked inside it, not a grid column) so the editor tab bar spans the full width.
		const detailOnly = !this.partVisibility.editor && this.partVisibility.auxiliaryBar;
		const savedWidth = this._getSavedEditorWidth();
		const nodeWidth = detailOnly
			? this._isHorizontalDetailsPosition() ? this._dockedAuxiliaryBarWidth : savedWidth ?? this._defaultEditorPartWidth
			: effectiveEditorWidth + (this._reservedDetailWidth() > 0 ? effectiveAuxBarWidth : 0);
		this._editorDefaultSize = (this.partVisibility.editor || (detailOnly && !this._isHorizontalDetailsPosition()))
			&& savedWidth === undefined
			? { width: nodeWidth, editorVisible: this.partVisibility.editor }
			: undefined;
		return nodeWidth;
	}

	protected override _editorNodeVisible(editorVisible: boolean, auxBarVisible: boolean): boolean {
		return editorVisible || auxBarVisible;
	}

	protected override _minimumPartWidthForActivation(view: ISerializableView): number {
		if (view === this.editorPartView && this.partVisibility.auxiliaryBar) {
			return view.minimumWidth + this._reservedDetailWidth();
		}
		return super._minimumPartWidthForActivation(view);
	}

	// The panel stop is the side pane's minimum width.
	protected override _isSidePaneMinimumWidthAStop(): boolean {
		return isSidePaneStopSwapEnabled(this.configurationService);
	}

	protected override _topRightSectionChildren(sessionsNode: ISerializedNode, editorNode: ISerializedNode, _auxiliaryBarNode: ISerializedNode, customViewGridNode: ISerializedNode): ISerializedNode[] {
		// The auxiliary bar is inside the editor part and omitted from the grid.
		return [sessionsNode, editorNode, customViewGridNode];
	}

	protected override _layoutSidePane(): void {
		this._layoutDockedAuxBar();
	}

	protected override _prepareAuxiliaryBarFocus(): void {
		(this.editorGroupService.mainPart as DesktopMainEditorPart).revealFloatingDetails();
	}

	override hasFocus(part: Parts): boolean {
		if (part === Parts.AUXILIARYBAR_PART) {
			return super.hasFocus(part) || this._getFloatingDetails()?.hasFocus() === true;
		}
		if (part === Parts.EDITOR_PART && this.hasFocus(Parts.AUXILIARYBAR_PART)) {
			return false;
		}
		return super.hasFocus(part);
	}

	protected override _layoutGrid(): void {
		const sessionsSize = this.workbenchGrid.getViewSize(this.sessionsPartView);
		const editorSize = this.workbenchGrid.getViewSize(this.editorPartView);
		const defaultState = this._isEditorPartAtDefaultWidth ? this._editorDefaultSize : undefined;
		const preserveRatio = this.partVisibility.editor
			&& this.workbenchGrid.isViewVisible(this.sessionsPartView)
			&& this.workbenchGrid.isViewVisible(this.editorPartView)
			&& sessionsSize.width > 0
			&& editorSize.width > 0;

		const wasLayingOutGrid = this._layingOutGrid;
		this._layingOutGrid = true;
		try {
			super._layoutGrid();

			if (preserveRatio) {
				this._preserveSessionsEditorRatio(sessionsSize.width, editorSize.width);
			}
		} finally {
			this._layingOutGrid = wasLayingOutGrid;
		}
		this._trackRevealedSidePaneWidth();

		if (defaultState && this.workbenchGrid.isViewVisible(this.editorPartView) && this.partVisibility.editor === defaultState.editorVisible) {
			this._editorDefaultSize = {
				width: this.workbenchGrid.getViewSize(this.editorPartView).width,
				editorVisible: defaultState.editorVisible,
			};
		}
	}

	private _preserveSessionsEditorRatio(previousSessionsWidth: number, previousEditorWidth: number): void {
		const sessionsSize = this.workbenchGrid.getViewSize(this.sessionsPartView);
		const editorSize = this.workbenchGrid.getViewSize(this.editorPartView);
		const previousTotalWidth = previousSessionsWidth + previousEditorWidth;
		const totalWidth = sessionsSize.width + editorSize.width;
		if (totalWidth === previousTotalWidth) {
			return;
		}

		const minimumEditorWidth = this._minimumPartWidthForActivation(this.editorPartView);
		const maximumEditorWidth = totalWidth - this._minimumPartWidthForActivation(this.sessionsPartView);
		if (maximumEditorWidth < minimumEditorWidth) {
			return;
		}

		const proportionalEditorWidth = Math.round(totalWidth * previousEditorWidth / previousTotalWidth);
		const targetEditorWidth = Math.min(maximumEditorWidth, Math.max(minimumEditorWidth, proportionalEditorWidth));
		if (targetEditorWidth === editorSize.width) {
			return;
		}

		this._runWithEditorResizeSyncSuspended(() => {
			this.workbenchGrid.resizeView(this.editorPartView, {
				width: targetEditorWidth,
				height: editorSize.height
			});
		});
	}

	protected override _applyEditorAreaVisibility(): void {
		// The auxiliary bar is docked inside the editor node rather than being a
		// grid view of its own, so the node covers both.
		this.workbenchGrid.setViewVisible(this.editorPartView, this._editorNodeShouldBeVisible());
		this._layoutDockedAuxBar();
	}

	protected override _onGridDidChange(): void {
		if (this._syncingEditorVisibility) {
			return;
		}
		const nodeWidth = this.workbenchGrid.getViewSize(this.editorPartView).width;
		this._syncEditorVisibility(nodeWidth);
	}

	protected override _onEditorNodeResized(nodeWidth: number): void {
		if (!this._syncingEditorVisibility && this._editorDefaultSize?.width !== nodeWidth) {
			this._editorDefaultSize = undefined;
		}
		this._syncEditorVisibility(nodeWidth);
		this._rememberUserSidePaneChatShare(nodeWidth);
		// A width that the user sets for a side pane that the Sessions list narrowed stays.
		if (this._sidePaneNarrowedForSidebar && this._resizingByUser && !this._syncingEditorVisibility && !this._layingOutGrid && nodeWidth !== this._sidePaneNarrowedForSidebar.to) {
			this._sidePaneNarrowedForSidebar = undefined;
		}
	}

	private _syncEditorVisibility(nodeWidth: number): void {
		if (this._syncingEditorVisibility || this._reservedDetailWidth() === 0) {
			return;
		}
		// A session-switch / reload layout restore holds `suppressEditorPartAutoVisibility`
		// while it applies the working set, which can widen the docked node before the
		// controller has set the target editor-part visibility. The width-based sync must
		// not race that: revealing (or hiding) the editor here from the restored geometry
		// flickers the editor open for a Detail-only session (and can persist it on reload).
		// Only the user dragging the sash (unsuppressed) should drive width-based visibility.
		if (this._isEditorPartAutoVisibilitySuppressed) {
			return;
		}

		this._runWithEditorVisibilitySyncSuspended(() => {
			const effectiveAuxiliaryBarWidth = DockedAuxiliaryBarController.getEffectiveWidth(this._dockedAuxiliaryBarWidth, nodeWidth);
			const editorContentVisible = nodeWidth > effectiveAuxiliaryBarWidth + DesktopWorkbench._EDITOR_CONTENT_VISIBLE_THRESHOLD;

			// Hide: editor content is visible and the node is squeezed down to the detail
			// width. Only hide when the detail is visible, so we don't hide when both parts
			// are closed.
			if (this.partVisibility.editor && !editorContentVisible && this.partVisibility.auxiliaryBar) {
				this.partVisibility.editor = false;
				this._setMainEditorAreaHidden(true);
				this._editorRevealedExplicitly = false;
				this._layoutDockedAuxBar();
				this._fireDidChangePartVisibility(Parts.EDITOR_PART, false);
				this._savePartVisibility();
				return;
			}
		});
	}

	private _runWithEditorVisibilitySyncSuspended(fn: () => void): void {
		const wasSyncingEditorVisibility = this._syncingEditorVisibility;
		this._syncingEditorVisibility = true;
		try {
			fn();
		} finally {
			this._syncingEditorVisibility = wasSyncingEditorVisibility;
		}
	}

	protected override _runWithEditorResizeSyncSuspended(fn: () => void): void {
		this._runWithEditorVisibilitySyncSuspended(fn);
	}

	private _applyStackedEditorNodeVisibility(): void {
		const visible = this._editorNodeShouldBeVisible();
		const revealing = visible && !this.workbenchGrid.isViewVisible(this.editorPartView);
		const refreshDefault = this.partVisibility.editor && this._editorDefaultSize?.editorVisible === false && this._isEditorPartAtDefaultWidth;
		const savedWidth = this._getSavedEditorWidth();
		this.workbenchGrid.setViewVisible(this.editorPartView, visible);
		if (!visible) {
			this._editorDefaultSize = undefined;
		} else if (refreshDefault || (revealing && savedWidth === undefined)) {
			this._applyEditorSplitSize();
			this._hasAppliedInitialEditorSplit = true;
		} else if (revealing && savedWidth !== undefined) {
			this.workbenchGrid.resizeView(this.editorPartView, {
				width: savedWidth,
				height: this.workbenchGrid.getViewSize(this.editorPartView).height,
			});
		} else if (!this.partVisibility.editor && this._isEditorPartAtDefaultWidth) {
			this._editorDefaultSize = { width: this._editorDefaultSize!.width, editorVisible: false };
		}
	}

	private _rememberEditorWidth(): void {
		if (this._isEditorPartAtDefaultWidth) {
			return;
		}
		const contentWidth = this._persistedEditorWidth(this.workbenchGrid.getViewSize(this.editorPartView).width);
		if (contentWidth !== undefined && contentWidth >= EDITOR_PART_MINIMUM_WIDTH) {
			this._savedPartSizes = { ...this._savedPartSizes, editor: contentWidth };
		}
	}

	protected override _applyEditorVisibility(hidden: boolean): void {
		// Revealing or hiding editor content is not a user resize of the side pane.
		this._revealedSidePaneWidth = undefined;
		const wasAtDefaultWidth = hidden && this._isEditorPartAtDefaultWidth;
		if (hidden) {
			this._rememberEditorWidth();
		}
		if (!this._isHorizontalDetailsPosition()) {
			this._applyStackedEditorNodeVisibility();
			this._layoutDockedAuxBar();
			this._fireDidChangePartVisibility(Parts.EDITOR_PART, !hidden);
			this._notifyContainerDidLayout();
			return;
		}
		const dockedEditorSizeBeforeHide = this._memento.dockedEditorSizeBeforeHide;
		const savedEditorWidth = this._getSavedEditorWidth();
		const shouldRestoreDockedEditorSize = !hidden && !!dockedEditorSizeBeforeHide;
		const shouldRestoreSavedWidth = !hidden && !shouldRestoreDockedEditorSize && savedEditorWidth !== undefined;
		const shouldApplyDefaultWidth = !hidden && !shouldRestoreDockedEditorSize && !shouldRestoreSavedWidth;

		this.workbenchGrid.setViewVisible(
			this.editorPartView,
			this._editorNodeShouldBeVisible()
		);

		if (hidden) {
			// Preserve the combined width before shrinking the shared node to Details-only.
			if (this.partVisibility.auxiliaryBar) {
				const sizeBeforeHide = this.workbenchGrid.getViewSize(this.editorPartView);
				this._memento.dockedEditorSizeBeforeHide = wasAtDefaultWidth ? undefined : sizeBeforeHide;
				this.workbenchGrid.resizeView(this.editorPartView, {
					width: this._dockedAuxiliaryBarWidth,
					height: sizeBeforeHide.height
				});
			} else {
				this._memento.dockedEditorSizeBeforeHide = undefined;
			}
			this._editorDefaultSize = undefined;
		} else if (shouldRestoreDockedEditorSize && dockedEditorSizeBeforeHide) {
			this.workbenchGrid.resizeView(this.editorPartView, dockedEditorSizeBeforeHide);
			this._memento.dockedEditorSizeBeforeHide = undefined;
		} else if (shouldRestoreSavedWidth) {
			this._memento.dockedEditorSizeBeforeHide = undefined;
			const height = this.workbenchGrid.getViewSize(this.editorPartView).height;
			const detailWidth = this.partVisibility.auxiliaryBar ? this._reservedDetailWidth() : 0;
			this.workbenchGrid.resizeView(this.editorPartView, { width: savedEditorWidth + detailWidth, height });
		} else if (!hidden) {
			this._memento.dockedEditorSizeBeforeHide = undefined;
		}

		if (shouldApplyDefaultWidth) {
			this._applyEditorSplitSize();
			this._hasAppliedInitialEditorSplit = true;
		}
		this._detailsOnlyWidth = undefined;
		this._layoutDockedAuxBar();
		this._fireDidChangePartVisibility(Parts.EDITOR_PART, !hidden);
		this._notifyContainerDidLayout();
	}

	protected override _onWillHideAuxiliaryBar(hidden: boolean): void {
		// In `chat`, a maximized pane keeps its side pane window-global, so the phone layout hiding Details as it starts does not reveal its Editor.
		if (hidden && !this.partVisibility.editor && !this._isEditorPartAutoVisibilitySuppressed
			&& !(this.layoutPolicy.viewportClass.get() === 'phone' && this._previousViewportClass !== 'phone' && this.sessionsPartService.isPaneMaximized.get() && this.chatLayoutPresentation.configured === 'chat')) {
			this.setEditorHidden(false, /* explicit */ true);
		}
	}

	/**
	 * No-op unless detail-only (editor content hidden): there the shared node is a
	 * snap view, so sash-drag collapse/reveal maps onto hiding/showing the auxiliary bar.
	 */
	protected override _onEditorPartGridVisibilityChange(visible: boolean): void {
		if (this.partVisibility.editor) {
			return;
		}
		if (!visible) {
			const suppression = this.suppressEditorPartAutoVisibility();
			try {
				this.setAuxiliaryBarHiddenForResize(true);
			} finally {
				suppression.dispose();
			}
			return;
		}
		this.setAuxiliaryBarHiddenForResize(false);
	}

	protected override _applyAuxiliaryBarVisibility(hidden: boolean, source?: 'resize'): void {
		// The auxiliary bar is docked inside the editor part (not a grid view), so
		// drive its visibility through the docked layout and fire the visibility
		// event the grid path would otherwise raise (the layout controller listens
		// for it to capture per-session state).
		if (this.workbenchGrid) {
			if (hidden) {
				this._detailsOnlyWidth = undefined;
			}
			if (hidden && !this._isHorizontalDetailsPosition() && !this.partVisibility.editor && this.workbenchGrid.isViewVisible(this.editorPartView)) {
				this._rememberEditorWidth();
			}
			if (this._isHorizontalDetailsPosition()) {
				this.workbenchGrid.setViewVisible(this.editorPartView, this._editorNodeShouldBeVisible());
			} else {
				this._applyStackedEditorNodeVisibility();
			}
			if (!hidden && !this.partVisibility.editor && this._isHorizontalDetailsPosition()) {
				this._runWithEditorVisibilitySyncSuspended(() => {
					this.workbenchGrid.resizeView(this.editorPartView, {
						width: this._detailsOnlyWidth ?? this._dockedAuxiliaryBarWidth,
						height: this.workbenchGrid.getViewSize(this.editorPartView).height
					});
				});
			}
		}
		this._layoutDockedAuxBar();
		this._fireDidChangePartVisibility(Parts.AUXILIARYBAR_PART, !hidden, source);
		this._notifyContainerDidLayout();
	}

	protected override _shouldOpenAuxiliaryPaneComposite(containerId: string): boolean {
		// Never force-open a container that has no active views: doing so would leave
		// the detail panel rendered but blank while the toggle/context key reads "on".
		return this._isAuxViewContainerActive(containerId);
	}

	protected override _handleAllEditorsClosed(): void {
		// Lifecycle strategies own empty-group behavior in the desktop layout.
	}

}
