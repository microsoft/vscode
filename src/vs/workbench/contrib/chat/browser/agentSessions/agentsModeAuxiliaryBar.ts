/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ChatViewId } from '../chat.js';

/**
 * Brings the Chat view, which hosts the sessions list, to the front of the secondary side bar when the window enters
 * Agents mode, showing the secondary side bar if it is hidden, and hides it again when the window leaves the mode if the
 * mode had shown it. Where the user moved the Chat view out of the secondary side bar, it is left alone; where they moved
 * it into another view container of the secondary side bar, that container comes to the front. Switching keeps
 * the secondary side bar at the width it had in the mode, however the window switches. The focus the Chat view had as the
 * window entered follows its chat to the chat part, which shows it in the mode, and so does a focus that was in none of the
 * workbench parts, such as on an overlay that goes with the switch.
 */
export class AgentsModeAuxiliaryBar extends Disposable {

	static readonly SHOWN_ON_ENTER_STORAGE_KEY = 'chat.agentsMode.auxiliaryBarShownOnEnter';
	/** The secondary side bar's width in the mode, as the window last switched. */
	static readonly WIDTH_STORAGE_KEY = 'chat.agentsMode.auxiliaryBarWidth';

	/**
	 * The parts the focus can be in, outside of which it is in none of them, such as on an overlay or nowhere: the parts
	 * that the workbench of an editor window creates, keep in sync with them. Only those: asking the layout for the container
	 * of a part that the window does not have throws, such as for the parts of the Agents window. The chat part is the
	 * exception: the window may not have one, but the layout answers that it has no container then.
	 */
	private static readonly PARTS: readonly Parts[] = [Parts.TITLEBAR_PART, Parts.BANNER_PART, Parts.ACTIVITYBAR_PART, Parts.SIDEBAR_PART, Parts.CHAT_PART, Parts.EDITOR_PART, Parts.PANEL_PART, Parts.AUXILIARYBAR_PART, Parts.STATUSBAR_PART];

	/**
	 * Whether the focus goes to the chat part as the window enters the mode: where the Chat view had it as the window was
	 * about to enter, before its chat moved to the chat part, or where it was in none of the parts.
	 */
	private focusChatPartOnEnter = false;
	/**
	 * The element that had the focus in none of the parts as the window was about to enter the mode, such as an overlay's
	 * button: the switch can still render it as the chat part shows, before it goes, which still leaves the focus nowhere.
	 */
	private focusedOutsidePartsOnEnter: Element | undefined;
	private readonly pendingFocus = this._register(new MutableDisposable());

	constructor(
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IStorageService private readonly storageService: IStorageService,
		@IViewsService private readonly viewsService: IViewsService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@ILifecycleService lifecycleService: ILifecycleService,
	) {
		super();

		// Switching moves the side bars and can hide the editor area, so the width is taken before: as the window leaves
		// the mode, and the first time it enters, where the secondary side bar is visible
		this._register(this.agentsModeService.onWillChange(({ active: entering }) => {
			const width = this.getWidth();
			if (width !== undefined && (!entering || this.storageService.getNumber(AgentsModeAuxiliaryBar.WIDTH_STORAGE_KEY, StorageScope.PROFILE) === undefined)) {
				this.storageService.store(AgentsModeAuxiliaryBar.WIDTH_STORAGE_KEY, width, StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			const focusedOutsideParts = entering && !this.layoutService.hasFocus(Parts.AUXILIARYBAR_PART) && !this.isFocusInPart();
			this.focusChatPartOnEnter = entering && (this.layoutService.hasFocus(Parts.AUXILIARYBAR_PART) || focusedOutsideParts);
			this.focusedOutsidePartsOnEnter = focusedOutsideParts ? getActiveElement() ?? undefined : undefined;
		}));

		// A window that left the mode while it could not run its leaving, such as one that restarts with the mode turned off
		if (!agentsModeService.isActive) {
			this.leaveOnceRestored(lifecycleService).catch(onUnexpectedError);
		}
	}

	/**
	 * Whether the focus is in one of the window's parts, by where it is in the DOM: not by the layout's focus of a part,
	 * which follows an overlay that flows to an element of the part, such as a spotlight callout pointing at a status bar
	 * entry, though the overlay goes with the switch.
	 */
	private isFocusInPart(): boolean {
		const activeElement = getActiveElement();
		return !!activeElement && AgentsModeAuxiliaryBar.PARTS.some(part => !!this.layoutService.getContainer(mainWindow, part)?.contains(activeElement));
	}

	/**
	 * Leaves the mode the window is no longer in once the window restored: this is created before the workbench lays its
	 * parts out, which it can't show or hide until then.
	 */
	private async leaveOnceRestored(lifecycleService: ILifecycleService): Promise<void> {
		await lifecycleService.when(LifecyclePhase.Restored);
		if (!this._store.isDisposed && !this.agentsModeService.isActive) {
			this.leave();
		}
	}

	/**
	 * @param token cancelled when the window switches again before entering finished
	 */
	async enter(token: CancellationToken = CancellationToken.None): Promise<void> {
		const focusChatPart = this.focusChatPartOnEnter;
		const focusedOutsideParts = this.focusedOutsidePartsOnEnter;
		this.focusChatPartOnEnter = false;
		this.focusedOutsidePartsOnEnter = undefined;
		this.pendingFocus.clear();
		if (this.viewDescriptorService.getViewLocationById(ChatViewId) !== ViewContainerLocation.AuxiliaryBar) {
			return;
		}

		const wasVisible = this.layoutService.isVisible(Parts.AUXILIARYBAR_PART);
		if (!wasVisible) {
			// Remembered in the window's storage, so leaving after a restart in the mode hides it again too
			this.storageService.store(AgentsModeAuxiliaryBar.SHOWN_ON_ENTER_STORAGE_KEY, true, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		try {
			await this.viewsService.openView(ChatViewId, false);
		} catch (error) {
			onUnexpectedError(error);
		}
		if (token.isCancellationRequested) {
			// Leaving while the Chat view opened found the secondary side bar still hidden, which opening it then showed
			if (!wasVisible && !this.agentsModeService.isActive && this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
				this.layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			}
			return;
		}
		if (!this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
			this.layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);
		}

		// The chat the Chat view had focused moves to the chat part, which shows it as the window enters or later, and leaves
		// the focus nowhere or on an element that no longer renders: it follows the chat there, unless something else took it
		// meanwhile. So does a focus that was in none of the parts, which the switch leaves nowhere too, such as on an overlay
		// that goes with it, which can still render as the chat part shows. Where the Chat view is not in the secondary side
		// bar, this returned above and the focus stays
		if (focusChatPart) {
			const focus = () => {
				const activeElement = getActiveElement();
				if (!activeElement || activeElement === activeElement.ownerDocument.body || activeElement === focusedOutsideParts || activeElement.getClientRects().length === 0) {
					this.layoutService.focusPart(Parts.CHAT_PART);
				}
			};
			if (this.layoutService.isVisible(Parts.CHAT_PART)) {
				focus();
			} else {
				this.pendingFocus.value = this.layoutService.onDidChangePartVisibility(e => {
					if (e.partId === Parts.CHAT_PART && e.visible) {
						this.pendingFocus.clear();
						focus();
					}
				});
			}
		}
	}

	leave(): void {
		this.pendingFocus.clear();
		if (!this.storageService.getBoolean(AgentsModeAuxiliaryBar.SHOWN_ON_ENTER_STORAGE_KEY, StorageScope.WORKSPACE, false)) {
			return;
		}

		this.storageService.remove(AgentsModeAuxiliaryBar.SHOWN_ON_ENTER_STORAGE_KEY, StorageScope.WORKSPACE);
		if (this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
			this.layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
		}
	}

	/**
	 * Gives the secondary side bar, once the window switched, the width it had in the mode, whatever the Chat view did
	 * with it outside. The first time, without one, it takes the layout's default width.
	 */
	applyWidth(): void {
		const current = this.getWidth();
		if (current === undefined) {
			return;
		}
		const width = this.storageService.getNumber(AgentsModeAuxiliaryBar.WIDTH_STORAGE_KEY, StorageScope.PROFILE)
			// The layout's default width of a secondary side bar that was not resized yet
			?? Math.round(Math.min(300, this.layoutService.mainContainerDimension.width / 4));
		if (width !== current) {
			this.layoutService.setSize(Parts.AUXILIARYBAR_PART, { width, height: this.layoutService.getSize(Parts.AUXILIARYBAR_PART).height });
		}
	}

	private getWidth(): number | undefined {
		return this.layoutService.isVisible(Parts.AUXILIARYBAR_PART) && !this.layoutService.isAuxiliaryBarMaximized() ? this.layoutService.getSize(Parts.AUXILIARYBAR_PART).width : undefined;
	}
}
