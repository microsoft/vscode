/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/editortabscontrol.css';
import { localize } from '../../../../nls.js';
import { DataTransfers } from '../../../../base/browser/dnd.js';
import { $, Dimension, getWindow, isKeyboardEvent, isMouseEvent, setVisibility } from '../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { ActionsOrientation, IActionViewItem, prepareActions } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { IAction, ActionRunner } from '../../../../base/common/actions.js';
import { ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { createActionViewItem, getFlatContextMenuActions, MenuEntryActionViewItem, SubmenuEntryActionViewItem, TextOnlyMenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId, MenuItemAction, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService, IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IThemeService, Themable } from '../../../../platform/theme/common/themeService.js';
import { DraggedEditorGroupIdentifier, DraggedEditorIdentifier, fillEditorsDragData, getNewWindowBoundsAtDragEnd, isWindowDraggedOver } from '../../dnd.js';
import { EditorPane } from './editorPane.js';
import { CONNECTED_EDITOR_TABS_SELECTOR, IEditorGroupMenuIds, IEditorGroupsView, IEditorGroupView, IEditorPartsView, IInternalEditorOpenOptions } from './editor.js';
import { IEditorCommandsContext, EditorResourceAccessor, IEditorPartOptions, SideBySideEditor, EditorsOrder, EditorInputCapabilities, IToolbarActions, GroupIdentifier, Verbosity } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { resolveModalEditorOptions } from '../../../../platform/editor/common/editor.js';
import { EditorTitleContextEditorIdContext, ResourceContextKey, ActiveEditorPinnedContext, ActiveEditorStickyContext, ActiveEditorDirtyContext, ActiveEditorGroupLockedContext, ActiveEditorCanSplitInGroupContext, SideBySideEditorActiveContext, ActiveEditorFirstInGroupContext, ActiveEditorAvailableEditorIdsContext, applyAvailableEditorIds, ActiveEditorLastInGroupContext, ActiveEditorCannotCloseContext } from '../../../common/contextkeys.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { assertReturnsDefined } from '../../../../base/common/types.js';
import { isFirefox } from '../../../../base/browser/browser.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { SideBySideEditorInput } from '../../../common/editor/sideBySideEditorInput.js';
import { WorkbenchToolBar, HiddenItemStrategy } from '../../../../platform/actions/browser/toolbar.js';
import { LocalSelectionTransfer } from '../../../../platform/dnd/browser/dnd.js';
import { DraggedTreeItemsIdentifier } from '../../../../editor/common/services/treeViewsDnd.js';
import { IEditorResolverService } from '../../../services/editor/common/editorResolverService.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { IEditorTitleControlDimensions } from './editorTitleControl.js';
import { IReadonlyEditorGroupModel } from '../../../common/editor/editorGroupModel.js';
import { EDITOR_CORE_NAVIGATION_COMMANDS } from './editorCommands.js';
import { IEditorGroup, MergeGroupMode } from '../../../services/editor/common/editorGroupsService.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { IManagedHoverTooltipMarkdownString } from '../../../../base/browser/ui/hover/hover.js';
import { applyDragImage } from '../../../../base/browser/ui/dnd/dnd.js';
import { EditorAddTabControl } from './editorAddTabControl.js';
import { getEditorTabContextMenuAdapter } from './editorTabContextMenu.js';
import { EditorTransferTarget, getGroupTransferVeto, IEditorTransferVeto, transferToNewWindow } from './editorTransferVeto.js';

export class EditorCommandsContextActionRunner extends ActionRunner {

	constructor(
		private context: IEditorCommandsContext
	) {
		super();
	}

	override run(action: IAction, context?: { preserveFocus?: boolean }): Promise<void> {

		// Even though we have a fixed context for editor commands,
		// allow to preserve the context that is given to us in case
		// it applies.

		let mergedContext = this.context;
		if (context?.preserveFocus) {
			mergedContext = {
				...this.context,
				preserveFocus: true
			};
		}

		return super.run(action, mergedContext);
	}
}

/**
 * Whether the view item is a menu entry that shows only its icon, such as most editor actions,
 * rather than a label or a control of its own.
 */
function isIconMenuEntry(viewItem: IActionViewItem, action: IAction): boolean {
	if (viewItem instanceof TextOnlyMenuEntryActionViewItem) {
		return false;
	}
	if (viewItem instanceof MenuEntryActionViewItem && action instanceof MenuItemAction) {
		return !!(action.class || action.item.icon);
	}
	if (viewItem instanceof SubmenuEntryActionViewItem && action instanceof SubmenuItemAction) {
		return !!(action.class || action.item.icon);
	}
	return false;
}

export interface IEditorTabsControl extends IDisposable {
	updateOptions(oldOptions: IEditorPartOptions, newOptions: IEditorPartOptions): void;
	openEditor(editor: EditorInput, options?: IInternalEditorOpenOptions): boolean;
	openEditors(editors: EditorInput[]): boolean;
	beforeCloseEditor(editor: EditorInput): void;
	closeEditor(editor: EditorInput): void;
	closeEditors(editors: EditorInput[]): void;
	moveEditor(editor: EditorInput, fromIndex: number, targetIndex: number, stickyStateChange: boolean): void;
	pinEditor(editor: EditorInput): void;
	stickEditor(editor: EditorInput): void;
	unstickEditor(editor: EditorInput): void;
	setActive(isActive: boolean): void;
	updateEditorSelections(): void;
	updateEditorActions(): void;
	updateEditorLabel(editor: EditorInput): void;
	updateEditorCapabilities(editor: EditorInput): void;
	updateEditorDirty(editor: EditorInput): void;
	layout(dimensions: IEditorTitleControlDimensions): Dimension;
	getHeight(): number;
}

export abstract class EditorTabsControl extends Themable implements IEditorTabsControl {

	protected readonly editorTransfer = LocalSelectionTransfer.getInstance<DraggedEditorIdentifier>();
	protected readonly groupTransfer = LocalSelectionTransfer.getInstance<DraggedEditorGroupIdentifier>();
	protected readonly treeItemsTransfer = LocalSelectionTransfer.getInstance<DraggedTreeItemsIdentifier>();

	private static readonly EDITOR_TAB_HEIGHT = {
		normal: 35 as const,
		compact: 22 as const,
		// Modern UI multi-tab mode adds 4px top + 4px bottom padding to
		// the tabs-and-actions-container (tabs.css), so the total title-bar height is the
		// --editor-group-tab-height CSS value (24px / 20px) plus that 8px padding.
		modernUI: 32 as const,        // 24px tab  + 4px top + 4px bottom padding
		modernUICompact: 28 as const, // 20px tab  + 4px top + 4px bottom padding (20px = minimum to fit 16px icon + 2px padding)
		connected: 28 as const,
		connectedCompact: 24 as const,
	};

	/**
	 * The height of a row of modern UI editor tabs, `compact` or not: what lines up with the tabs of an editor part, such as
	 * a title row beside them.
	 */
	static getModernUITabRowHeight(compact: boolean): number {
		return compact ? EditorTabsControl.EDITOR_TAB_HEIGHT.modernUICompact : EditorTabsControl.EDITOR_TAB_HEIGHT.modernUI;
	}

	/**
	 * Editor actions show as many as fit into this share of the title width and move the
	 * rest into the "..." menu, so that tabs keep room in the title.
	 */
	private static readonly EDITOR_ACTIONS_MAX_TITLE_SHARE = 0.5;

	/**
	 * Editor actions always have room for this many items, including the "..." menu,
	 * which was the fixed limit before the limit depended on the title width.
	 */
	private static readonly EDITOR_ACTIONS_MIN_ITEMS = 9;

	/** The width of an editor action without its 4px right margin. */
	private static readonly EDITOR_ACTION_WIDTH = 22;

	protected editorActionsToolbarContainer: HTMLElement | undefined;
	private editorActionsToolbar: WorkbenchToolBar | undefined;
	private editorActionsTitleWidth = 0;
	private readonly editorActionViewItems = new WeakMap<IAction, IActionViewItem>();
	private readonly editorActionWidths = new WeakMap<IActionViewItem, { readonly text: string; readonly width: number }>();
	private readonly editorActionsToolbarDisposables = this._register(new DisposableStore());
	private readonly editorActionsDisposables = this._register(new DisposableStore());
	/** Whether the editor-actions toolbar currently has any actions (drives the layout-actions separator). */
	private editorActionsToolbarHasActions = false;

	protected editorLayoutActionsSeparator: HTMLElement | undefined;
	protected editorLayoutActionsToolbarContainer: HTMLElement | undefined;
	private editorLayoutActionsToolbar: WorkbenchToolBar | undefined;
	private readonly editorLayoutActionsToolbarDisposables = this._register(new DisposableStore());
	private readonly editorLayoutActionsDisposables = this._register(new DisposableStore());

	private readonly contextMenuContextKeyService: IContextKeyService;
	private resourceContext: ResourceContextKey;
	private readonly editorTitleContextEditorId: IContextKey<string>;

	private editorPinnedContext: IContextKey<boolean>;
	private editorIsFirstContext: IContextKey<boolean>;
	private editorIsLastContext: IContextKey<boolean>;
	private editorStickyContext: IContextKey<boolean>;
	private editorDirtyContext: IContextKey<boolean>;
	private editorAvailableEditorIds: IContextKey<string>;
	private editorCannotCloseContext: IContextKey<boolean>;

	private editorCanSplitInGroupContext: IContextKey<boolean>;
	private sideBySideEditorContext: IContextKey<boolean>;

	private groupLockedContext: IContextKey<boolean>;

	private renderDropdownAsChildElement: boolean;

	constructor(
		protected readonly parent: HTMLElement,
		protected readonly editorPartsView: IEditorPartsView,
		protected readonly groupsView: IEditorGroupsView,
		protected readonly groupView: IEditorGroupView,
		protected readonly tabsModel: IReadonlyEditorGroupModel,
		protected readonly menuIds: IEditorGroupMenuIds | undefined,
		protected readonly breadcrumbsInHeader: boolean,
		protected readonly useModernUITabs: boolean,
		@IContextMenuService protected readonly contextMenuService: IContextMenuService,
		@IInstantiationService protected instantiationService: IInstantiationService,
		@IContextKeyService protected readonly contextKeyService: IContextKeyService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@INotificationService private readonly notificationService: INotificationService,
		@IQuickInputService protected quickInputService: IQuickInputService,
		@IThemeService themeService: IThemeService,
		@IEditorResolverService private readonly editorResolverService: IEditorResolverService,
		@IHostService protected readonly hostService: IHostService,
		@IMenuService protected readonly menuService: IMenuService,
		@IModelService private readonly modelService: IModelService,
	) {
		super(themeService);

		this.renderDropdownAsChildElement = false;

		const container = this.create(parent);

		// Context Keys
		this.contextMenuContextKeyService = this._register(this.contextKeyService.createScoped(container));
		const scopedInstantiationService = this._register(this.instantiationService.createChild(new ServiceCollection(
			[IContextKeyService, this.contextMenuContextKeyService],
		)));

		this.resourceContext = this._register(scopedInstantiationService.createInstance(ResourceContextKey));

		this.editorTitleContextEditorId = EditorTitleContextEditorIdContext.bindTo(this.contextMenuContextKeyService);
		this.editorPinnedContext = ActiveEditorPinnedContext.bindTo(this.contextMenuContextKeyService);
		this.editorIsFirstContext = ActiveEditorFirstInGroupContext.bindTo(this.contextMenuContextKeyService);
		this.editorIsLastContext = ActiveEditorLastInGroupContext.bindTo(this.contextMenuContextKeyService);
		this.editorStickyContext = ActiveEditorStickyContext.bindTo(this.contextMenuContextKeyService);
		this.editorDirtyContext = ActiveEditorDirtyContext.bindTo(this.contextMenuContextKeyService);
		this.editorAvailableEditorIds = ActiveEditorAvailableEditorIdsContext.bindTo(this.contextMenuContextKeyService);
		this.editorCannotCloseContext = ActiveEditorCannotCloseContext.bindTo(this.contextMenuContextKeyService);

		this.editorCanSplitInGroupContext = ActiveEditorCanSplitInGroupContext.bindTo(this.contextMenuContextKeyService);
		this.sideBySideEditorContext = SideBySideEditorActiveContext.bindTo(this.contextMenuContextKeyService);

		this.groupLockedContext = ActiveEditorGroupLockedContext.bindTo(this.contextMenuContextKeyService);
	}

	protected create(parent: HTMLElement): HTMLElement {
		this.updateTabHeight();
		this.updateTabActionSpaceReservation();
		return parent;
	}

	private get editorActionsEnabled(): boolean {
		return this.groupsView.partOptions.editorActionsLocation === 'default' && this.groupsView.partOptions.showTabs !== 'none';
	}

	protected createEditorActionsToolBar(parent: HTMLElement, classes: string[]): void {
		this.editorActionsToolbarContainer = $('div');
		this.editorActionsToolbarContainer.classList.add(...classes);
		parent.appendChild(this.editorActionsToolbarContainer);

		this.handleEditorActionToolBarVisibility(this.editorActionsToolbarContainer);

		this.editorLayoutActionsSeparator = $('div.editor-actions-separator');
		parent.appendChild(this.editorLayoutActionsSeparator);

		this.editorLayoutActionsToolbarContainer = $('div.editor-layout-actions');
		parent.appendChild(this.editorLayoutActionsToolbarContainer);

		this.handleEditorLayoutActionsToolBarVisibility(this.editorLayoutActionsToolbarContainer);
		this.updateEditorActionsPendingState();
	}

	protected createAddTabControl(parent: HTMLElement, menuId: MenuId, before?: HTMLElement, onDidChangeVisibility?: () => void): EditorAddTabControl {
		const context: IEditorCommandsContext = { groupId: this.groupView.id };
		const recentFirst = this.menuIds?.tabsBarAddTabRecentFirst === true;
		const control = this._register(this.instantiationService.createInstance(EditorAddTabControl, parent, menuId, this.contextKeyService, {
			before,
			keybindingProvider: action => this.getKeybinding(action),
			context,
			recentFirst,
			defaultEntry: recentFirst
		}));
		if (onDidChangeVisibility) {
			this._register(control.onDidChangeVisibility(onDidChangeVisibility));
		}

		return control;
	}

	private updateEditorLayoutActionsSeparator(): void {
		const hasLayoutActions = (this.editorLayoutActionsToolbar?.getItemsLength() ?? 0) > 0;
		if (this.editorLayoutActionsSeparator) {
			setVisibility(hasLayoutActions
				&& this.editorActionsToolbarHasActions, this.editorLayoutActionsSeparator);
		}
	}

	private handleEditorActionToolBarVisibility(container: HTMLElement): void {
		const editorActionsEnabled = this.editorActionsEnabled;
		const editorActionsVisible = !!this.editorActionsToolbar;

		// Create toolbar if it is enabled (and not yet created)
		if (editorActionsEnabled && !editorActionsVisible) {
			this.doCreateEditorActionsToolBar(container);
		}
		// Remove toolbar if it is not enabled (and is visible)
		else if (!editorActionsEnabled && editorActionsVisible) {
			this.editorActionsToolbar?.getElement().remove();
			this.editorActionsToolbar = undefined;
			this.editorActionsToolbarDisposables.clear();
			this.editorActionsDisposables.clear();
		}

		container.classList.toggle('hidden', !editorActionsEnabled);
	}

	private handleEditorLayoutActionsToolBarVisibility(container: HTMLElement): void {
		const editorActionsEnabled = this.editorActionsEnabled;
		const editorActionsVisible = !!this.editorLayoutActionsToolbar;

		// Create toolbar if it is enabled (and not yet created)
		if (editorActionsEnabled && !editorActionsVisible) {
			this.doCreateEditorLayoutActionsToolBar(container);
		}
		// Remove toolbar if it is not enabled (and is visible)
		else if (!editorActionsEnabled && editorActionsVisible) {
			this.editorLayoutActionsToolbar?.getElement().remove();
			this.editorLayoutActionsToolbar = undefined;
			this.editorLayoutActionsToolbarDisposables.clear();
			this.editorLayoutActionsDisposables.clear();
		}

		container.classList.toggle('hidden', !editorActionsEnabled);

		// Keep the sibling separator in sync with the toolbar. The separator lives outside
		// the hidden containers so it must be explicitly hidden whenever the layout toolbar
		// is disabled/removed; otherwise it would remain visible as an orphan line.
		if (this.editorLayoutActionsSeparator && !editorActionsEnabled) {
			setVisibility(false, this.editorLayoutActionsSeparator);
		}
	}

	private doCreateEditorActionsToolBar(container: HTMLElement): void {
		const context: IEditorCommandsContext = { groupId: this.groupView.id };
		const editorActionsMenuId = this.menuIds?.editorActions ?? MenuId.EditorTitle;

		// Toolbar Widget
		this.editorActionsToolbar = this.editorActionsToolbarDisposables.add(this.instantiationService.createInstance(WorkbenchToolBar, container, {
			actionViewItemProvider: (action, options) => {
				const viewItem = this.actionViewItemProvider(action, options);
				if (viewItem) {
					// The toolbar sizes a view item by the action it renders, which pickers can replace
					this.editorActionViewItems.set(action, viewItem);
					this.editorActionViewItems.set(viewItem.action, viewItem);
				}
				return viewItem;
			},
			orientation: ActionsOrientation.HORIZONTAL,
			ariaLabel: localize('ariaLabelEditorActions', "Editor actions"),
			getKeyBinding: action => this.getKeybinding(action),
			actionRunner: this.editorActionsToolbarDisposables.add(new EditorCommandsContextActionRunner(context)),
			anchorAlignmentProvider: () => AnchorAlignment.RIGHT,
			renderDropdownAsChildElement: this.renderDropdownAsChildElement,
			telemetrySource: 'editorPart',
			resetMenu: editorActionsMenuId,
			responsiveBehavior: {
				enabled: true,
				kind: 'all',
				actionMinWidth: EditorTabsControl.EDITOR_ACTION_WIDTH,
				getActionMinWidth: action => this.getEditorActionWidth(action),
				overflowsLast: action => EDITOR_CORE_NAVIGATION_COMMANDS.includes(action.id),
				getAvailableWidth: () => this.getEditorActionsMaxWidth(),
				reserveMinWidth: false
			},
			highlightToggledItems: true
		}));

		// Context
		this.editorActionsToolbar.context = context;

		// Action Run Handling
		this.editorActionsToolbarDisposables.add(this.editorActionsToolbar.actionRunner.onDidRun(e => {

			// Notify for Error
			if (e.error && !isCancellationError(e.error)) {
				this.notificationService.error(e.error);
			}
		}));
	}

	private getEditorActionsMaxWidth(): number {
		const minWidth = EditorTabsControl.EDITOR_ACTIONS_MIN_ITEMS * (EditorTabsControl.EDITOR_ACTION_WIDTH + 4 /* margin */);

		return Math.max(minWidth, this.editorActionsTitleWidth * EditorTabsControl.EDITOR_ACTIONS_MAX_TITLE_SHARE);
	}

	/**
	 * The width of an editor action without its margin. Menu entries with an icon are as wide as
	 * an icon. Other actions, such as one with a label or the kernel picker of notebooks with its
	 * kernel name, are measured, and only again once the text they show changes, as measuring
	 * reads the layout. Actions in the "..." menu keep the width they were last shown with.
	 */
	private getEditorActionWidth(action: IAction): number {
		const viewItem = this.editorActionViewItems.get(action);
		const element = viewItem instanceof BaseActionViewItem ? viewItem.element : undefined;
		if (!viewItem || !element || isIconMenuEntry(viewItem, action)) {
			return EditorTabsControl.EDITOR_ACTION_WIDTH;
		}

		const text = element.textContent ?? '';
		let measured = this.editorActionWidths.get(viewItem);
		if ((!measured || measured.text !== text) && element.isConnected) {

			// Measure the natural width, without the minimum width the toolbar gave the item
			const { minWidth, flexShrink } = element.style;
			element.style.minWidth = '0';
			element.style.flexShrink = '0';
			const width = element.offsetWidth;
			element.style.minWidth = minWidth;
			element.style.flexShrink = flexShrink;

			if (width > 0) {
				measured = { text, width };
				this.editorActionWidths.set(viewItem, measured);
			}
		}

		return Math.max(EditorTabsControl.EDITOR_ACTION_WIDTH, measured?.width ?? 0);
	}

	/**
	 * Updates which editor actions fit into the title. Call this before measuring the
	 * editor actions during layout, since their width depends on the title width.
	 */
	protected layoutEditorActionsToolbar(titleWidth: number): void {
		if (this.editorActionsTitleWidth !== titleWidth) {
			this.editorActionsTitleWidth = titleWidth;
			this.editorActionsToolbar?.relayout();
		}
	}

	private doCreateEditorLayoutActionsToolBar(container: HTMLElement): void {
		const context: IEditorCommandsContext = { groupId: this.groupView.id };

		// Toolbar Widget (no overflow, no hidden-item "..." button so layout actions
		// are always rendered inline after the primary toolbar's own overflow).
		this.editorLayoutActionsToolbar = this.editorLayoutActionsToolbarDisposables.add(this.instantiationService.createInstance(WorkbenchToolBar, container, {
			actionViewItemProvider: (action, options) => this.actionViewItemProvider(action, options),
			orientation: ActionsOrientation.HORIZONTAL,
			ariaLabel: localize('ariaLabelEditorActionsLayout', "Editor layout actions"),
			getKeyBinding: action => this.getKeybinding(action),
			actionRunner: this.editorLayoutActionsToolbarDisposables.add(new EditorCommandsContextActionRunner(context)),
			anchorAlignmentProvider: () => AnchorAlignment.RIGHT,
			renderDropdownAsChildElement: this.renderDropdownAsChildElement,
			telemetrySource: 'editorPartTrailing',
			resetMenu: MenuId.EditorTitleLayout,
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
			highlightToggledItems: true
		}));

		// Context
		this.editorLayoutActionsToolbar.context = context;

		// Action Run Handling
		this.editorLayoutActionsToolbarDisposables.add(this.editorLayoutActionsToolbar.actionRunner.onDidRun(e => {

			// Notify for Error
			if (e.error && !isCancellationError(e.error)) {
				this.notificationService.error(e.error);
			}
		}));
	}

	private actionViewItemProvider(action: IAction, options: IBaseActionViewItemOptions): IActionViewItem | undefined {
		const activeEditorPane = this.groupView.activeEditorPane;

		// Check Active Editor
		if (activeEditorPane instanceof EditorPane) {
			const result = activeEditorPane.getActionViewItem(action, options);

			if (result) {
				return result;
			}
		}

		// Check extensions
		return createActionViewItem(this.instantiationService, action, { ...options, menuAsChild: this.renderDropdownAsChildElement });
	}

	updateEditorActions(): void {
		this.updateEditorActionsPendingState();
		this.updateEditorActionsToolbar();
	}

	private updateEditorActionsPendingState(): void {
		for (const container of [this.editorActionsToolbarContainer, this.editorLayoutActionsToolbarContainer]) {
			if (container) {
				container.inert = this.groupView.isOpeningEditor;
				container.setAttribute('aria-busy', String(this.groupView.isOpeningEditor));
			}
		}
	}

	protected updateEditorActionsToolbar(): void {
		if (!this.editorActionsEnabled || this.groupView.isOpeningEditor) {
			return;
		}

		this.editorActionsDisposables.clear();

		const editorActions = this.groupView.createEditorActions(this.editorActionsDisposables, this.menuIds?.editorActions ?? MenuId.EditorTitle, { useEditorTitleMenu: true });
		this.editorActionsDisposables.add(editorActions.onDidChange(() => this.updateEditorActionsToolbar()));

		const editorActionsToolbar = assertReturnsDefined(this.editorActionsToolbar);
		const { primary, secondary } = this.prepareEditorActions(editorActions.actions);
		editorActionsToolbar.setActions(prepareActions(primary), prepareActions(secondary));
		this.editorActionsToolbarHasActions = primary.length > 0 || secondary.length > 0;

		this.updateEditorLayoutActionsToolbar();
	}

	protected updateEditorLayoutActionsToolbar(): void {
		if (
			!this.editorActionsEnabled ||
			this.groupView.isOpeningEditor ||
			!this.editorLayoutActionsToolbarContainer ||
			!this.editorLayoutActionsToolbar
		) {
			return;
		}

		this.editorLayoutActionsDisposables.clear();

		const editorActions = this.groupView.createEditorActions(this.editorLayoutActionsDisposables, MenuId.EditorTitleLayout);
		this.editorLayoutActionsDisposables.add(editorActions.onDidChange(() => this.updateEditorLayoutActionsToolbar()));

		const { primary, secondary } = this.prepareEditorLayoutActions(editorActions.actions);
		this.editorLayoutActionsToolbar.setActions(prepareActions(primary), prepareActions(secondary));

		const hasLayoutActions = primary.length > 0 || secondary.length > 0;

		// Only show the separator and the toolbar container when the layout toolbar
		// has actions AND there are editor actions to its left to separate from.
		this.updateEditorLayoutActionsSeparator();

		setVisibility(hasLayoutActions, this.editorLayoutActionsToolbarContainer);
	}

	protected abstract prepareEditorActions(editorActions: IToolbarActions): IToolbarActions;

	protected abstract prepareEditorLayoutActions(editorActions: IToolbarActions): IToolbarActions;

	private getEditorPaneAwareContextKeyService(): IContextKeyService {
		return this.groupView.activeEditorPane?.scopedContextKeyService ?? this.contextKeyService;
	}

	protected clearEditorActionsToolbar(): void {
		if (!this.editorActionsEnabled) {
			return;
		}

		const editorActionsToolbar = assertReturnsDefined(this.editorActionsToolbar);
		editorActionsToolbar.setActions([], []);
		this.editorActionsToolbarHasActions = false;

		this.editorLayoutActionsToolbar?.setActions([], []);
		if (this.editorLayoutActionsSeparator) {
			setVisibility(false, this.editorLayoutActionsSeparator);
		}
		if (this.editorLayoutActionsToolbarContainer) {
			setVisibility(false, this.editorLayoutActionsToolbarContainer);
		}
	}

	/**
	 * Whether the given editors can be dragged: not when one of them always
	 * shows in the modal editor part and cannot move into an editor area.
	 */
	protected canDragEditors(editors: readonly EditorInput[]): boolean {
		return editors.every(editor => {
			const modalOptions = resolveModalEditorOptions(editor);

			return !modalOptions?.alwaysModal || modalOptions.canMoveToEditorArea !== false;
		});
	}

	protected onGroupDragStart(e: DragEvent, element: HTMLElement): boolean {
		if (e.target !== element) {
			return false; // only if originating from tabs container
		}

		if (!this.canDragEditors(this.groupView.editors)) {
			e.preventDefault();
			return false;
		}

		const isNewWindowOperation = this.isNewWindowOperation(e);

		// Set editor group as transfer
		this.groupTransfer.setData([new DraggedEditorGroupIdentifier(this.groupView.id)], DraggedEditorGroupIdentifier.prototype);
		if (e.dataTransfer) {
			e.dataTransfer.effectAllowed = 'copyMove';
		}

		// Drag all tabs of the group if tabs are enabled
		let hasDataTransfer = false;
		if (this.groupsView.partOptions.showTabs === 'multiple') {
			hasDataTransfer = this.doFillResourceDataTransfers(this.groupView.getEditors(EditorsOrder.SEQUENTIAL), e, isNewWindowOperation);
		}

		// Otherwise only drag the active editor
		else {
			if (this.groupView.activeEditor) {
				hasDataTransfer = this.doFillResourceDataTransfers([this.groupView.activeEditor], e, isNewWindowOperation);
			}
		}

		// Firefox: requires to set a text data transfer to get going
		if (!hasDataTransfer && isFirefox) {
			e.dataTransfer?.setData(DataTransfers.TEXT, String(this.groupView.label));
		}

		// Drag Image
		if (this.groupView.activeEditor) {
			let label = this.groupView.activeEditor.getName();
			if (this.groupsView.partOptions.showTabs === 'multiple' && this.groupView.count > 1) {
				label = localize('draggedEditorGroup', "{0} (+{1})", label, this.groupView.count - 1);
			}

			if (isNewWindowOperation) {
				this.applyNewWindowDragImage(e, element, label);
			} else {
				applyDragImage(e, element, label);
			}
		}

		return isNewWindowOperation;
	}

	protected applyNewWindowDragImage(e: DragEvent, element: HTMLElement, label: string): void {
		// The native cursor can indicate a rejected drop even though we open a window at drag end.
		const hint = localize('editorNewWindowDragHint', "Drop outside VS Code to open in a new window");
		applyDragImage(e, element, `${label}\n${hint}`, ['editor-new-window-drag-image']);
	}

	protected async onGroupDragEnd(e: DragEvent, previousDragEvent: DragEvent | undefined, element: HTMLElement, isNewWindowOperation: boolean): Promise<void> {
		this.groupTransfer.clearData(DraggedEditorGroupIdentifier.prototype);

		if (
			e.target !== element ||
			!isNewWindowOperation ||
			isWindowDraggedOver()
		) {
			return; // drag to open in new window is disabled
		}

		const copy = this.isCopyIntoOtherGroup(previousDragEvent ?? e);
		await this.transferToNewWindowAt(e, element, target => getGroupTransferVeto(this.groupView, target, { copy }), targetGroup => {
			this.groupsView.mergeGroup(this.groupView, targetGroup.id, {
				mode: copy ? MergeGroupMode.COPY_EDITORS : MergeGroupMode.MOVE_EDITORS
			});

			targetGroup.focus();
		});
	}

	/**
	 * Moves or copies editors of the group into a new window where the drag `e` ends, unless one of them cannot go
	 * there, which `getVeto` tells (see {@link transferToNewWindow}): then no window opens, or the one that opened
	 * closes again while empty.
	 */
	protected async transferToNewWindowAt(e: DragEvent, offsetElement: HTMLElement, getVeto: (target: EditorTransferTarget) => IEditorTransferVeto | undefined, transfer: (targetGroup: IEditorGroup) => void): Promise<void> {
		const bounds = await getNewWindowBoundsAtDragEnd(this.hostService, e, offsetElement);
		if (!bounds) {
			return;
		}

		await transferToNewWindow({
			getVeto,
			showVeto: veto => this.editorPartsView.showTransferVeto(veto),
			createPart: () => this.editorPartsView.createAuxiliaryEditorPart({ bounds }),
			isSourceAlive: () => !this.groupView.disposed,
			transfer: part => transfer(part.activeGroup),
		});
	}

	protected isNewWindowOperation(e: DragEvent): boolean {
		if (this.groupsView.partOptions.dragToOpenWindow) {
			return !e.altKey;
		}

		return e.altKey;
	}

	protected isMoveOperation(e: DragEvent, sourceGroup: GroupIdentifier, sourceEditor?: EditorInput): boolean {
		return !this.isCopyIntoOtherGroup(e, sourceEditor) || sourceGroup === this.groupView.id;
	}

	/** Whether the drag `e` copies `sourceEditor`, or the group, into a group other than this one rather than moving it. */
	protected isCopyIntoOtherGroup(e: DragEvent, sourceEditor?: EditorInput): boolean {
		if (sourceEditor?.hasCapability(EditorInputCapabilities.Singleton)) {
			return false; // Singleton editors cannot be split
		}

		return (e.ctrlKey && !isMacintosh) || (e.altKey && isMacintosh);
	}

	protected doFillResourceDataTransfers(editors: readonly EditorInput[], e: DragEvent, disableStandardTransfer: boolean): boolean {
		if (editors.length) {
			this.instantiationService.invokeFunction(fillEditorsDragData, editors.map(editor => ({ editor, groupId: this.groupView.id })), e, { disableStandardTransfer });

			return true;
		}

		return false;
	}

	protected onTabContextMenu(editor: EditorInput, e: Event, node: HTMLElement): void {

		// Update contexts based on editor picked and remember previous to restore
		this.editorTitleContextEditorId.set(editor.editorId ?? '');
		this.resourceContext.set(EditorResourceAccessor.getOriginalUri(editor, { supportSideBySide: SideBySideEditor.PRIMARY }));
		this.editorPinnedContext.set(this.tabsModel.isPinned(editor));
		this.editorIsFirstContext.set(this.tabsModel.isFirst(editor));
		this.editorIsLastContext.set(this.tabsModel.isLast(editor));
		this.editorStickyContext.set(this.tabsModel.isSticky(editor));
		this.editorDirtyContext.set(editor.isDirty() && !editor.isSaving());
		this.editorCannotCloseContext.set(editor.hasCapability(EditorInputCapabilities.CannotClose));
		this.groupLockedContext.set(this.tabsModel.isLocked);
		this.editorCanSplitInGroupContext.set(editor.hasCapability(EditorInputCapabilities.CanSplitInGroup));
		this.sideBySideEditorContext.set(editor.typeId === SideBySideEditorInput.ID);
		applyAvailableEditorIds(this.editorAvailableEditorIds, editor, this.editorResolverService, this.modelService);

		// Find target anchor
		let anchor: HTMLElement | StandardMouseEvent = node;
		if (isMouseEvent(e)) {
			anchor = new StandardMouseEvent(getWindow(node), e);
		}

		// Let the editor's type adapt the menu for the clicked editor
		const menuActionOptions = { shouldForwardArgs: true, arg: this.resourceContext.get() };
		const adapterCtor = getEditorTabContextMenuAdapter(editor.typeId);
		const adapted = adapterCtor && this.instantiationService.createInstance(adapterCtor).adapt({
			editor,
			actions: getFlatContextMenuActions(this.menuService.getMenuActions(MenuId.EditorTitleContext, this.contextMenuContextKeyService, menuActionOptions)),
			tab: node,
			anchor,
			fromKeyboard: isKeyboardEvent(e) || (isMouseEvent(e) && e.button !== 2 && e.detail === 0),
		});

		// Show it
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			...(adapted ? { getActions: () => [...adapted.actions] } : { menuId: MenuId.EditorTitleContext, menuActionOptions }),
			contextKeyService: this.contextMenuContextKeyService,
			getActionsContext: () => ({ groupId: this.groupView.id, editorIndex: this.groupView.getIndexOfEditor(editor) }),
			getKeyBinding: action => this.keybindingService.lookupKeybinding(action.id, this.contextMenuContextKeyService),
			onHide: () => {
				adapted?.dispose();
				this.groupsView.activeGroup.focus(); // restore focus to active group
			}
		});
	}

	protected getKeybinding(action: IAction): ResolvedKeybinding | undefined {
		return this.keybindingService.lookupKeybinding(action.id, this.getEditorPaneAwareContextKeyService());
	}

	protected getKeybindingLabel(action: IAction): string | undefined {
		const keybinding = this.getKeybinding(action);

		return keybinding ? keybinding.getLabel() ?? undefined : undefined;
	}

	protected get tabHeight() {
		const isCompact = this.groupsView.partOptions.tabHeight === 'compact';
		// In modern multi-tab mode the tabs-and-actions-container gains extra
		// padding (tabs.css), so the total height differs from the base values.
		// The `.tabs` class is present only when showTabs === 'multiple'; single-tab
		// hosts using modern UI tabs opt into the same aligned height.
		const usesModernMultiTabHeight = this.parent.classList.contains('tabs') && this.parent.closest('.modern-ui-tabs');
		if (usesModernMultiTabHeight || this.useModernUITabs) {
			if (usesModernMultiTabHeight && this.parent.closest(CONNECTED_EDITOR_TABS_SELECTOR)) {
				return (isCompact ? EditorTabsControl.EDITOR_TAB_HEIGHT.connectedCompact : EditorTabsControl.EDITOR_TAB_HEIGHT.connected) + 1;
			}
			return EditorTabsControl.getModernUITabRowHeight(isCompact);
		}
		return isCompact ? EditorTabsControl.EDITOR_TAB_HEIGHT.compact : EditorTabsControl.EDITOR_TAB_HEIGHT.normal;
	}

	protected getHoverTitle(editor: EditorInput): string | IManagedHoverTooltipMarkdownString {
		const title = editor.getTitle(Verbosity.LONG);
		if (!this.tabsModel.isPinned(editor)) {
			return {
				markdown: new MarkdownString('', { supportThemeIcons: true, isTrusted: true }).
					appendText(title).
					appendMarkdown(' (_preview_ [$(gear)](command:workbench.action.openSettings?%5B%22workbench.editor.enablePreview%22%5D "Configure Preview Mode"))'),
				markdownNotSupportedFallback: title + ' (preview)'
			};
		}
		return title;
	}

	protected updateTabHeight(): void {
		const isCompact = this.groupsView.partOptions.tabHeight === 'compact';
		this.parent.style.setProperty('--editor-group-tab-height', `${this.tabHeight}px`);
		// Signal compact mode via a CSS class so the modern tab rules in tabs.css
		// can apply a proportionally smaller --editor-group-tab-height value.
		this.parent.classList.toggle('compact-height', isCompact);
		this.parent.parentElement?.classList.toggle('editor-tabs-compact-height', isCompact);
	}

	private updateTabActionSpaceReservation(): void {
		this.parent.classList.toggle('tab-actions-reserve-space', this.groupsView.partOptions.tabActionReserveSpace);
	}

	updateOptions(oldOptions: IEditorPartOptions, newOptions: IEditorPartOptions): void {

		// Update tab height
		if (oldOptions.tabHeight !== newOptions.tabHeight) {
			this.updateTabHeight();
		}

		if (oldOptions.tabActionReserveSpace !== newOptions.tabActionReserveSpace) {
			this.updateTabActionSpaceReservation();
		}

		// Update Editor Actions Toolbar
		if (
			oldOptions.editorActionsLocation !== newOptions.editorActionsLocation ||
			oldOptions.showTabs !== newOptions.showTabs
		) {
			if (this.editorActionsToolbarContainer) {
				this.handleEditorActionToolBarVisibility(this.editorActionsToolbarContainer);
				this.updateEditorActionsToolbar();
			}
			if (this.editorLayoutActionsToolbarContainer) {
				this.handleEditorLayoutActionsToolBarVisibility(this.editorLayoutActionsToolbarContainer);
				this.updateEditorLayoutActionsToolbar();
			}
		}
	}

	abstract openEditor(editor: EditorInput): boolean;

	abstract openEditors(editors: EditorInput[]): boolean;

	abstract beforeCloseEditor(editor: EditorInput): void;

	abstract closeEditor(editor: EditorInput): void;

	abstract closeEditors(editors: EditorInput[]): void;

	abstract moveEditor(editor: EditorInput, fromIndex: number, targetIndex: number): void;

	abstract pinEditor(editor: EditorInput): void;

	abstract stickEditor(editor: EditorInput): void;

	abstract unstickEditor(editor: EditorInput): void;

	abstract setActive(isActive: boolean): void;

	abstract updateEditorSelections(): void;

	abstract updateEditorLabel(editor: EditorInput): void;

	abstract updateEditorCapabilities(editor: EditorInput): void;

	abstract updateEditorDirty(editor: EditorInput): void;

	abstract layout(dimensions: IEditorTitleControlDimensions): Dimension;

	abstract getHeight(): number;
}
