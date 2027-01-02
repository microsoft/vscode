/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatCompositeBar.css';
import { IAction } from '../../../../../base/common/actions.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { $, addDisposableGenericMouseDownListener, addDisposableListener, addStandardDisposableListener, DisposableResizeObserver, EventHelper, EventType, getWindow, isMouseEvent } from '../../../../../base/browser/dom.js';
import { IconLabel } from '../../../../../base/browser/ui/iconLabel/iconLabel.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { IKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { autorun, derived, IObservable, IReader, observableValue } from '../../../../../base/common/observable.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { localize } from '../../../../../nls.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ISessionHost, sessionMenuArgs } from '../../../../services/sessions/browser/sessionHost.js';
import { getChatCapabilities, getUntitledSessionTitle, IChat, ISession, isSessionCreated, SessionStatus } from '../../../../services/sessions/common/session.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { IMenuActionOptions } from '../../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { Menus } from '../menus.js';
import { LocalSelectionTransfer } from '../../../../../platform/dnd/browser/dnd.js';
import { DraggedSessionIdentifier, fillSessionChatDragData, fillSessionDataTransfer, fillSessionDragData, isSessionDragFromPaneEdge, onDidEndSessionChatDrag } from '../dnd.js';
import { applyDragImage } from '../../../../../base/browser/ui/dnd/dnd.js';
import { applySessionBarThemeColors } from './sessionBarStyles.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { SessionStatusIcon } from '../sessionStatusIcon.js';
import { getSessionConversationStatusAriaLabel } from '../sessionConversationGroups.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { createSessionActionViewItemProvider } from '../sessionActionViewItem.js';
import { AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID, CLOSE_CHAT_COMMAND_ID, CLOSE_SESSION_COMMAND_ID } from '../../common/sessionCommands.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { HoverStyle } from '../../../../../base/browser/ui/hover/hover.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { ChatLiveResponseStats } from '../../../chat/browser/widget/chatLiveResponseStats.js';
import { ChatResponseStats } from '../../../chat/common/constants.js';

export function getSessionChatAncestors(session: ISession, chat: IChat | undefined, reader: IReader): readonly string[] {
	const ancestors: string[] = [];
	const mainChat = session.mainChat.read(reader);
	const fallback = getUntitledSessionTitle(session.isQuickChat?.read(reader) ?? false);
	if (chat && !isEqual(chat.resource, mainChat.resource)) {
		const chats = session.chats.read(reader);
		const visited = new Set([chat.resource.toString()]);
		let parentResource = chat.origin?.parentChat;
		while (parentResource && !isEqual(parentResource, mainChat.resource) && !visited.has(parentResource.toString())) {
			visited.add(parentResource.toString());
			const parent = chats.find(candidate => isEqual(candidate.resource, parentResource));
			if (!parent) {
				break;
			}
			ancestors.unshift(parent.title.read(reader) || fallback);
			parentResource = parent.origin?.parentChat;
		}
		ancestors.unshift(session.title.read(reader) || fallback);
	}
	return ancestors;
}

export interface ISessionHeaderBarContext {
	readonly session: ISession;
	/** Whether the header is of a pane that shows one chat of its session apart from its slot, such as a detached pane. */
	readonly isDetached?: boolean;
	readonly chat: IObservable<IChat | undefined>;
	readonly actionsTargetChat?: boolean;
	readonly showParentContext?: boolean;
	readonly activateChatGroup?: () => void;
	readonly closeSession?: () => void;
	/** Whether the session is a new session not created yet, such as of a composer: the header shows it, titled as new, without a status. */
	readonly isDraft?: boolean;
}

/** The close actions of a session header's toolbar, which come after its More Actions, last. */
const SESSION_TOOLBAR_CLOSE_COMMAND_IDS: ReadonlySet<string> = new Set([CLOSE_CHAT_COMMAND_ID, CLOSE_SESSION_COMMAND_ID, AGENTS_CHAT_PART_CLOSE_CHAT_COMMAND_ID]);

export function getSessionToolbarSecondaryActionsPosition(primaryActions: readonly IAction[]): number {
	const closeActionIndex = primaryActions.findIndex(action => SESSION_TOOLBAR_CLOSE_COMMAND_IDS.has(action.id));
	return closeActionIndex === -1 ? primaryActions.length : closeActionIndex;
}

/**
 * Shared rendering primitive for session and chat headers. Its public hosts
 * provide the appropriate context through {@link setContext}.
 */
export class SessionHeaderBar extends Disposable {

	private readonly _container: HTMLElement;
	private readonly _iconEl: HTMLElement;
	private readonly _titleEl: HTMLElement;
	private readonly _titleTextEl: HTMLElement;
	private readonly _titleLabel: IconLabel;
	private _titlePath = '';
	private readonly _remoteEl: HTMLElement;
	private _remoteHoverContent: string | undefined;
	private readonly _toolbar: MenuWorkbenchToolBar;
	private readonly _titleActionsEl: HTMLElement;

	private readonly _sessionDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly _editingDisposables = this._register(new MutableDisposable<DisposableStore>());
	private _renameInput: HTMLInputElement | undefined;
	private _session: ISession | undefined;
	private _isDetached = false;
	private readonly _activeChatObservable = observableValue<IObservable<IChat | undefined> | undefined>(this, undefined);
	private _actionsTargetChat = false;
	private _showParentContext = false;
	private _activateChatGroup: (() => void) | undefined;
	private _closeSession: (() => void) | undefined;
	private _activeChat: IChat | undefined;
	/** Whether its title drags the editor that shows the chat; see {@link setDragsEditor}. */
	private _dragsEditor = false;
	private readonly _menuActionArgs: unknown[] = [];
	/** The options of the actions of its toolbar's menu, {@link Menus.SessionBarToolbar}: their commands run with its session and chat. */
	readonly menuActionOptions: IMenuActionOptions = { args: this._menuActionArgs };
	private _sessionIsCreated = false;
	private _isDraft = false;
	private _requestedVisible = true;

	// dragstart's own target is always the draggable container, so this tracks the
	// preceding pointerdown's target to know where the gesture actually began.
	private _lastPointerDownTarget: Node | undefined;
	private _dragFromPaneEdge = false;

	private readonly _onDidChangeVisibility = this._register(new Emitter<boolean>());
	readonly onDidChangeVisibility: Event<boolean> = this._onDidChangeVisibility.event;

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	readonly onDidChangeHeight: Event<void> = this._onDidChangeHeight.event;

	private _visible = false;
	private _height = 0;

	private readonly _sessionTransfer = LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>();

	private readonly _statusIcon: SessionStatusIcon;
	private readonly _workingProgressEl: HTMLElement;
	private readonly _showsWorkingProgress = observableValue<boolean>(this, false);

	get element(): HTMLElement {
		return this._container;
	}

	/** The title of the session, which can stand for the session's chat, such as to drag it. */
	get titleElement(): HTMLElement {
		return this._titleEl;
	}

	get visible(): boolean {
		return this._visible;
	}

	get height(): number {
		this._height = this._visible ? this._container.offsetHeight : 0;
		return this._height;
	}

	constructor(
		resizeObserverCtor: typeof ResizeObserver | undefined,
		@IThemeService private readonly _themeService: IThemeService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextMenuService private readonly _contextMenuService: IContextMenuService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService hoverService: IHoverService,
		@ISessionHost private readonly _sessionHost: ISessionHost,
		@IChatService chatService: IChatService,
	) {
		super();

		this._container = $('.chat-composite-bar.session-header-bar');
		this._container.setAttribute('role', 'group');

		// Header: a status icon column alongside the title and actions.
		const header = $('.chat-composite-bar-header');
		this._container.appendChild(header);

		this._iconEl = $('.chat-composite-bar-session-icon');
		header.appendChild(this._iconEl);
		this._statusIcon = this._register(instantiationService.createInstance(SessionStatusIcon, this._iconEl));

		// Remote-host affordance: a session whose agent executes on a remote host
		// (WSL/SSH/tunnel/...) says so next to its title, mirroring the remote
		// grouping icon the sessions list uses for the same fact. The span itself
		// carries the accessible name; only the decorative glyph hides from
		// assistive technology, and the hover opens from the keyboard too.
		this._remoteEl = $('span.chat-composite-bar-session-remote');
		this._remoteEl.tabIndex = 0;
		const remoteGlyph = renderIcon(Codicon.remote);
		remoteGlyph.setAttribute('aria-hidden', 'true');
		this._remoteEl.appendChild(remoteGlyph);
		header.appendChild(this._remoteEl);
		this._register(hoverService.setupDelayedHover(this._remoteEl, () => ({
			content: this._remoteHoverContent ?? '',
			style: HoverStyle.Pointer,
		}), { setupKeyboardEvents: true }));
		// Renaming a remote host keeps the session object, so the label is only
		// fresh if the badge re-reads the provider when providers change.
		this._register(this._sessionsProvidersService.onDidChangeProviders(() => this._updateRemoteBadge(this._session)));

		const main = $('.chat-composite-bar-header-main');
		header.appendChild(main);

		const titleRow = $('.chat-composite-bar-title-row');
		main.appendChild(titleRow);

		// The title shares its baseline with what follows it.
		const titleLine = $('.chat-composite-bar-title-line');
		titleRow.appendChild(titleLine);

		this._titleEl = $('.chat-composite-bar-session-title');
		titleLine.appendChild(this._titleEl);

		this._titleTextEl = $('span.chat-composite-bar-session-title-text');
		this._titleEl.appendChild(this._titleTextEl);
		this._titleLabel = this._register(new IconLabel(this._titleTextEl));
		this._register(hoverService.setupDelayedHover(this._titleEl, () => ({ content: this._titlePath, style: HoverStyle.Pointer })));

		// Click the title to start an inline rename. Click is preferred over
		// mousedown so that initiating a drag from the title doesn't also
		// flip into edit mode.
		this._register(addDisposableListener(this._titleEl, EventType.CLICK, () => {
			this.startTitleEditing();
		}));
		this._register(addDisposableListener(this._titleEl, EventType.AUXCLICK, e => {
			if (e.button !== 1 || !this._closeSession || this._renameInput?.contains(e.target as Node)) {
				return;
			}
			EventHelper.stop(e, true);
			this._closeSession();
		}));

		// The running response's stats of the chat, right after its title.
		const lastResponse = derived(this, reader => {
			const resource = this._activeChatObservable.read(reader)?.read(reader)?.resource;
			const chatModel = resource && [...chatService.chatModels.read(reader)].find(model => isEqual(model.sessionResource, resource));
			return chatModel?.lastRequestObs.read(reader)?.response;
		});
		const liveResponseStats = this._register(instantiationService.createInstance(ChatLiveResponseStats, ChatResponseStats.Title, lastResponse));
		titleLine.appendChild(liveResponseStats.element);

		const titleActions = $('.chat-composite-bar-title-actions');
		titleRow.appendChild(titleActions);
		this._titleActionsEl = titleActions;

		this._workingProgressEl = $('span.chat-composite-bar-working-progress', { role: 'img' });
		this._workingProgressEl.classList.add(...ThemeIcon.asClassNameArray(ThemeIcon.modify(Codicon.loading, 'spin')));
		this._workingProgressEl.style.display = 'none';
		titleActions.appendChild(this._workingProgressEl);

		const toolbarContainer = $('.chat-composite-bar-toolbar');
		titleActions.appendChild(toolbarContainer);
		this._toolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, toolbarContainer, Menus.SessionBarToolbar, {
			hiddenItemStrategy: HiddenItemStrategy.Ignore,
			menuOptions: this.menuActionOptions,
			getSecondaryActionsPosition: getSessionToolbarSecondaryActionsPosition,
			highlightToggledItems: true,
			actionViewItemProvider: createSessionActionViewItemProvider(instantiationService, configurationService),
		}));

		const heightObserver = this._register(new DisposableResizeObserver('SessionHeaderBar.height', entries => {
			const entry = entries.find(entry => entry.target === this._container);
			if (!entry || this._store.isDisposed) {
				return;
			}
			// Match offsetHeight's integer border box, including when an ancestor is hidden.
			const height = this._visible ? Math.round(entry.borderBoxSize[0]?.blockSize ?? this._container.offsetHeight) : 0;
			if (this._height !== height) {
				this._height = height;
				this._onDidChangeHeight.fire();
			}
		}, getWindow(this._container), { resizeObserverCtor }));
		this._register(heightObserver.observe(this._container, { box: 'border-box' }));

		this._applyVisibility(false);
		this._updateStyles();
		this._register(this._themeService.onDidColorThemeChange(() => this._updateStyles()));

		this._registerDragSource();
		this._registerContextMenu();
	}

	private _registerContextMenu(): void {
		this._register(addDisposableListener(this._container, EventType.CONTEXT_MENU, (e: MouseEvent) => {
			this._activateChatGroup?.();
			const session = this._session;
			if (!session) {
				return;
			}

			let anchor: HTMLElement | StandardMouseEvent = this._container;
			if (isMouseEvent(e)) {
				anchor = new StandardMouseEvent(getWindow(this._container), e);
			}

			e.preventDefault();
			e.stopPropagation();
			this._contextMenuService.showContextMenu({
				menuId: Menus.SessionHeaderContext,
				menuActionOptions: this.menuActionOptions,
				getAnchor: () => anchor,
				contextKeyService: this._contextKeyService,
			});
		}));
	}

	private _registerDragSource(): void {
		this._container.draggable = true;

		this._register(addDisposableGenericMouseDownListener(this._container, (e: MouseEvent) => {
			this._dragFromPaneEdge = isSessionDragFromPaneEdge(this._container, e);
			this._activateChatGroup?.();
			this._lastPointerDownTarget = (e.target as Node | null) ?? undefined;
		}));

		this._register(addDisposableListener(this._container, EventType.DRAG_START, (e: DragEvent) => {
			const session = this._session;
			if (this._dragFromPaneEdge || (!this._dragsEditor && (!session || !e.dataTransfer))) {
				e.preventDefault();
				return;
			}

			// Don't swallow a click on the toolbar into a session drag.
			const target = this._lastPointerDownTarget;
			if (target && this._titleActionsEl.contains(target)) {
				e.preventDefault();
				return;
			}

			// Don't initiate a drag while the title is being renamed.
			if (this._renameInput) {
				e.preventDefault();
				return;
			}

			// The header drags the editor that shows the chat, as the editor's drag handle, which fills the drag: it only adds
			// the session and its chat, on the drag's own data, so that the editor's drag stays as it is and the chat can
			// also drop where chats do, such as into the main window's grid.
			if (this._dragsEditor) {
				// Not of a draft, which drops nowhere as a session: only its editor drags
				if (session && !this._isDraft) {
					fillSessionDataTransfer(e, session);
					if (this._activeChat) {
						fillSessionChatDragData(e, session.sessionId, this._activeChat.resource);
					}
				}
				return;
			}

			if (!session || !e.dataTransfer) {
				return;
			}
			if (this._actionsTargetChat) {
				const chat = this._activeChat;
				if (!chat) {
					e.preventDefault();
					return;
				}
				fillSessionChatDragData(e, session.sessionId, chat.resource, this._isDetached);
			} else {
				fillSessionDragData(e, session);
			}
			e.dataTransfer.effectAllowed = 'move';

			applyDragImage(e, this._container, this._titlePath);
			e.stopPropagation();
		}));

		this._register(addDisposableListener(this._container, EventType.DRAG_END, (e: DragEvent) => {
			this._sessionTransfer.clearData(DraggedSessionIdentifier.prototype);

			// The header's own drag, of its session or of its chat, can open it in a window of its own
			if (e.target === this._container && this._session && !this._dragsEditor) {
				onDidEndSessionChatDrag(e, this._container, this._session, this._actionsTargetChat ? this._activeChat?.resource : undefined, this._titlePath);
			}
		}));
	}

	/**
	 * Lets it drag the editor that shows the chat, as the drag handle of that editor, such as in a chat window,
	 * rather than the header dragging the session: the header then only adds the session and its chat to the drag.
	 */
	setDragsEditor(dragsEditor: boolean): void {
		this._dragsEditor = dragsEditor;
		this._container.draggable = !dragsEditor;
	}

	setContext(context: ISessionHeaderBarContext | undefined): void {
		const session = context?.session;
		const activeChat = context?.chat;
		const actionsTargetChat = context?.actionsTargetChat ?? false;
		const showParentContext = context?.showParentContext ?? false;
		const activateChatGroup = context?.activateChatGroup;
		const closeSession = context?.closeSession;
		const isDetached = context?.isDetached ?? false;
		const isDraft = context?.isDraft ?? false;
		if (this._session === session
			&& this._isDraft === isDraft
			&& this._isDetached === isDetached
			&& this._activeChatObservable.get() === activeChat
			&& this._actionsTargetChat === actionsTargetChat
			&& this._showParentContext === showParentContext
			&& this._activateChatGroup === activateChatGroup
			&& this._closeSession === closeSession) {
			return;
		}
		// Cancel any in-flight rename when switching sessions.
		this._cancelTitleEditing();
		this._session = session;
		this._isDetached = isDetached;
		this._activeChatObservable.set(activeChat, undefined);
		this._actionsTargetChat = actionsTargetChat;
		this._showParentContext = showParentContext;
		this._activateChatGroup = activateChatGroup;
		this._closeSession = closeSession;
		this._isDraft = isDraft;
		this._iconEl.style.display = isDraft ? 'none' : '';
		this._activeChat = undefined;
		this._menuActionArgs.splice(0, this._menuActionArgs.length, ...(session ? sessionMenuArgs(session, undefined, this._sessionHost) : []));
		this._toolbar.context = session;
		this._statusIcon.reset();
		this._updateRemoteBadge(session);

		const store = new DisposableStore();
		this._sessionDisposables.value = store;

		if (!session || !activeChat) {
			this._titleLabel.setLabel('', '');
			this._titleEl.classList.remove('has-description');
			this._titlePath = '';
			this._container.removeAttribute('aria-label');
			this._sessionIsCreated = false;
			this._updateVisibility();
			return;
		}

		store.add(autorun(reader => {
			this._updateHeader(session, activeChat, reader);
		}));

		store.add(autorun(reader => {
			this._sessionIsCreated = isSessionCreated(session, reader);
			this._updateVisibility();
		}));
	}

	/** Whether the header shows that the chat is working, spinning at its end, as the tab of a chat editor does. */
	setShowsWorkingProgress(shows: boolean): void {
		this._showsWorkingProgress.set(shows, undefined);
	}

	setVisible(visible: boolean): void {
		if (this._requestedVisible === visible) {
			return;
		}
		this._requestedVisible = visible;
		this._updateVisibility();
	}

	private _updateVisibility(): void {
		this._applyVisibility((this._sessionIsCreated || this._isDraft) && this._requestedVisible);
	}

	/**
	 * Shows the remote-host icon when the session's agent executes somewhere
	 * other than this machine; the icon's hover names the environment.
	 */
	private _updateRemoteBadge(session: ISession | undefined): void {
		const label = session && session.environment !== 'local'
			? this._sessionsProvidersService.getProvider(session.providerId)?.environment?.label
			: undefined;
		this._remoteHoverContent = label
			? localize('sessionHeaderBar.remoteHover', "This session's agent runs on {0}. Commands and file paths use that machine's operating system and native path syntax.", label)
			: undefined;
		if (label) {
			this._remoteEl.setAttribute('aria-label', localize('sessionHeaderBar.remoteAria', "Runs on {0}", label));
		} else {
			this._remoteEl.removeAttribute('aria-label');
		}
		this._remoteEl.style.display = label ? '' : 'none';
	}

	private _updateHeader(
		session: ISession,
		activeChatObservable: IObservable<IChat | undefined>,
		reader: IReader,
	): void {
		// An empty header must not inherit activity or unread state from other chats.
		const activeChat = activeChatObservable.read(reader);
		const status = activeChat?.status.read(reader) ?? SessionStatus.Untitled;
		const isRead = activeChat?.isRead.read(reader) ?? true;
		const isArchived = session.isArchived.read(reader);
		this._statusIcon.setStatus(status, isRead, isArchived);
		const working = status === SessionStatus.InProgress && this._showsWorkingProgress.read(reader);
		this._workingProgressEl.style.display = working ? '' : 'none';
		if (working) {
			this._workingProgressEl.setAttribute('aria-label', getSessionConversationStatusAriaLabel(status));
		}

		// A draft is titled as new, whatever its chat is titled yet
		if (!activeChat || this._isDraft) {
			this._activeChat = undefined;
			this._updateTitle(session, undefined, this._getUntitledTitle(reader), reader);
			this._titleEl.classList.remove('editable');
			return;
		}
		this._menuActionArgs.splice(0, this._menuActionArgs.length, ...sessionMenuArgs(session, this._actionsTargetChat ? activeChat : undefined, this._sessionHost));
		if (this._activeChat?.resource.toString() !== activeChat.resource.toString()) {
			this._cancelTitleEditing();
			this._activeChat = activeChat;
		}
		const title = activeChat.status.read(reader) === SessionStatus.Untitled
			? this._getUntitledTitle(reader)
			: activeChat.title.read(reader) || this._getUntitledTitle(reader);
		this._titleEl.classList.toggle('editable', this._isTitleEditable(reader));
		this._updateTitle(session, activeChat, title, reader);
	}

	private _updateTitle(session: ISession, chat: IChat | undefined, title: string, reader: IReader): void {
		const ancestors = getSessionChatAncestors(session, chat, reader);
		const description = this._isDetached || this._showParentContext ? ancestors.join(' / ') : '';
		this._titleLabel.setLabel(title, description);
		this._titleEl.classList.toggle('has-description', description.length > 0);
		this._titlePath = [...ancestors, title].join(' / ');
		this._container.setAttribute('aria-label', localize('chatHeaderLabel', "Chat: {0}", this._titlePath));
	}

	private _getUntitledTitle(reader?: IReader): string {
		return getUntitledSessionTitle(this._session?.isQuickChat?.read(reader) ?? false);
	}

	private _applyVisibility(visible: boolean): void {
		const wasVisible = this._visible;
		this._visible = visible;
		this._container.style.display = this._visible ? '' : 'none';
		if (wasVisible !== this._visible) {
			this._onDidChangeVisibility.fire(this._visible);
		}
	}

	private _updateStyles(): void {
		applySessionBarThemeColors(this._container, this._themeService.getColorTheme());
	}

	/**
	 * The title is editable when the active chat supports renaming.
	 */
	private _isTitleEditable(reader?: IReader): boolean {
		return !!this._session
			&& !!this._activeChat
			&& this._activeChat.status.read(reader) !== SessionStatus.Untitled
			&& getChatCapabilities(this._activeChat, this._session, reader).canRename;
	}

	/**
	 * Starts an inline rename of the active chat title. Returns `false` when the
	 * header cannot host it — the header is hidden (e.g. while the single-group
	 * chat tabs row replaces it) or the active chat cannot be renamed — so callers
	 * can fall back to another rename affordance.
	 */
	startTitleEditing(): boolean {
		if (!this._visible || !this._isTitleEditable()) {
			return false;
		}
		if (this._renameInput) {
			this._renameInput.focus();
			this._renameInput.select();
			return true;
		}
		this._startTitleEditing();
		return true;
	}

	/**
	 * Replace the rendered title text with an `<input>` containing the active chat
	 * title (pre-selected). Enter commits via {@link ISessionsManagementService.renameChat},
	 * Escape or blur cancels.
	 */
	private _startTitleEditing(): void {
		const session = this._session;
		const activeChat = this._activeChat;
		if (!session || !activeChat || this._renameInput) {
			return;
		}

		const initialTitle = activeChat.title.get();
		// When the stored title is empty the header shows a localized fallback.
		// Reflect that as a placeholder rather than seeding the input with it, so
		// the user neither sees a blank field nor accidentally commits the fallback.
		const fallbackTitle = this._getUntitledTitle();

		const input = document.createElement('input');
		input.type = 'text';
		input.className = 'chat-composite-bar-session-title-input';
		input.value = initialTitle;
		input.placeholder = fallbackTitle;
		input.setAttribute('aria-label', localize('renameChat.aria', "Rename chat"));
		input.spellcheck = false;

		this._titleTextEl.style.display = 'none';
		this._titleEl.appendChild(input);
		this._titleEl.classList.add('editing');
		this._renameInput = input;

		input.focus();
		input.select();

		const store = new DisposableStore();
		this._editingDisposables.value = store;

		let finished = false;
		const finish = (commit: boolean) => {
			if (finished) {
				return;
			}
			finished = true;
			const newTitle = input.value.trim();
			this._endTitleEditing();
			if (commit && newTitle && newTitle !== initialTitle) {
				this._sessionsManagementService
					.renameChat(session, activeChat.resource, newTitle)
					.catch(onUnexpectedError);
			}
		};

		store.add(addStandardDisposableListener(input, EventType.KEY_DOWN, (e: IKeyboardEvent) => {
			if (e.equals(KeyCode.Enter)) {
				e.preventDefault();
				e.stopPropagation();
				finish(true);
			} else if (e.equals(KeyCode.Escape)) {
				e.preventDefault();
				e.stopPropagation();
				finish(false);
			}
			// Other keys must bubble: clipboard and editing shortcuts (paste, copy,
			// select all, undo) are workbench keybindings for plain inputs.
		}));

		store.add(addDisposableListener(input, EventType.BLUR, () => {
			finish(false);
		}));

		// Swallow click/pointerdown on the input so the title's click handler
		// doesn't try to re-enter editing mode. Use the generic mousedown
		// helper which routes through `pointerdown` on iOS where mouse events
		// don't fire.
		store.add(addDisposableGenericMouseDownListener(input, e => e.stopPropagation()));
		store.add(addDisposableListener(input, EventType.CLICK, e => e.stopPropagation()));
	}

	private _cancelTitleEditing(): void {
		if (!this._renameInput) {
			return;
		}
		this._endTitleEditing();
	}

	private _endTitleEditing(): void {
		if (this._renameInput) {
			this._renameInput.remove();
			this._renameInput = undefined;
		}
		this._titleTextEl.style.display = '';
		this._titleEl.classList.remove('editing');
		this._editingDisposables.clear();
	}
}

/**
 * A lightweight toolbar that renders only the {@link Menus.SessionBarToolbar} menu
 * using the same `.chat-composite-bar-toolbar` styling. Unlike the full
 * {@link SessionHeaderBar}, this toolbar is absolutely positioned at the top-right of
 * the session view and does not allocate any vertical space.
 *
 * Its blank area also serves as the drag source for drafts and the empty composer.
 */
export class SessionViewFloatingToolbar extends Disposable {

	private readonly _container: HTMLElement;
	private readonly _toolbar: MenuWorkbenchToolBar;
	private readonly _toolbarContainer: HTMLElement;
	private readonly _globalToolbarContainer: HTMLElement;
	private _session: ISession | undefined;
	private readonly _sessionDisposables = this._register(new MutableDisposable<DisposableStore>());

	get element(): HTMLElement {
		return this._container;
	}

	private readonly _menuActionArgs: unknown[] = [];

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@ISessionHost private readonly _sessionHost: ISessionHost,
	) {
		super();

		this._container = $('.chat-composite-bar.chat-composite-bar-toolbar-floating');
		this._container.draggable = true;
		this._container.setAttribute('role', 'group');
		this._container.setAttribute('aria-label', localize('newSessionDragArea', "New Session"));
		const toolbar = this._toolbarContainer = $('.chat-composite-bar-toolbar');
		toolbar.style.display = 'none';
		this._container.appendChild(toolbar);

		this._toolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, toolbar, Menus.SessionBarToolbar, {
			hiddenItemStrategy: HiddenItemStrategy.Ignore,
			menuOptions: { args: this._menuActionArgs },
			getSecondaryActionsPosition: getSessionToolbarSecondaryActionsPosition,
			highlightToggledItems: true,
			actionViewItemProvider: createSessionActionViewItemProvider(instantiationService, configurationService),
		}));
		const globalToolbar = this._globalToolbarContainer = $('.chat-composite-bar-toolbar');
		this._container.appendChild(globalToolbar);
		this._register(instantiationService.createInstance(MenuWorkbenchToolBar, globalToolbar, Menus.NewSessionGlobalToolbar, {
			hiddenItemStrategy: HiddenItemStrategy.NoHide,
			highlightToggledItems: true,
		}));

		let canDrag = false;
		this._register(addDisposableGenericMouseDownListener(this._container, e => {
			canDrag = !toolbar.contains(e.target as Node | null) && !globalToolbar.contains(e.target as Node | null) && !isSessionDragFromPaneEdge(this._container, e);
		}));
		this._register(addDisposableListener(this._container, EventType.DRAG_START, (e: DragEvent) => {
			if (!canDrag || !e.dataTransfer || isSessionCreated(this._session)) {
				e.preventDefault();
				return;
			}
			fillSessionDragData(e, this._session);
			e.dataTransfer.effectAllowed = 'move';
			applyDragImage(e, this._container, getUntitledSessionTitle(this._session?.isQuickChat?.get() ?? false));
			e.stopPropagation();
		}));
		this._register(addDisposableListener(this._container, EventType.DRAG_END, () => {
			LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>().clearData(DraggedSessionIdentifier.prototype);
		}));
	}

	setSession(session: ISession | undefined): void {
		if (this._session === session) {
			return;
		}
		this._session = session;
		this._toolbar.context = session;
		this._menuActionArgs.splice(0, this._menuActionArgs.length, ...(session ? sessionMenuArgs(session, undefined, this._sessionHost) : []));
		this._toolbarContainer.style.display = session ? '' : 'none';
		this._globalToolbarContainer.style.display = session ? 'none' : '';

		const store = new DisposableStore();
		this._sessionDisposables.value = store;

		if (!session) {
			this._setVisible(true);
			return;
		}

		store.add(autorun(reader => {
			this._setVisible(!isSessionCreated(session, reader));
		}));
	}

	private _setVisible(visible: boolean): void {
		this._container.style.display = visible ? '' : 'none';
	}
}
