/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getContextMenuAutoSelectItem, IContextMenuDelegate } from '../../../base/browser/contextmenu.js';
import { $, addDisposableListener, EventType, getActiveElement, getWindow, isAncestor, isHTMLElement } from '../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../base/browser/mouseEvent.js';
import { Menu } from '../../../base/browser/ui/menu/menu.js';
import { ActionRunner, IRunEvent, WorkbenchActionExecutedClassification, WorkbenchActionExecutedEvent } from '../../../base/common/actions.js';
import { isCancellationError } from '../../../base/common/errors.js';
import { combinedDisposable, DisposableStore, IDisposable } from '../../../base/common/lifecycle.js';
import { isPopoverDOMPosition } from '../../../base/browser/ui/contextview/contextview.js';
import { getMenuActionGroupTitle } from '../../actions/common/actions.js';
import { IContextViewService } from './contextView.js';
import { IKeybindingService } from '../../keybinding/common/keybinding.js';
import { INotificationService } from '../../notification/common/notification.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { defaultMenuStyles } from '../../theme/browser/defaultStyles.js';


export interface IContextMenuHandlerOptions {
	blockMouse: boolean;
}

export class ContextMenuHandler {
	private focusToReturn: HTMLElement | null = null;
	private lastContainer: HTMLElement | null = null;
	private lastHostedAsPopover = false;
	private block: HTMLElement | null = null;
	private blockDisposable: IDisposable | null = null;
	private options: IContextMenuHandlerOptions = { blockMouse: true };

	constructor(
		private contextViewService: IContextViewService,
		private telemetryService: ITelemetryService,
		private notificationService: INotificationService,
		private keybindingService: IKeybindingService,
	) { }

	configure(options: IContextMenuHandlerOptions): void {
		this.options = options;
	}

	showContextMenu(delegate: IContextMenuDelegate): boolean {
		const actions = delegate.getActions();
		if (!actions.length) {
			return false; // Don't render an empty context menu
		}

		this.focusToReturn = getActiveElement() as HTMLElement;

		let menu: Menu | undefined;

		const shadowRootElement = isHTMLElement(delegate.domForShadowRoot) ? delegate.domForShadowRoot : undefined;
		this.contextViewService.showContextView({
			getAnchor: () => delegate.getAnchor(),
			canRelayout: false,
			anchorAlignment: delegate.anchorAlignment,
			anchorAxisAlignment: delegate.anchorAxisAlignment,
			closeAnimation: delegate.closeAnimation,
			layer: delegate.layer,
			hostAsPopover: delegate.hostAsPopover,
			render: (container, context) => {
				const menuDisposables = new DisposableStore();
				this.lastContainer = container;
				// A popover-hosted context view restores focus itself.
				this.lastHostedAsPopover = !!context && isPopoverDOMPosition(context.domPosition);
				const className = delegate.getMenuClassName ? delegate.getMenuClassName() : '';

				if (className) {
					container.className += ' ' + className;
				}

				// Render invisible div to block mouse interaction in the rest of the UI
				if (this.options.blockMouse && (!this.lastHostedAsPopover || delegate.hostAsPopover === 'allow-keybindings')) {
					this.block = container.appendChild($('.context-view-block'));
					this.block.style.position = 'fixed';
					this.block.style.cursor = 'initial';
					this.block.style.left = '0';
					this.block.style.top = '0';
					this.block.style.width = '100%';
					this.block.style.height = '100%';
					this.block.style.zIndex = '-1';

					this.blockDisposable?.dispose();
					const block = this.block;
					const blockDisposables = menuDisposables.add(new DisposableStore());
					this.blockDisposable = blockDisposables;
					blockDisposables.add(addDisposableListener(block, EventType.MOUSE_DOWN, e => {
						e.stopPropagation();
						if (this.lastHostedAsPopover) {
							e.preventDefault();
						}
					}));
					if (this.lastHostedAsPopover) {
						const dismiss = (e: MouseEvent) => {
							e.preventDefault();
							e.stopPropagation();
							this.contextViewService.hideContextView(true);
						};
						let contextMenuPressed = false;
						blockDisposables.add(addDisposableListener(block, EventType.CONTEXT_MENU, e => {
							// Some platforms fire contextmenu before the button is released.
							if (e.buttons) {
								e.preventDefault();
								e.stopPropagation();
								contextMenuPressed = true;
							} else {
								dismiss(e);
							}
						}));
						blockDisposables.add(addDisposableListener(block, EventType.MOUSE_UP, e => {
							e.stopPropagation();
							if (contextMenuPressed && !e.buttons) {
								dismiss(e);
							}
						}));
						blockDisposables.add(addDisposableListener(block, EventType.CLICK, dismiss));
						blockDisposables.add(addDisposableListener(block, EventType.AUXCLICK, dismiss));
					}
				}

				const actionRunner = delegate.actionRunner || menuDisposables.add(new ActionRunner());
				actionRunner.onWillRun(evt => this.onActionRun(evt, !delegate.skipTelemetry), this, menuDisposables);
				actionRunner.onDidRun(this.onDidActionRun, this, menuDisposables);
				menu = new Menu(container, actions, {
					actionViewItemProvider: delegate.getActionViewItem,
					context: delegate.getActionsContext ? delegate.getActionsContext() : null,
					actionRunner,
					getKeyBinding: delegate.getKeyBinding ? delegate.getKeyBinding : action => this.keybindingService.lookupKeybinding(action.id),
					getGroupTitle: getMenuActionGroupTitle,
				},
					defaultMenuStyles
				);

				menu.onDidCancel(() => this.contextViewService.hideContextView(true), null, menuDisposables);
				menu.onDidBlur(() => this.contextViewService.hideContextView(true), null, menuDisposables);
				const targetWindow = getWindow(container);
				menuDisposables.add(addDisposableListener(targetWindow, EventType.BLUR, () => {
					// Content such as a text field may keep the menu open while an operating system picker has focus
					if (!menu?.retainOnWindowBlur()) {
						this.contextViewService.hideContextView(true);
					}
				}));
				menuDisposables.add(addDisposableListener(targetWindow, EventType.MOUSE_DOWN, (e: MouseEvent) => {
					if (e.defaultPrevented) {
						return;
					}

					const event = new StandardMouseEvent(targetWindow, e);
					let element: HTMLElement | null = event.target;

					// Don't do anything as we are likely creating a context menu
					if (event.rightButton) {
						return;
					}

					while (element) {
						if (element === container) {
							return;
						}

						element = element.parentElement;
					}

					this.contextViewService.hideContextView(true);
				}));

				return combinedDisposable(menuDisposables, menu);
			},

			focus: () => {
				const selection = getContextMenuAutoSelectItem(delegate, actions);
				if (typeof selection === 'number') {
					// The menu adds group headers and removes redundant separators, which can move the selected action
					const index = menu?.indexOfAction(actions[selection]) ?? -1;
					menu?.focus(index >= 0 ? index : selection);
				} else {
					menu?.focus(selection);
				}
			},

			onHide: (didCancel?: boolean) => {
				delegate.onHide?.(!!didCancel);

				if (this.block) {
					this.block.remove();
					this.block = null;
				}

				this.blockDisposable?.dispose();
				this.blockDisposable = null;

				if (!this.lastHostedAsPopover && !!this.lastContainer && (getActiveElement() === this.lastContainer || isAncestor(getActiveElement(), this.lastContainer))) {
					this.focusToReturn?.focus();
				}

				this.lastContainer = null;
				this.lastHostedAsPopover = false;
			}
		}, shadowRootElement, !!shadowRootElement, delegate.useWindowContainerForShadowRoot);
		return true;
	}

	private onActionRun(e: IRunEvent, logTelemetry: boolean): void {
		if (logTelemetry) {
			this.telemetryService.publicLog2<WorkbenchActionExecutedEvent, WorkbenchActionExecutedClassification>('workbenchActionExecuted', { id: e.action.id, from: 'contextMenu' });
		}

		this.contextViewService.hideContextView(false);
	}

	private onDidActionRun(e: IRunEvent): void {
		if (e.error && !isCancellationError(e.error)) {
			this.notificationService.error(e.error);
		}
	}
}
