/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { EditorsOrder } from '../../../../common/editor.js';
import { gettingStartedInputTypeId } from '../../../welcomeGettingStarted/browser/gettingStartedInput.js';

/**
 * Hides an empty editor area when the window enters Agents mode, and shows it again
 * when the window leaves the mode if the mode had hidden it. Opening an editor in the mode
 * shows the editor area again. The editor area is only hidden when another part takes its
 * place (the chat part, the panel or a maximized secondary side bar), so hiding it never makes
 * the layout open the panel; otherwise it is hidden once the chat part shows. Closing the chat
 * part shows the editor area again; the next chat part shown in the mode takes its place again. The Welcome page, which is
 * not for the mode, closes on entering and when the window restores in the mode. The focus the chat part had as the window
 * leaves the mode goes to the editor area, or else to the panel.
 */
export class AgentsModeEditorArea extends Disposable {

	static readonly HIDDEN_ON_ENTER_STORAGE_KEY = 'chat.agentsMode.editorAreaHiddenOnEnter';

	private readonly pendingHide = this._register(new MutableDisposable());

	/** Whether the chat part had focus as the window was about to leave the mode, before leaving hid it. */
	private chatPartFocusedOnLeave = false;

	constructor(
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IStorageService private readonly storageService: IStorageService,
		@IEditorService private readonly editorService: IEditorService,
		@ILifecycleService lifecycleService: ILifecycleService,
	) {
		super();

		// A window that left the mode while it could not run its leaving, such as one that restarts with the mode turned off
		if (!agentsModeService.isActive) {
			this.leaveOnceRestored(lifecycleService).catch(onUnexpectedError);
		}

		if (agentsModeService.isSupported) {
			// Taken before the mode's settings go, which hides the chat part and leaves the focus it had nowhere.
			// Safe without a chat part: the layout then answers that it has no focus.
			this._register(agentsModeService.onWillChange(({ active: entering }) => {
				this.chatPartFocusedOnLeave = !entering && layoutService.hasFocus(Parts.CHAT_PART);
			}));
			this._register(editorService.onDidVisibleEditorsChange(() => this.showIfEditorOpened()));
			// Closing the chat part shows the empty editor area again: the next chat shown takes its place again
			this._register(layoutService.onDidChangePartVisibility(e => {
				if (e.partId === Parts.CHAT_PART && e.visible && agentsModeService.isActive && this.wasHiddenOnEnter()) {
					this.hideIfEmpty();
				}
			}));
			if (agentsModeService.isActive) {
				this.restoreInMode(lifecycleService).catch(onUnexpectedError);
			}
		}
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
	 * Closes the Welcome page the window restored in the mode with, as entering does, and then hides the editor area if
	 * that left it empty.
	 */
	private async restoreInMode(lifecycleService: ILifecycleService): Promise<void> {
		await lifecycleService.when(LifecyclePhase.Restored);
		if (this._store.isDisposed || !this.agentsModeService.isActive) {
			return;
		}
		if (await this.closeWelcomePages() && !this._store.isDisposed) {
			this.hideIfEmpty();
		}
	}

	/**
	 * Closes the Welcome page, which is not for the mode, and then hides the editor area if nothing else is open in it.
	 */
	async enter(): Promise<void> {
		await this.closeWelcomePages();
		this.hideIfEmpty();
	}

	/** Closes the Welcome pages of the main editor area, and returns whether there were any. */
	private async closeWelcomePages(): Promise<boolean> {
		const mainGroups = new Set(this.editorGroupsService.mainPart.groups.map(group => group.id));
		const welcomePages = this.editorService.getEditors(EditorsOrder.SEQUENTIAL).filter(({ editor, groupId }) => editor.typeId === gettingStartedInputTypeId && mainGroups.has(groupId));
		if (!welcomePages.length) {
			return false;
		}
		await this.editorService.closeEditors(welcomePages);
		return true;
	}

	private hideIfEmpty(): void {
		this.pendingHide.clear();
		if (!this.agentsModeService.isActive || !this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow) || !this.isMainEditorAreaEmpty()) {
			return;
		}

		if (this.layoutService.isVisible(Parts.CHAT_PART)) {
			// The chat part takes the editor area's place
			this.layoutService.setEditorHiddenByChat(true);
		} else if (!this.layoutService.isVisible(Parts.PANEL_PART)) {
			// Nothing else would fill the editor area's place and the layout would open the panel: wait for the chat part
			this.pendingHide.value = this.layoutService.onDidChangePartVisibility(e => {
				if (e.partId === Parts.CHAT_PART && e.visible) {
					this.hideIfEmpty();
				}
			});
			return;
		}
		if (this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
			// Unlike the chat part taking its place, hiding it for the panel leaves the focus it had nowhere: it goes to
			// the Chat view in the secondary side bar, or else to the panel taking its place
			const hadFocus = this.layoutService.hasFocus(Parts.EDITOR_PART);
			this.layoutService.setPartHidden(true, Parts.EDITOR_PART);
			if (hadFocus) {
				this.layoutService.focusPart(this.layoutService.isVisible(Parts.AUXILIARYBAR_PART) ? Parts.AUXILIARYBAR_PART : Parts.PANEL_PART);
			}
		}

		// Remembered in the window's storage, so leaving after a restart in the mode shows it again too
		this.storageService.store(AgentsModeEditorArea.HIDDEN_ON_ENTER_STORAGE_KEY, true, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private showIfEditorOpened(): void {
		if (!this.agentsModeService.isActive || !this.wasHiddenOnEnter() || this.isMainEditorAreaEmpty()) {
			return;
		}

		// An editor opened in the main window: show the editor area it opens in, leaving it to the user from now on
		this.pendingHide.clear();
		this.storageService.remove(AgentsModeEditorArea.HIDDEN_ON_ENTER_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
			this.layoutService.setPartHidden(false, Parts.EDITOR_PART);
		}
	}

	private wasHiddenOnEnter(): boolean {
		return this.storageService.getBoolean(AgentsModeEditorArea.HIDDEN_ON_ENTER_STORAGE_KEY, StorageScope.WORKSPACE, false);
	}

	private isMainEditorAreaEmpty(): boolean {
		return this.editorGroupsService.mainPart.groups.every(group => group.isEmpty);
	}

	leave(): void {
		this.pendingHide.clear();
		if (this.wasHiddenOnEnter()) {
			this.storageService.remove(AgentsModeEditorArea.HIDDEN_ON_ENTER_STORAGE_KEY, StorageScope.WORKSPACE);
			if (!this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				this.layoutService.setPartHidden(false, Parts.EDITOR_PART);
			}
		}

		// Once the editor area shows again, as the window entered with it focused
		const chatPartFocused = this.chatPartFocusedOnLeave;
		this.chatPartFocusedOnLeave = false;
		if (chatPartFocused && !this.layoutService.hasFocus(Parts.EDITOR_PART) && !this.layoutService.hasFocus(Parts.PANEL_PART)) {
			if (this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				// The main editor part itself: the layout would focus the editor part that has focus, the chat surface's
				this.editorGroupsService.mainPart.activeGroup.focus();
			} else {
				this.layoutService.focusPart(Parts.PANEL_PART);
			}
		}
	}
}
