/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IActionViewItem } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { IDropdownMenuActionViewItemOptions } from '../../../../../base/browser/ui/dropdown/dropdownActionViewItem.js';
import { IAction } from '../../../../../base/common/actions.js';
import { IListStyles } from '../../../../../base/browser/ui/list/listWidget.js';
import { URI } from '../../../../../base/common/uri.js';
import { derived, IObservable, observableFromEvent } from '../../../../../base/common/observable.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { SessionWorkspacesEnabledContext } from '../../common/contextkeys.js';
import { IStyleOverride } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceContextService, WorkbenchMode } from '../../../../../platform/workspace/common/workspace.js';
import { IAgentSession } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { IChatViewSessionsList, IChatViewSessionsListControl, IChatViewSessionsListProvider } from '../../../chat/browser/widgetHosts/viewPane/chatViewSessionsList.js';
import { ISessionsViewGroupings, SessionsView } from '../views/sessionsView.js';
import { CHAT_VIEW_AGENTS_MODE_SESSIONS_GROUPINGS, CHAT_VIEW_ALL_SESSIONS_GROUPINGS, CHAT_VIEW_SESSIONS_GROUPINGS, createEditorWindowSessionsScope, createEditorWindowSessionsView } from './editorWindowSessionsList.js';
import { ChatViewId } from '../../../chat/browser/chat.js';
import { ACTION_ID_NEW_CHAT } from '../../../chat/browser/actions/chatActions.js';
import { NEW_CHAT_ICON_VARIANTS } from '../../../chat/browser/actions/chatNewActions.js';
import { localize } from '../../../../../nls.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ChatViewSessionsListHelpHint } from '../chatView/chatViewSessionsListAccessibilityHelp.js';
import { MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { NewSplitButtonActionViewItem } from '../newSplitButton/newSplitButtonActionViewItem.js';
import { Menus } from '../menus.js';

/** The shared sessions list of an editor window, embedded in the Chat view, as the Chat view acts on it. */
export class ChatViewSessionsListControl implements IChatViewSessionsListControl {

	constructor(
		private readonly _view: SessionsView,
		private readonly _helpHint: IDisposable | undefined,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) { }

	setVisible(visible: boolean): void { this._view.setVisible(visible); }
	layout(height: number, width: number): void {
		this._view.orthogonalSize = width;
		this._view.layout(height);
	}
	focus(): void { this._view.focus(); }
	scrollToTop(): void { this._view.focus(); }
	refresh(): void { this._view.sessionsControl?.refresh(); }
	async update(): Promise<boolean> {
		this._view.sessionsControl?.update();
		return true;
	}
	/** Reveals the session of `resource`, which the Chat view gives as the chat it shows, such as a peer chat of a session. */
	reveal(resource: URI): boolean {
		const sessionResource = this._sessionsManagementService.getSessionForChatResource(resource)?.session.resource ?? resource;
		return this._view.sessionsControl?.reveal(sessionResource) ?? false;
	}
	clearFocus(): void { this._view.sessionsControl?.clearFocus(); }
	hasFocusOrSelection(): boolean { return this._view.sessionsControl?.hasFocusOrSelection() ?? false; }
	/** The sessions of the Chat view's own list that have focus: none of those here. */
	getFocus(): IAgentSession[] { return []; }
	openFind(): void { this._view.openFind(); }
	getEmptySpaceContextMenuActions(): IAction[] { return this._view.sessionsControl?.getEmptySpaceContextMenuActions() ?? []; }
	/**
	 * The New menu, the sessions header's while the title shows the list's actions, else the Chat view's New Chat menu, shows
	 * as the "New" split button, which runs New Chat and shows its keybinding, only in a title that fits it by the width it
	 * needs; other titles, which would cover or clip it, show it as the stock split button.
	 */
	createActionViewItem(action: IAction, options: IDropdownMenuActionViewItemOptions | undefined, titleFitsWidths: boolean): IActionViewItem | undefined {
		if (titleFitsWidths && action instanceof SubmenuItemAction && (action.item.submenu === Menus.SidebarSessionsNew || action.item.submenu === MenuId.ChatNewMenu)) {
			const newChat = action.actions.find(action => action instanceof MenuItemAction && (action.id === ACTION_ID_NEW_CHAT || NEW_CHAT_ICON_VARIANTS.some(variant => action.id === ACTION_ID_NEW_CHAT + variant.idSuffix)));
			if (newChat instanceof MenuItemAction) {
				return this._instantiationService.createInstance(NewSplitButtonActionViewItem, action, newChat, options, { keybindingActionId: ACTION_ID_NEW_CHAT });
			}
		}
		return this._view.createActionViewItem(action, options);
	}
	dispose(): void {
		this._helpHint?.dispose();
		this._view.dispose();
	}
}

/**
 * Gives the Chat view the sessions of the Agents window as its sessions list. Its sessions open where the window presents them:
 * in the Chat view, or in the chat part while the Chat view shows only the sessions. The Chat view keeps its own chat input, for
 * new chats and the chats it shows.
 */
export class ChatViewSessionsListProvider implements IChatViewSessionsListProvider {

	/**
	 * The groupings the list offers, with Inbox, and also by workspace while the window is in the Agents mode, or while the list
	 * shows every session with workspaces and Chat enabled, following them. A grouping that is no longer offered shows the
	 * default meanwhile, keeping the chosen one stored.
	 */
	readonly groupings: IObservable<ISessionsViewGroupings>;

	private readonly _scoped: IObservable<boolean>;

	constructor(
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		this._scoped = createEditorWindowSessionsScope(this, workspaceContextService);
		const agentsMode = observableFromEvent(this, workspaceContextService.onDidChangeWorkbenchMode, () => workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents);
		const workspacesEnabled = observableContextKey<boolean>(SessionWorkspacesEnabledContext.key, contextKeyService);
		const chatEnabled = observableContextKey<boolean>(ChatContextKeys.enabled.key, contextKeyService);
		this.groupings = derived(this, reader => {
			if (agentsMode.read(reader)) {
				return CHAT_VIEW_AGENTS_MODE_SESSIONS_GROUPINGS;
			}
			return !this._scoped.read(reader) && !!workspacesEnabled.read(reader) && !!chatEnabled.read(reader) ? CHAT_VIEW_ALL_SESSIONS_GROUPINGS : CHAT_VIEW_SESSIONS_GROUPINGS;
		});
	}

	create(container: HTMLElement, instantiationService: IInstantiationService, _options: { readonly overrideStyles: IStyleOverride<IListStyles> }): IChatViewSessionsList {
		// The Sessions view of an editor window, as the Agents viewlet shows it, with the actions of its header in the title of the
		// Chat view: embedded in the Chat view, whose id it takes, and found by the actions of the list through the locator it registers with.
		// It offers Inbox, which it remembers apart from the Agents window
		const view = instantiationService.createInstance(createEditorWindowSessionsView(this._scoped, this.groupings, 'title', true), {
			id: ChatViewId,
			title: localize('chatViewSessions.title', "Sessions"),
			expanded: true,
		});
		view.headerVisible = false;
		view.render();
		container.appendChild(view.element);
		view.setVisible(true);
		// How to open the list's accessibility help, which screen readers tell in the list
		const sessionsList = view.sessionsControl;
		const helpHint = sessionsList && instantiationService.createInstance(ChatViewSessionsListHelpHint, sessionsList);
		return {
			control: instantiationService.createInstance(ChatViewSessionsListControl, view, helpHint),
			hasHeader: true,
		};
	}
}
