/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/windowStackBar.css';
import { $, addDisposableListener, append, EventHelper, EventType, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { ActionBar, ActionsOrientation } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAxisAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { hash } from '../../../../base/common/hash.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { WorkbenchHoverDelegate } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWindowStack, IWindowStackEntry } from '../../../../platform/window/common/windowStacks.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWindowStackService } from '../../../services/windowStack/common/windowStack.js';

/**
 * The data a window dragged from a window stack bar carries: its window ID. Other windows read it, so that a window can
 * be dropped on the bar of another window.
 */
const WINDOW_STACK_DRAG_MIME = 'application/vnd.code.window-stack-window';

const TILE_COLORS = ['blue', 'green', 'purple', 'orange', 'yellow', 'red'] as const;

/**
 * The geometry of the bar, the same in every window so that the bar does not move when its window stack switches
 * windows. Its items line up with the items of the activity bar below it in editor windows. Must match
 * `windowStackBar.css`.
 */
export const WINDOW_STACK_BAR_WIDTH = 48;
const PADDING_TOP = 4;
const ITEM_SIZE = 36;
const ITEM_GAP = 8;
const SEPARATOR_HEIGHT = 9;

/**
 * The letters a window's tile shows: the first letters of the first two words of its name, or the first two letters of a
 * name of one word, for example `RP` for `real-pomo-app` and `VS` for `vscode`.
 */
export function getWindowStackInitials(label: string): string {
	const name = label.replace(/\s*\(.*\)\s*$/, ''); // such as the "(Workspace)" of workspaces
	const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 0);
	const initials = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '').substring(0, 2);

	return initials.toLocaleUpperCase();
}

/**
 * The color of a window's tile, which stays the same for what the window shows.
 */
export function getWindowStackColor(entry: Pick<IWindowStackEntry, 'label' | 'description'>): typeof TILE_COLORS[number] {
	return TILE_COLORS[Math.abs(hash(entry.description ?? entry.label)) % TILE_COLORS.length];
}

export interface IWindowStackBarOptions {

	/**
	 * Whether the bar shows over the window at the left edge of the window, below the title bar, rather than in the flow
	 * of its container, so that it shows at the same place as in a window that has it in a column there.
	 */
	readonly overlay: boolean;

	/** Whether to end the bar with a line that separates it from what follows. */
	readonly separator: boolean;
}

type WindowStackItemKind = 'agents' | 'window' | 'add';

interface IWindowStackItemDelegate {
	showContextMenu(item: WindowStackItem, anchor: HTMLElement | { x: number; y: number }): void;
	onDragStart(item: WindowStackItem, e: DragEvent): void;
	onDragEnd(item: WindowStackItem, e: DragEvent): void;
}

class WindowStackItem extends BaseActionViewItem {

	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions,
		readonly kind: WindowStackItemKind,
		readonly entry: IWindowStackEntry | undefined,
		private readonly delegate: IWindowStackItemDelegate
	) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);

		container.classList.add('window-stack-item');
		container.setAttribute('role', 'button');

		const tile = append(container, $('span.window-stack-tile'));
		tile.setAttribute('aria-hidden', 'true');
		if (this.kind === 'agents') {
			tile.classList.add(...ThemeIcon.asClassNameArray(Codicon.agent));
		} else if (this.kind === 'add') {
			tile.classList.add(...ThemeIcon.asClassNameArray(Codicon.add));
		} else if (this.entry && !this.entry.description) {
			tile.classList.add(...ThemeIcon.asClassNameArray(Codicon.emptyWindow)); // an empty window, or an untitled workspace
		} else if (this.entry) {
			tile.classList.add('window-stack-tile-letters', `color-${getWindowStackColor(this.entry)}`);
			tile.textContent = getWindowStackInitials(this.entry.label);
		}

		if (this.kind !== 'add') {
			this._register(addDisposableListener(container, EventType.CONTEXT_MENU, e => {
				EventHelper.stop(e, true);
				this.delegate.showContextMenu(this, { x: e.clientX, y: e.clientY });
			}));
			this._register(addDisposableListener(container, EventType.KEY_DOWN, e => {
				const event = new StandardKeyboardEvent(e);
				if (event.equals(KeyMod.Shift | KeyCode.F10) || event.equals(KeyCode.ContextMenu)) {
					EventHelper.stop(e, true);
					this.delegate.showContextMenu(this, container);
				}
			}));
		}

		if (this.options.draggable) {
			this._register(addDisposableListener(container, EventType.DRAG_START, e => this.delegate.onDragStart(this, e)));
			this._register(addDisposableListener(container, EventType.DRAG_END, e => this.delegate.onDragEnd(this, e)));
		}

		this.updateChecked();
		this.updateTooltip();
	}

	protected override updateChecked(): void {
		if (!this.element) {
			return;
		}

		this.element.classList.toggle('checked', !!this.action.checked);
		if (this.action.checked) {
			this.element.setAttribute('aria-current', 'true');
		} else {
			this.element.removeAttribute('aria-current');
		}
	}
}

/**
 * The bar of a window stack: a tile for the Agents window, which is always first, a tile for each other window of the
 * stack, and a button that opens another window into the stack. Each window of a stack renders the same bar at the same
 * place, so that the bar looks the same whichever window shows.
 */
export class WindowStackBar extends Disposable {

	readonly element: HTMLElement;

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	private _height = 0;
	get height(): number { return this._height; }

	private readonly actionBar: ActionBar;
	private readonly dropIndicator: HTMLElement;
	private readonly hoverDelegate: WorkbenchHoverDelegate;

	private stack: IWindowStack | undefined;
	private dragTop: number | undefined;

	constructor(
		private readonly options: IWindowStackBarOptions,
		@IWindowStackService private readonly windowStackService: IWindowStackService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IHostService private readonly hostService: IHostService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IInstantiationService instantiationService: IInstantiationService
	) {
		super();

		this.element = $('.window-stack-bar');
		this.element.classList.toggle('overlay', this.options.overlay);
		this._register(toDisposable(() => this.element.remove()));
		this.hoverDelegate = this._register(instantiationService.createInstance(WorkbenchHoverDelegate, 'element', { instantHover: true }, { position: { hoverPosition: HoverPosition.RIGHT } }));

		this.actionBar = this._register(new ActionBar(append(this.element, $('.window-stack-bar-items')), {
			orientation: ActionsOrientation.VERTICAL,
			ariaLabel: localize('windowStackBar', "Windows"),
			allowContextMenu: true,
			preventLoopNavigation: true,
			hoverDelegate: this.hoverDelegate,
			actionViewItemProvider: (action, options) => this.createItem(action, { ...options, hoverDelegate: this.hoverDelegate })
		}));

		if (this.options.separator) {
			append(this.element, $('.window-stack-bar-separator'));
		}

		this.dropIndicator = append(this.element, $('.window-stack-bar-drop-indicator'));
		this.registerDropTarget();

		this._register(autorun(reader => this.render(this.windowStackService.stack.read(reader))));
	}

	private readonly itemsById = new Map<string, { readonly kind: WindowStackItemKind; readonly entry: IWindowStackEntry | undefined }>();

	/**
	 * Places the bar, which {@link IWindowStackBarOptions.overlay overlays} the window, {@link top} pixels from the top of
	 * the window, which is below the title bar, or hides it.
	 */
	layoutOverlay(top: number, visible: boolean): void {
		this.element.style.top = `${top}px`;
		this.element.classList.toggle('suppressed', !visible);
	}

	private render(stack: IWindowStack | undefined): void {
		this.stack = stack;
		this.itemsById.clear();
		this.actionBar.clear();

		const itemCount = stack ? stack.windows.length + 2 : 0;
		const height = stack ? PADDING_TOP + itemCount * (ITEM_SIZE + ITEM_GAP) + (this.options.separator ? SEPARATOR_HEIGHT : 0) : 0;
		this.element.style.height = `${height}px`;
		this.element.classList.toggle('hidden', !stack);

		if (stack) {
			const actions: IAction[] = [];

			const agentsLabel = stack.agents?.label ?? localize('windowStack.agents', "Agents");
			const agentsTooltip = stack.agents && !stack.agents.inStack ? localize('windowStack.agentsElsewhere', "{0}\nShows in another window. Select to move it here.", agentsLabel) : agentsLabel;
			actions.push(this.createAction('agents', stack.agents, agentsTooltip, !!stack.agents?.inStack && stack.agents.active, () => this.windowStackService.showAgents()));

			for (const entry of stack.windows) {
				actions.push(this.createAction('window', entry, entry.description ? `${entry.label}\n${entry.description}` : entry.label, entry.active, () => this.windowStackService.reveal(entry.windowId)));
			}

			actions.push(this.createAction('add', undefined, localize('windowStack.add', "Open Another Window..."), false, () => this.showAddMenu()));

			this.actionBar.push(actions);
		}

		if (height !== this._height) {
			this._height = height;
			this._onDidChangeHeight.fire();
		}
	}

	private createAction(kind: WindowStackItemKind, entry: IWindowStackEntry | undefined, tooltip: string, checked: boolean, run: () => Promise<void>): IAction {
		const id = `windowStack.${kind}.${entry?.windowId ?? ''}`;
		this.itemsById.set(id, { kind, entry });

		return toAction({ id, label: tooltip.split('\n')[0], tooltip, checked, run });
	}

	private createItem(action: IAction, options: IBaseActionViewItemOptions): WindowStackItem | undefined {
		const item = this.itemsById.get(action.id);
		if (!item) {
			return undefined;
		}

		// Only windows of the stack move, including the Agents window while it is in the stack
		const draggable = item.kind === 'window' || (item.kind === 'agents' && !!item.entry && !!this.stack?.agents?.inStack);

		return new WindowStackItem(action, { ...options, draggable }, item.kind, item.entry, {
			showContextMenu: (item, anchor) => this.showContextMenu(item, anchor),
			onDragStart: (item, e) => this.onDragStart(item, e),
			onDragEnd: (item, e) => this.onDragEnd(item, e)
		});
	}

	private showAddMenu(): Promise<void> {
		const anchor = this.actionBar.viewItems.find(item => item instanceof WindowStackItem && item.kind === 'add');
		if (anchor instanceof WindowStackItem && anchor.element) {
			const element = anchor.element;
			this.contextMenuService.showContextMenu({
				getAnchor: () => element,
				anchorAxisAlignment: AnchorAxisAlignment.HORIZONTAL,
				menuId: MenuId.WindowStackNew,
				getActions: () => [
					toAction({ id: 'windowStack.newWindow', label: localize('windowStack.newWindow', "New Window"), run: () => this.hostService.openWindow({ forceReuseWindow: false }) }),
					toAction({ id: 'windowStack.openFolder', label: localize('windowStack.openFolder', "Open Folder..."), run: () => this.fileDialogService.pickFolderAndOpen({ forceNewWindow: true }) })
				]
			});
		}

		return Promise.resolve();
	}

	private showContextMenu(item: WindowStackItem, anchor: HTMLElement | { x: number; y: number }): void {
		const entry = item.entry;
		if (!entry || (item.kind === 'agents' && !this.stack?.agents?.inStack)) {
			return;
		}

		const windowCount = (this.stack?.windows.length ?? 0) + (this.stack?.agents?.inStack ? 1 : 0);
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			anchorAxisAlignment: AnchorAxisAlignment.HORIZONTAL,
			getActions: () => [
				toAction({ id: 'windowStack.moveToNewWindow', label: localize('windowStack.moveToNewWindow', "Move into New Window"), enabled: windowCount > 1, run: () => this.windowStackService.moveToNewWindow(entry.windowId) }),
				new Separator(),
				toAction({ id: 'windowStack.closeWindow', label: localize('windowStack.closeWindow', "Close Window"), run: () => this.windowStackService.close(entry.windowId) })
			]
		});
	}

	//#region Drag and Drop

	private onDragStart(item: WindowStackItem, e: DragEvent): void {
		if (!item.entry || !e.dataTransfer) {
			return;
		}

		e.dataTransfer.effectAllowed = 'move';
		e.dataTransfer.setData(WINDOW_STACK_DRAG_MIME, String(item.entry.windowId));
	}

	/**
	 * A window dropped outside of every window gets a window of its own where it was dropped.
	 */
	private onDragEnd(item: WindowStackItem, e: DragEvent): void {
		if (!item.entry || e.dataTransfer?.dropEffect !== 'none') {
			return;
		}

		const window = getWindow(this.element);
		const outside = e.clientX < 0 || e.clientY < 0 || e.clientX > window.innerWidth || e.clientY > window.innerHeight;
		if (outside) {
			this.windowStackService.moveToNewWindow(item.entry.windowId, { x: e.screenX - WINDOW_STACK_BAR_WIDTH / 2, y: e.screenY - WINDOW_STACK_BAR_WIDTH / 2 });
		}
	}

	private registerDropTarget(): void {
		const isWindowDrag = (e: DragEvent) => !!e.dataTransfer?.types.includes(WINDOW_STACK_DRAG_MIME);

		this._register(addDisposableListener(this.element, EventType.DRAG_ENTER, e => {
			if (isWindowDrag(e)) {
				this.dragTop = this.element.getBoundingClientRect().top; // once per drag, not on every move
			}
		}));

		this._register(addDisposableListener(this.element, EventType.DRAG_OVER, e => {
			if (!isWindowDrag(e) || !e.dataTransfer) {
				return;
			}

			EventHelper.stop(e, true);
			e.dataTransfer.dropEffect = 'move';

			// In the gap between the windows, before the one at the drop index, which follows the Agents window
			this.dropIndicator.classList.add('visible');
			this.dropIndicator.style.transform = `translateY(${PADDING_TOP + (this.getDropIndex(e) + 1) * (ITEM_SIZE + ITEM_GAP) - ITEM_GAP / 2 - 1}px)`;
		}));

		this._register(addDisposableListener(this.element, EventType.DRAG_LEAVE, e => {
			if (!isHTMLElement(e.relatedTarget) || !this.element.contains(e.relatedTarget)) {
				this.dropIndicator.classList.remove('visible');
			}
		}));

		this._register(addDisposableListener(this.element, EventType.DROP, e => {
			this.dropIndicator.classList.remove('visible');

			const windowId = Number(e.dataTransfer?.getData(WINDOW_STACK_DRAG_MIME));
			if (!isWindowDrag(e) || !Number.isInteger(windowId)) {
				return;
			}

			EventHelper.stop(e, true);

			// Moving down within the bar leaves a gap before the target position
			let index = this.getDropIndex(e);
			const currentIndex = this.stack?.windows.findIndex(entry => entry.windowId === windowId) ?? -1;
			if (currentIndex >= 0) {
				if (index === currentIndex || index === currentIndex + 1) {
					return;
				}
				if (index > currentIndex) {
					index--;
				}
			}

			this.windowStackService.moveHere(windowId, index);
		}));
	}

	/**
	 * The position among the windows of the stack before which a drop inserts, from the position of the pointer: the bar
	 * shows the Agents window first, then the windows of the stack, one item each.
	 */
	private getDropIndex(e: DragEvent): number {
		const top = this.dragTop ?? this.element.getBoundingClientRect().top;
		const index = Math.round((e.clientY - top - PADDING_TOP + ITEM_GAP / 2) / (ITEM_SIZE + ITEM_GAP)) - 1;

		return Math.max(0, Math.min(index, this.stack?.windows.length ?? 0));
	}

	//#endregion
}
