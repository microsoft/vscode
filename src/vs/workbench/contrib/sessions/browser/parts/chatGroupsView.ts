/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatGroupsView.css';
import { $, getWindow, isAncestorOfActiveElement, size } from '../../../../../base/browser/dom.js';
import { Color } from '../../../../../base/common/color.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, ISettableObservable, ITransaction, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { Direction, ISerializedGrid, IViewDeserializer, SerializableGrid, Sizing } from '../../../../../base/browser/ui/grid/grid.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { LocalSelectionTransfer } from '../../../../../platform/dnd/browser/dnd.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { contrastBorder } from '../../../../../platform/theme/common/colorRegistry.js';
import { IThemeService, Themable } from '../../../../../platform/theme/common/themeService.js';
import { agentsPanelBorder } from '../../common/theme.js';
import { ChatOriginKind, IChat, ISession, isSessionCreated } from '../../../../services/sessions/common/session.js';
import { ISessionsService } from '../sessionsService.js';
import { IChatHostOpenerService } from '../../../../services/sessions/browser/chatHostOpener.js';
import { getWindowHost, ISessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import { ISelectNoWorkspaceOptions, ISelectWorkspaceOptions, WorkspaceSelectionResult } from '../../../../services/sessions/common/workspaceSelection.js';
import { AbstractChatView, IChatViewOptions, ISessionViewHostOptions } from './chatView.js';
import { ChatGroupView, IChatGroupContext } from './chatGroupView.js';
import { ChatDropZone, ChatGroupDropTarget, IChatGroupDropTargetDelegate } from './chatGroupDropTarget.js';
import { DraggedSessionIdentifier, getSessionChatDragData, IDraggedSessionChat, isSessionChatDrag, isSessionChatDragOf, SessionsDataTransfers } from '../dnd.js';
import { SESSIONS_CHAT_TABS_DEFAULT, SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode } from '../../common/sessionConfig.js';
import { getGridBottomCornerViews, getGridEdgeInsets, NO_GRID_EDGE_INSETS, updateGridGapSashes } from '../../../../browser/parts/partGrid/partGridGap.js';
import { ISessionPaneContent } from '../../../../services/sessions/common/sessionPane.js';
import { updateSashEndpoints } from '../../../../browser/part.js';

interface IGroupEntry {
	readonly id: number;
	readonly view: ChatGroupView;
	/** Resources (as strings) assigned to this group, in tab order. */
	readonly resourceIds: ISettableObservable<string[]>;
	/** The resource (as a string) of the chat this group currently shows. */
	readonly activeResourceId: ISettableObservable<string>;
	/** The resource pinned against automatic replacement in this group. */
	readonly pinnedResourceId: ISettableObservable<string | undefined>;
	/** The {@link IChat}s assigned to this group, derived from {@link resourceIds}. */
	readonly chats: IObservable<readonly IChat[]>;
	/** Whether this group's tab strip should be shown. */
	readonly tabsVisible: IObservable<boolean>;
}

/** A single group within a persisted chat grid layout. */
interface ISerializedChatGroup {
	/** Resources (as strings) assigned to this group, in tab order. */
	readonly resourceIds: string[];
	/** The resource (as a string) of the chat this group showed. */
	readonly activeResourceId: string;
	/** The resource pinned against automatic replacement in this group. */
	readonly pinnedResourceId?: string;
}

/** Persisted grid layout for a single session, keyed by {@link ISession.sessionId}. */
interface ISerializedChatGroupsLayout {
	readonly version: 1;
	/** The grid tree (structure + sizes); each leaf's data carries its group index. */
	readonly grid: ISerializedGrid;
	/** The groups, indexed by the `index` stored in each grid leaf. */
	readonly groups: ISerializedChatGroup[];
	/** Index of the active group within {@link groups}. */
	readonly activeGroupIndex: number;
}

/** The chat a pane shows apart from its session's slot, such as a detached pane's; `undefined` for a slot. */
function detachedChatOf(content: ISessionPaneContent): URI | undefined {
	return content.state.isDetached ? content.chat.get().resource : undefined;
}

/**
 * Hosts the grid of chat groups within the pane of a single session. Chats
 * default to a single group (tab strip). Dragging a chat tab to a group's edge
 * splits it into a new group; dropping it onto another group's center moves it
 * there — mirroring VS Code editor groups.
 *
 * The session is the single source of truth for which chats exist; the grid is
 * a UI-only partition over those chats. The partition (groups, their assigned
 * chats, and the grid structure/sizes) is persisted per session to workspace
 * storage and restored on reload via {@link _tryRestoreLayout}.
 */
export class ChatGroupsView extends Themable {

	private static readonly STORAGE_KEY = 'sessions.chatGroupsLayout';

	readonly element: HTMLElement = $('.chat-groups-view');

	private readonly _sessionDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly _groupDisposables = this._register(new DisposableMap<number, DisposableStore>());
	private _currentSessionStore: DisposableStore | undefined;

	private _grid: SerializableGrid<ChatGroupView> | undefined;
	private _groups: IGroupEntry[] = [];
	private _activeGroup: IGroupEntry | undefined;
	private readonly _groupCount = observableValue<number>(this, 1);
	/** Number of chat groups currently in the grid. `> 1` means a grid layout. */
	get groupCount(): IObservable<number> { return this._groupCount; }
	private _nextGroupId = 0;

	/** What {@link setSession} was last given, which a call with the same input does not rebind. */
	private _input: ISessionPaneContent | undefined;
	/** The content of the pane this view shows: its session, chat and state. */
	private _content: ISessionPaneContent | undefined;
	private get _session(): ISession | undefined { return this._content?.session; }
	private _options: IChatViewOptions | undefined;
	private _mainChatResource: IObservable<string> | undefined;
	private _sessionActive = true;
	private _sessionVisible = true;
	private _sessionPartVisible = true;
	private readonly _singleGroupTabsReplaceHeader = observableValue(this, false);
	readonly showChatAsSessionView: IObservable<boolean>;
	private readonly _showGroupChatHeaders: IObservable<boolean>;

	/** While restoring a persisted layout: routes (late-loading) chats back to their saved groups. */
	private _restoreAssignment: Map<string, number> | undefined;
	/** Saved tab order (resource string -> ordinal) used to restore tab order across groups. */
	private _restoreOrder: Map<string, number> | undefined;
	/** Retains chat metadata long enough to reconcile a chat removed from the session catalog. */
	private readonly _knownChatsByResource = new Map<string, IChat>();
	/** Chats being opened into a new group must remain unassigned until that group exists. */
	private readonly _pendingNewGroupResourceIds = new Set<string>();
	/** Whether a persisted layout is still being restored (saved chats may not have loaded yet). */
	private _restorePending = false;
	private _lastSessionActiveChatId: string | undefined;

	private _lastLayout: { readonly width: number; readonly height: number; readonly top: number; readonly left: number; readonly gap: number } | undefined;
	private _gridDidLayout = false;
	/**
	 * Set while the grid and the groups change together, such as while a group is added or removed: a layout meanwhile,
	 * such as of the window as a group's view moves focus, waits until both agree again, and then lays out once.
	 */
	private _gridMutations = 0;
	private _layoutDeferred = false;
	private _gridTopologyChanged = false;

	private readonly _primaryGroup = observableValue<ChatGroupView | undefined>(this, undefined);

	/** The chat view of the first group. */
	readonly primaryChatView: IObservable<AbstractChatView | undefined> = derived(this, reader => this._primaryGroup.read(reader)?.chatView.read(reader));

	/** The top of {@link primaryChatView} within this view: below the bar of the first group. */
	readonly primaryChatViewTop: IObservable<number> = derived(this, reader => this._primaryGroup.read(reader)?.chatViewTop.read(reader) ?? 0);

	constructor(
		private readonly _hostOptions: ISessionViewHostOptions | undefined,
		/** Whether the document of a window has focus; injectable for tests. */
		private readonly _hasWindowFocus: (targetWindow: Window) => boolean = targetWindow => targetWindow.document.hasFocus(),
		@IThemeService themeService: IThemeService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ISessionsService private readonly _sessionsService: ISessionsService,
		@ISessionHost private readonly _sessionHost: ISessionHost,
		@IStorageService private readonly _storageService: IStorageService,
		@IConfigurationService configurationService: IConfigurationService,
		@IChatHostOpenerService private readonly _chatHostOpenerService: IChatHostOpenerService,
	) {
		super(themeService);
		const chatTabsMode = observableConfigValue(SESSIONS_CHAT_TABS_SETTING, SESSIONS_CHAT_TABS_DEFAULT, configurationService);
		this.showChatAsSessionView = derived(reader => chatTabsMode.read(reader) === SessionsChatTabsMode.Single);
		this._showGroupChatHeaders = derived(reader => this.showChatAsSessionView.read(reader) && this._groupCount.read(reader) > 1);
	}

	setSingleGroupTabsReplaceHeader(enabled: boolean): void {
		this._singleGroupTabsReplaceHeader.set(enabled, undefined);
	}

	/** Sets (or clears) the content of the pane whose session's chats this view partitions into groups. */
	setSession(input: ISessionPaneContent | undefined, options: IChatViewOptions): void {
		this._options = options;
		if (this._input === input) {
			return;
		}
		const content = input;
		const session = content?.session;

		// A replacement of the session of a window or a pane, which shows the same chat, keeps the groups it shows.
		const detachedChat = content && detachedChatOf(content);
		const carriedLayout = detachedChat && this._content && detachedChatOf(this._content)?.toString() === detachedChat.toString()
			? this._serializeLayout()
			: undefined;

		// Snapshot the outgoing session's layout (captures final grid sizes) before tearing it down.
		this._persistLayout();

		// A lone group's view (and the chat widget inside it) is expensive to build, so hand it to the
		// next session instead of tearing it down. ChatGroupView.setContext rebinds all per-session state.
		let reusableView: ChatGroupView | undefined;
		if (session && this._session && this._groups.length === 1) {
			reusableView = this._groups[0].view;
			this._groupDisposables.get(this._groups[0].id)?.deleteAndLeak(reusableView);
		}

		this._input = input;
		this._content = content;

		const store = new DisposableStore();
		this._sessionDisposables.value = store;
		this._groupDisposables.clearAndDisposeAll();
		this._currentSessionStore = store;
		this._grid = undefined;
		this._mainChatResource = undefined;
		this._gridDidLayout = false;
		this._groups = [];
		this._activeGroup = undefined;
		this._restoreAssignment = undefined;
		this._restoreOrder = undefined;
		this._knownChatsByResource.clear();
		this._pendingNewGroupResourceIds.clear();
		this._restorePending = false;
		this._lastSessionActiveChatId = undefined;
		this._setGroupCount(1);

		if (!content || !session) {
			this.element.replaceChildren();
			return;
		}
		// Ownership invariant: the view is owned by exactly one store. Here it is the session store (so it
		// is disposed if setup throws or the layout is restored); takeReusableView hands it to the group store.
		store.add(toDisposable(() => reusableView?.dispose()));
		// Disposing the previous session store detached the old grid together with the reused view. Re-attach
		// the view before it is rebound: a detached chat list measures every row as 0px and can spin forever.
		if (reusableView) {
			this.element.replaceChildren(reusableView.element);
		}

		this._mainChatResource = derived(reader => session.mainChat.read(reader).resource.toString());

		const takeReusableView = () => {
			const view = reusableView;
			reusableView = undefined;
			return view;
		};
		const grid = isSessionCreated(session)
			? (carriedLayout ? this._tryRestoreLayout(content, store, carriedLayout) : !content.state.isDetached && this._tryRestoreLayout(content, store)) || this._createSingleGroupGrid(content, store, takeReusableView())
			: this._createSingleGroupGrid(content, store, takeReusableView());
		// A restored layout never claims the reusable view; release it now instead of keeping it detached.
		reusableView?.dispose();
		reusableView = undefined;
		this._grid = grid;
		store.add(grid);
		this.element.replaceChildren(grid.element);
		store.add(toDisposable(() => grid.element.remove()));

		const sessionTransfer = LocalSelectionTransfer.getInstance<DraggedSessionIdentifier>();
		const isMainChatDrag = (event: DragEvent) => event.dataTransfer?.types.includes(SessionsDataTransfers.SESSION) === true
			&& sessionTransfer.getData(DraggedSessionIdentifier.prototype)?.some(dragged => dragged.sessionId === session.sessionId) === true;
		const dropDelegate: IChatGroupDropTargetDelegate = {
			canMerge: () => !this.showChatAsSessionView.get(),
			isOnlyChatOfGroup: (groupId, event) => {
				const group = this._groups.find(g => g.id === groupId);
				return !!group && this._isOnlyChatOfGroup(group, id => isSessionChatDrag(event)
					? isSessionChatDragOf(event, id)
					: isMainChatDrag(event) && id === session.mainChat.get().resource.toString());
			},
			isChatDrag: event => !content.state.isDetached
				&& !(this.showChatAsSessionView.get() && event.dataTransfer?.types.includes(SessionsDataTransfers.DETACHED_CHAT))
				&& (isSessionChatDrag(event, session.sessionId) || isMainChatDrag(event)),
			getChatDragData: event => getSessionChatDragData(event) ?? (isMainChatDrag(event)
				? { sessionId: session.sessionId, resource: session.mainChat.get().resource.toString() }
				: undefined),
			findTargetGroup: child => this._findTargetGroup(child),
			onChatDrop: (groupId, zone, data) => {
				this._onChatDrop(groupId, zone, data).catch(onUnexpectedError);
			},
		};
		store.add(this._instantiationService.createInstance(ChatGroupDropTarget, this.element, dropDelegate));

		store.add(autorun(reader => this._reconcile(reader)));
		this._applyLayout();
	}

	private _createSingleGroupGrid(content: ISessionPaneContent, store: DisposableStore, reusableView?: ChatGroupView): SerializableGrid<ChatGroupView> {
		const firstGroup = this._createGroupEntry(content, reusableView);
		this._groups = [firstGroup];
		this._activeGroup = firstGroup;
		firstGroup.view.setGroupActive(true);
		this._setGroupCount(1);
		return new SerializableGrid(firstGroup.view, { styles: { separatorBorder: this._separatorBorder } });
	}

	/**
	 * Rebuilds a persisted grid layout for the session, if one is stored. Returns
	 * `undefined` to fall back to a single group. Saved chats may not have loaded
	 * yet (the catalog arrives asynchronously); {@link _reconcile} routes them back
	 * to their groups via {@link _restoreAssignment} once they appear.
	 */
	private _tryRestoreLayout(content: ISessionPaneContent, store: DisposableStore, saved = this._loadStored(content.session.sessionId)): SerializableGrid<ChatGroupView> | undefined {
		if (!saved || saved.groups.length <= 1) {
			return undefined;
		}

		const indexToEntry = new Map<number, IGroupEntry>();
		const deserializer: IViewDeserializer<ChatGroupView> = {
			fromJSON: (json: { index?: number } | null) => {
				const index = typeof json?.index === 'number' ? json.index : indexToEntry.size;
				const entry = this._createGroupEntry(content);
				indexToEntry.set(index, entry);
				return entry.view;
			}
		};

		let grid: SerializableGrid<ChatGroupView>;
		try {
			grid = SerializableGrid.deserialize(saved.grid, deserializer, { styles: { separatorBorder: this._separatorBorder } });
		} catch (e) {
			onUnexpectedError(e);
			return undefined;
		}

		const groups: IGroupEntry[] = [];
		for (let i = 0; i < saved.groups.length; i++) {
			const entry = indexToEntry.get(i);
			if (entry) {
				groups.push(entry);
			}
		}
		if (groups.length <= 1) {
			grid.dispose();
			return undefined;
		}

		const assignment = new Map<string, number>();
		const order = new Map<string, number>();
		let ordinal = 0;
		saved.groups.forEach((g, i) => {
			const entry = indexToEntry.get(i);
			if (!entry) {
				return;
			}
			for (const id of g.resourceIds) {
				assignment.set(id, entry.id);
				order.set(id, ordinal++);
			}
			if (g.activeResourceId) {
				entry.activeResourceId.set(g.activeResourceId, undefined);
			}
			if (g.pinnedResourceId && g.resourceIds.includes(g.pinnedResourceId)) {
				entry.pinnedResourceId.set(g.pinnedResourceId, undefined);
			}
		});

		this._groups = groups;
		this._restoreAssignment = assignment;
		this._restoreOrder = order;
		this._restorePending = true;
		this._activeGroup = indexToEntry.get(saved.activeGroupIndex) ?? groups[0];
		for (const group of this._groups) {
			group.view.setGroupActive(group === this._activeGroup);
		}
		this._setGroupCount(this._groups.length);
		return grid;
	}

	private _createGroupEntry(content: ISessionPaneContent, reusableView?: ChatGroupView): IGroupEntry {
		const session = content.session;
		const id = this._nextGroupId++;
		const store = new DisposableStore();
		this._groupDisposables.set(id, store);
		// Register the view first so a throw below leaves it owned by this group store (never orphaned).
		const view = store.add(reusableView ?? this._instantiationService.createInstance(ChatGroupView, this._hostOptions));
		// A reused view must not see an empty group before the first reconcile, or it would swap its
		// chat view for a composer. Seed what reconcile would assign to a lone group anyway.
		const activeChat = reusableView ? content.chat.get() : undefined;
		const visibleIds = reusableView ? content.state.tabs.visibleChatTabs.get().map(chat => chat.resource.toString()) : [];
		const activeId = activeChat?.resource.toString();
		const seededActive = activeId !== undefined && visibleIds.includes(activeId) ? activeId : undefined;
		const seededIds = seededActive === undefined ? [] : this.showChatAsSessionView.get() ? [seededActive] : visibleIds;
		const resourceIds = observableValue<string[]>(`chatGroup.${id}.resourceIds`, seededIds);
		const activeResourceId = observableValue<string>(`chatGroup.${id}.activeResourceId`, seededActive ?? '');
		const pinnedResourceId = observableValue<string | undefined>(`chatGroup.${id}.pinnedResourceId`, undefined);

		const chats = derived<readonly IChat[]>(reader => {
			const all = content.state.tabs.visibleChatTabs.read(reader);
			const ids = resourceIds.read(reader);
			const result: IChat[] = [];
			for (const idStr of ids) {
				const chat = all.find(c => c.resource.toString() === idStr);
				if (chat) {
					result.push(chat);
				}
			}
			return result;
		});

		const tabsVisible = derived(reader => {
			if (!isSessionCreated(session, reader) || this.showChatAsSessionView.read(reader)) {
				return false;
			}
			// With more than one group the tab strip is always shown so each group
			// stays interactive; with a lone group it follows the session's rule.
			if (this._groupCount.read(reader) > 1) {
				return true;
			}
			return content.state.tabs.shouldShowChatTabs.read(reader);
		});
		const showSessionActions = derived(reader => this._singleGroupTabsReplaceHeader.read(reader) && tabsVisible.read(reader));
		const activeChatIsPinned = derived(reader => pinnedResourceId.read(reader) === activeResourceId.read(reader));

		const entry: IGroupEntry = { id, view, resourceIds, activeResourceId, pinnedResourceId, chats, tabsVisible };

		// Focusing a group promotes it to active and, when the layout is in the
		// collapsed (accordion) state, expands it while the others shrink to min.
		store.add(view.onDidFocus(() => this._onGroupFocused(entry)));

		const context: IChatGroupContext = {
			session,
			isDetached: content.state.isDetached,
			closePane: () => content.close(),
			options: this._options!,
			chats,
			activeChatResource: activeResourceId,
			mainChatResource: this._mainChatResource!,
			tabsVisible,
			chatHeaderVisible: this._showGroupChatHeaders,
			activeChatIsPinned,
			showSessionActions,
			showParentContext: this._groupCount.map(count => count > 1),
			activate: () => this._setActiveGroup(entry),
			openChat: resource => this._openChat(entry, resource),
			onTabDragStart: () => { },
			onTabDragEnd: () => { },
		};
		view.setContext(context);
		view.setSessionActive(this._sessionActive);
		view.setSessionVisible(this._sessionVisible, this._sessionPartVisible);

		return entry;
	}

	private _reconcile(reader: IReader): void {
		const content = this._content;
		if (!content) {
			return;
		}
		const session = content.session;

		const catalogIds = new Set<string>();
		for (const chat of session.chats.read(reader)) {
			const resourceId = chat.resource.toString();
			catalogIds.add(resourceId);
			this._knownChatsByResource.set(resourceId, chat);
		}
		const chats = content.state.tabs.visibleChatTabs.read(reader);
		const sessionActiveChat = content.chat.read(reader);
		const orderedIds = chats.map(c => c.resource.toString());
		const validIds = new Set(orderedIds);
		// Closing a chat removes it from visibleChatTabs and may select a generic
		// session fallback. Preserve group-local continuity when the active group
		// instead still contains that side chat or subagent's owner.
		const groupActiveResource = this._activeGroup?.activeResourceId.get();
		const removedGroupActiveChat = groupActiveResource && !validIds.has(groupActiveResource)
			? this._knownChatsByResource.get(groupActiveResource)
			: undefined;
		const owningChat = this._activeGroup && removedGroupActiveChat
			? this._getOwningChatToRestoreOnClose(this._activeGroup, removedGroupActiveChat)
			: undefined;
		const owningChatToRestore = owningChat && validIds.has(owningChat.resource.toString()) ? owningChat : undefined;
		for (const resourceId of this._knownChatsByResource.keys()) {
			if (!catalogIds.has(resourceId) && !validIds.has(resourceId)) {
				this._knownChatsByResource.delete(resourceId);
			}
		}
		const activeChat = owningChatToRestore ?? sessionActiveChat;
		const activeId = activeChat?.resource.toString();
		const hasUnassignedVisibleChats = orderedIds.some(id => !this._groups.some(group => group.resourceIds.get().includes(id)));
		const activeChatChanged = !!activeId && activeId !== this._lastSessionActiveChatId;
		const activeOwner = activeId ? this._groups.find(group => group.resourceIds.get().includes(activeId)) : undefined;
		const activeParentResource = activeId ? activeChat?.origin?.parentChat : undefined;
		const activeParentGroup = activeParentResource
			? this._groups.find(group => group.resourceIds.get().includes(activeParentResource.toString()))
			: undefined;
		const singleChatPresentation = this.showChatAsSessionView.read(reader);
		const activeOpeningInNewGroup = !!activeId && this._pendingNewGroupResourceIds.has(activeId);
		const activeOwnerPinnedResource = activeOwner?.pinnedResourceId.get();
		const activeNeedsNewOwner = !this._restorePending
			&& activeChatChanged
			&& !!activeId
			&& ((!activeOwner && this._activeGroup?.pinnedResourceId.get() !== undefined)
				|| (!!activeOwnerPinnedResource && activeOwnerPinnedResource !== activeId));
		const activeReplacesCurrentPeer = !this._restorePending
			&& singleChatPresentation
			&& activeChatChanged
			&& !!activeId
			&& !activeOwner
			&& !activeParentResource
			&& !activeOpeningInNewGroup
			&& this._activeGroup?.pinnedResourceId.get() === undefined;

		// Dispose orphaned groups before publishing an empty assignment.
		if (!this._restorePending && !hasUnassignedVisibleChats) {
			this._removeGroupsWithoutVisibleChats(validIds);
		}
		const activeTarget = activeNeedsNewOwner
			? this._getOrCreateUnpinnedGroup(activeOwner, activeParentGroup)
			: activeReplacesCurrentPeer ? this._activeGroup : undefined;

		transaction(tx => {
			if (activeReplacesCurrentPeer && activeTarget) {
				activeTarget.resourceIds.set([], tx);
			}

			// Prune stale assignments.
			for (const group of this._groups) {
				const ids = group.resourceIds.get();
				const pruned = ids.filter(id => validIds.has(id));
				if (pruned.length !== ids.length) {
					group.resourceIds.set(pruned, tx);
				}
				const pinnedResource = group.pinnedResourceId.get();
				if (pinnedResource && !validIds.has(pinnedResource)) {
					group.pinnedResourceId.set(undefined, tx);
				}
			}

			// Assign newly added chats. Restore saved groups first; when a pin blocks
			// the active chat's owner, route it to the selected unpinned group.
			const assigned = new Set<string>();
			for (const group of this._groups) {
				for (const id of group.resourceIds.get()) {
					assigned.add(id);
				}
			}
			for (const id of orderedIds) {
				if (assigned.has(id)) {
					continue;
				}
				const savedGroupId = this._restoreAssignment?.get(id);
				if (singleChatPresentation
					&& savedGroupId === undefined
					&& (id !== activeId || this._pendingNewGroupResourceIds.has(id))) {
					continue;
				}
				let target = savedGroupId !== undefined ? this._groups.find(g => g.id === savedGroupId) : undefined;
				target ??= id === activeId ? activeTarget : undefined;
				const chat = chats.find(chat => chat.resource.toString() === id);
				const parentResource = id === activeId ? chat?.origin?.parentChat : undefined;
				const parentGroup = parentResource
					? this._groups.find(group => group.resourceIds.get().includes(parentResource.toString()))
					: undefined;
				target ??= parentGroup ? this._findAdjacentGroup(parentGroup) : undefined;
				target ??= this._activeGroup;
				if (target) {
					target.resourceIds.set([...target.resourceIds.get(), id], tx);
				}
			}

			if (activeId && activeTarget) {
				const owner = this._groups.find(group => group.resourceIds.get().includes(activeId));
				if (owner && owner !== activeTarget) {
					this._detachChatFromGroup(owner, activeId, tx);
				}
				if (!activeTarget.resourceIds.get().includes(activeId)) {
					activeTarget.resourceIds.set([...activeTarget.resourceIds.get(), activeId], tx);
				}
			}

			// While restoring, keep each group's tabs in their saved order.
			if (this._restorePending && this._restoreOrder) {
				const restoreOrder = this._restoreOrder;
				for (const group of this._groups) {
					const ids = group.resourceIds.get();
					const sorted = [...ids].sort((a, b) => (restoreOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (restoreOrder.get(b) ?? Number.MAX_SAFE_INTEGER));
					if (sorted.some((id, i) => id !== ids[i])) {
						group.resourceIds.set(sorted, tx);
					}
				}
			}

			if (activeId && activeId !== this._lastSessionActiveChatId) {
				const owner = this._groups.find(g => g.resourceIds.get().includes(activeId));
				if (owner) {
					owner.activeResourceId.set(activeId, tx);
					this._setActiveGroup(owner);
					if (!this._restorePending) {
						this._expandGroupIfCollapsed(owner);
					}
				}
			}
			this._lastSessionActiveChatId = activeId;

			// Ensure every group shows a chat it actually owns.
			for (const group of this._groups) {
				const ids = group.resourceIds.get();
				const pinnedResource = group.pinnedResourceId.get();
				if (pinnedResource && ids.includes(pinnedResource)) {
					group.activeResourceId.set(pinnedResource, tx);
				} else if (ids.length && !ids.includes(group.activeResourceId.get())) {
					group.activeResourceId.set(ids[0], tx);
				}
			}
		});

		// Finish restoring once the saved chats have loaded (or the catalog has
		// arrived without them, meaning they were deleted between reloads). Empty
		// groups are kept while restore is pending so late-loading chats still have
		// a home; once restore completes, any group left empty is collapsed.
		if (this._restorePending) {
			const allSavedPresent = this._restoreAssignment ? [...this._restoreAssignment.keys()].every(id => validIds.has(id)) : true;
			const catalogSettled = !session.loading.read(reader);
			if (allSavedPresent || catalogSettled) {
				this._restorePending = false;
				this._restoreAssignment = undefined;
				this._restoreOrder = undefined;
			}
		}

		if (!this._restorePending) {
			this._removeEmptyGroups();
			this._persistLayout();
		}
		if (owningChatToRestore && content.chat.get().resource.toString() !== owningChatToRestore.resource.toString()) {
			this._sessionsService.openChat(session, owningChatToRestore.resource, { from: this._sessionHost }).catch(onUnexpectedError);
		}
	}

	private _findTargetGroup(child: HTMLElement): { readonly id: number; readonly element: HTMLElement; readonly tabsElement: HTMLElement } | undefined {
		for (const group of this._groups) {
			if (group.view.element.contains(child)) {
				return { id: group.id, element: group.view.element, tabsElement: group.view.tabsElement };
			}
		}
		return undefined;
	}

	private async _onChatDrop(targetGroupId: number, zone: ChatDropZone, data: IDraggedSessionChat | undefined): Promise<void> {
		if (!data || !this._session) {
			return;
		}

		if (data.sessionId !== this._session.sessionId) {
			return; // not a chat from this session
		}

		const id = data.resource;
		const resource = URI.parse(id);
		// A chat that shows outside of the grid, such as in a chat window it is dragged out of, leaves it to show here, as
		// opening it otherwise reveals it there: while it cannot leave, such as when its close is vetoed, it stays there.
		const shownBy = this._chatHostOpenerService.getOpenerOf(resource);
		if (shownBy) {
			const session = this._session;
			const closed = await shownBy.close(resource);
			if (!closed) {
				return;
			}
			if (this._session !== session) {
				await closed.restore();
				return;
			}
		}
		if (this.showChatAsSessionView.get() && (data.isDetached || zone === 'center')) {
			// As the chat of the pane, which shows one chat at a time
			if (shownBy) {
				await this._sessionsService.openChat(this._session, resource, { from: this._sessionHost });
			}
			return;
		}

		if (!this._content?.state.isDetached) {
			this._sessionsService.attachChat(this._session, resource);
		}
		let target = this._groups.find(g => g.id === targetGroupId);
		let source = this._groups.find(g => g.resourceIds.get().includes(id));
		if (!source) {
			const session = this._session;
			if (!session.chats.get().some(chat => chat.resource.toString() === id)) {
				return;
			}
			if (this.showChatAsSessionView.get() && zone !== 'center' && target) {
				const referenceId = target.activeResourceId.get();
				await this._openChatInNewGroup(resource, referenceId ? URI.parse(referenceId) : undefined, zone);
				return;
			}
			await this._sessionsService.openChat(session, resource, { from: this._sessionHost });
			if (this._session !== session) {
				return;
			}
			target = this._groups.find(g => g.id === targetGroupId);
			source = this._groups.find(g => g.resourceIds.get().includes(id));
		}
		if (!target || !source) {
			return;
		}

		if (zone === 'center') {
			if (source === target) {
				return;
			}
			this._moveChatToGroup(resource, source, target);
		} else {
			if (this._isOnlyChatOfGroup(target, candidate => candidate === id)) {
				return;
			}
			await this._splitChatIntoNewGroup(resource, source, target, zone);
		}
	}

	/**
	 * Whether the dragged chat is the only chat of `group`: splitting it out would just relocate the group, so its drop
	 * overlay offers no drop and a drop onto it does nothing.
	 */
	private _isOnlyChatOfGroup(group: IGroupEntry, isDragged: (resourceId: string) => boolean): boolean {
		const resourceIds = group.resourceIds.get();
		return resourceIds.length === 1 && isDragged(resourceIds[0]);
	}

	private _moveChatToGroup(resource: URI, source: IGroupEntry, target: IGroupEntry): void {
		const id = resource.toString();
		const wasPinned = source.pinnedResourceId.get() === id;
		transaction(tx => {
			this._detachChatFromGroup(source, id, tx);
			if (!target.resourceIds.get().includes(id)) {
				target.resourceIds.set([...target.resourceIds.get(), id], tx);
			}
			if (target.pinnedResourceId.get() !== id) {
				target.pinnedResourceId.set(wasPinned ? id : undefined, tx);
			}
			target.activeResourceId.set(id, tx);
		});
		this._setActiveGroup(target);
		this._sessionsService.openChat(this._session!, resource, { from: this._sessionHost }).catch(onUnexpectedError);
		this._removeEmptyGroups();
		this._persistLayout();
	}

	private async _splitChatIntoNewGroup(resource: URI, source: IGroupEntry, reference: IGroupEntry, zone: Exclude<ChatDropZone, 'center'>): Promise<void> {
		if (!this._grid || !this._currentSessionStore || !this._content) {
			return;
		}
		const id = resource.toString();
		const wasPinned = source.pinnedResourceId.get() === id;
		const newGroup = this._createGroupEntry(this._content);
		this._mutateGrid(() => {
			this._grid!.addView(newGroup.view, Sizing.Distribute, reference.view, this._zoneToDirection(zone));
			this._insertGroup(newGroup, reference, zone);
			this._setGroupCount(this._groups.length);
		});

		transaction(tx => {
			this._detachChatFromGroup(source, id, tx);
			newGroup.resourceIds.set([id], tx);
			newGroup.activeResourceId.set(id, tx);
			if (wasPinned) {
				newGroup.pinnedResourceId.set(id, tx);
			}
		});

		this._setActiveGroup(newGroup);
		await this._sessionsService.openChat(this._content.session, resource, { from: this._sessionHost });
		this._removeEmptyGroups();
		this._applyLayout();
		this._persistLayout();
	}

	/**
	 * Removes a chat from a group. If it was the group's active chat, activates a
	 * remaining one so the source group keeps showing a chat it still owns.
	 */
	private _detachChatFromGroup(group: IGroupEntry, id: string, tx: ITransaction): void {
		const remaining = group.resourceIds.get().filter(x => x !== id);
		group.resourceIds.set(remaining, tx);
		if (group.pinnedResourceId.get() === id) {
			group.pinnedResourceId.set(undefined, tx);
		}
		if (group.activeResourceId.get() === id && remaining.length) {
			group.activeResourceId.set(remaining[0], tx);
		}
	}

	private _getOrCreateUnpinnedGroup(excludedGroup: IGroupEntry | undefined, preferredGroup: IGroupEntry | undefined): IGroupEntry | undefined {
		if (preferredGroup && preferredGroup !== excludedGroup && preferredGroup.pinnedResourceId.get() === undefined) {
			return preferredGroup;
		}
		const activeGroup = this._activeGroup;
		if (activeGroup !== excludedGroup && activeGroup?.pinnedResourceId.get() === undefined) {
			return activeGroup;
		}
		const existing = this._groups.find(group => group !== excludedGroup && group.pinnedResourceId.get() === undefined);
		if (existing) {
			return existing;
		}
		if (!this._grid || !this._currentSessionStore || !this._content) {
			return undefined;
		}
		const reference = preferredGroup ?? excludedGroup ?? activeGroup ?? this._groups[this._groups.length - 1];
		if (!reference) {
			return undefined;
		}
		const newGroup = this._createGroupEntry(this._content);
		this._mutateGrid(() => {
			this._grid!.addView(newGroup.view, Sizing.Distribute, reference.view, Direction.Right);
			this._insertGroup(newGroup, reference, 'right');
			this._setGroupCount(this._groups.length);
		});
		this._applyLayout();
		return newGroup;
	}

	private _toggleActiveChatPin(group: IGroupEntry): void {
		const activeResource = group.activeResourceId.get();
		if (!activeResource) {
			return;
		}
		group.pinnedResourceId.set(group.pinnedResourceId.get() === activeResource ? undefined : activeResource, undefined);
		this._persistLayout();
	}

	/**
	 * Opens a chat beside a visible reference chat, or its current group.
	 * A chat already alone in its own group is focused without creating a duplicate.
	 */
	async openChatInNewGroup(resource: URI, referenceChatResource?: URI): Promise<void> {
		await this._openChatInNewGroup(resource, referenceChatResource, 'right');
		// Only while its window still shows the session and has focus: the user may have moved to another window meanwhile,
		// such as one still loading its chat, or to another application.
		const windowHost = getWindowHost(this._sessionHost);
		if (referenceChatResource
			&& this._session?.sessionId === windowHost.session.get()?.sessionId
			&& this._hasWindowFocus(getWindow(this.element))
			&& this._activeGroup?.activeResourceId.get() === resource.toString()) {
			this._activeGroup.view.focus();
		}
	}

	private async _openChatInNewGroup(resource: URI, referenceChatResource: URI | undefined, zone: Exclude<ChatDropZone, 'center'>): Promise<void> {
		if (!this._session || !this._grid || !this._currentSessionStore) {
			return;
		}
		const id = resource.toString();
		const referenceId = referenceChatResource?.toString();
		const findReferenceGroup = () => referenceId && referenceId !== id ? this._groups.find(group => group.resourceIds.get().includes(referenceId)) : undefined;
		const referenceGroup = findReferenceGroup();
		if (referenceGroup && referenceId) {
			referenceGroup.activeResourceId.set(referenceId, undefined);
		}

		const existing = this._groups.find(g => g.resourceIds.get().includes(id));
		if (existing) {
			if (existing.resourceIds.get().length > 1) {
				await this._splitChatIntoNewGroup(resource, existing, referenceGroup ?? existing, 'right');
				return;
			}
			existing.activeResourceId.set(id, undefined);
			this._setActiveGroup(existing);
			await this._sessionsService.openChat(this._session, resource, { from: this._sessionHost });
			return;
		}

		const initialReference = referenceGroup ?? this._activeGroup ?? this._groups[0];
		if (!initialReference) {
			return;
		}
		const session = this._session;
		this._pendingNewGroupResourceIds.add(id);
		try {
			await this._sessionsService.openChat(session, resource, { from: this._sessionHost });
		} finally {
			this._pendingNewGroupResourceIds.delete(id);
		}
		if (this._session !== session || !this._content?.state.tabs.visibleChatTabs.get().some(chat => chat.resource.toString() === id)) {
			return;
		}
		const reference = referenceChatResource
			? findReferenceGroup() ?? this._activeGroup ?? this._groups[0]
			: this._groups.includes(initialReference) ? initialReference : this._activeGroup ?? this._groups[0];
		if (!reference) {
			return;
		}

		// The session is the shown one, which the check after opening the chat ensures.
		const newGroup = this._createGroupEntry(this._content!);
		this._mutateGrid(() => {
			this._grid!.addView(newGroup.view, Sizing.Distribute, reference.view, this._zoneToDirection(zone));
			this._insertGroup(newGroup, reference, zone);
			this._setGroupCount(this._groups.length);
		});

		transaction(tx => {
			const assignedGroup = this._groups.find(group => group !== newGroup && group.resourceIds.get().includes(id));
			if (assignedGroup) {
				this._detachChatFromGroup(assignedGroup, id, tx);
			}
			if (referenceId && reference.resourceIds.get().includes(referenceId)) {
				reference.activeResourceId.set(referenceId, tx);
			}
			newGroup.resourceIds.set([id], tx);
			newGroup.activeResourceId.set(id, tx);
		});

		this._setActiveGroup(newGroup);
		this._removeEmptyGroups();
		this._applyLayout();
		this._persistLayout();
	}

	private _findAdjacentGroup(reference: IGroupEntry): IGroupEntry | undefined {
		if (this._grid && this._gridDidLayout) {
			for (const direction of [Direction.Right, Direction.Left, Direction.Down, Direction.Up]) {
				const neighbor = this._grid.getNeighborViews(reference.view, direction)[0];
				const group = neighbor && this._groups.find(candidate => candidate.view === neighbor);
				if (group) {
					return group;
				}
			}
		}

		const referenceIndex = this._groups.indexOf(reference);
		return this._groups[referenceIndex + 1] ?? this._groups[referenceIndex - 1];
	}

	private _insertGroup(group: IGroupEntry, reference: IGroupEntry, zone: Exclude<ChatDropZone, 'center'>): void {
		const referenceIndex = this._groups.indexOf(reference);
		const insertBefore = zone === 'left' || zone === 'top';
		this._groups.splice(referenceIndex + (insertBefore ? 0 : 1), 0, group);
	}

	/**
	 * Places a freshly created chat (e.g. a side chat) beside the current one.
	 * Unlike {@link openChatInNewGroup} — which focuses the chat in place when it
	 * is already visible — this moves the chat out of a shared group into its own
	 * group to the right so it sits next to the chat it was created from. Called
	 * only at creation time; if the chat is already alone in its group (nothing to
	 * sit beside) it is left where it is.
	 */
	splitChatToSide(resource: URI): void {
		if (!this._session || !this._grid || !this._currentSessionStore) {
			return;
		}
		const id = resource.toString();
		const source = this._groups.find(g => g.resourceIds.get().includes(id));
		if (source) {
			// Already alone in its own group: nothing to sit beside, keep it.
			if (source.resourceIds.get().length <= 1) {
				this._setActiveGroup(source);
				return;
			}
			this._splitChatIntoNewGroup(resource, source, source, 'right').catch(onUnexpectedError);
			return;
		}
		// Not assigned yet: only open to the side when there is another chat to
		// sit beside; otherwise let the normal reconcile assign it in place.
		if (this._groups.some(g => g.resourceIds.get().some(x => x !== id))) {
			this.openChatInNewGroup(resource).catch(onUnexpectedError);
		}
	}

	private _removeEmptyGroups(): void {
		this._removeGroups(group => group.resourceIds.get().length === 0);
	}

	private _removeGroupsWithoutVisibleChats(visibleChatIds: ReadonlySet<string>): void {
		this._removeGroups(group => group.resourceIds.get().every(id => !visibleChatIds.has(id)));
	}

	private _removeGroups(shouldRemove: (group: IGroupEntry) => boolean): void {
		if (!this._grid || this._groups.length <= 1) {
			return;
		}
		const groups = this._groups.filter(shouldRemove);
		for (const group of groups) {
			if (this._groups.length <= 1) {
				break;
			}
			const hadFocus = group.view.element.contains(group.view.element.ownerDocument.activeElement);
			this._mutateGrid(() => {
				this._grid!.removeView(group.view, Sizing.Distribute);
				this._groups = this._groups.filter(g => g !== group);
			});
			if (this._activeGroup === group) {
				this._activeGroup = this._groups[0];
				this._activeGroup?.view.setGroupActive(true);
			}
			this._groupDisposables.deleteAndDispose(group.id);
			if (hadFocus) {
				this._activeGroup?.view.focus();
			}
		}
		this._setGroupCount(this._groups.length);
	}

	private _setActiveGroup(entry: IGroupEntry): void {
		if (this._activeGroup === entry) {
			return;
		}
		this._activeGroup = entry;
		for (const group of this._groups) {
			group.view.setGroupActive(group === entry);
		}
		this._persistLayout();
	}

	getFocusedChat(): IChat | undefined {
		const group = this._getFocusedGroup();
		if (!group) {
			return undefined;
		}
		const activeResource = group.activeResourceId.get();
		return group.chats.get().find(chat => chat.resource.toString() === activeResource);
	}

	getActiveChat(): IChat | undefined {
		const activeResource = this._activeGroup?.activeResourceId.get();
		return activeResource
			? this._activeGroup?.chats.get().find(chat => chat.resource.toString() === activeResource)
			: undefined;
	}

	toggleActiveChatPin(): void {
		if (this._activeGroup) {
			this._toggleActiveChatPin(this._activeGroup);
		}
	}

	async closeChatGroup(chatResource: URI): Promise<boolean> {
		const content = this._content;
		const session = content?.session;
		if (!content || !session || !this.showChatAsSessionView.get()) {
			return false;
		}
		const resourceId = chatResource.toString();
		const source = this._groups.find(group => group.activeResourceId.get() === resourceId);
		if (!source) {
			return false;
		}
		if (this._groups.length === 1) {
			content.close();
			return true;
		}
		const target = this._findAdjacentGroup(source);
		const targetResourceId = target?.activeResourceId.get();
		if (!target || !targetResourceId) {
			return false;
		}

		if (content.chat.get().resource.toString() !== targetResourceId) {
			await this._sessionsService.openChat(session, URI.parse(targetResourceId), { from: this._sessionHost });
		}
		if (this._session !== session || !this._groups.includes(source) || !this._groups.includes(target)) {
			return false;
		}

		this._setActiveGroup(target);
		this._removeGroups(group => group === source);
		this._applyLayout();
		this._persistLayout();
		return true;
	}

	private _getOwningChatToRestoreOnClose(group: IGroupEntry, chat: IChat): IChat | undefined {
		if ((chat.origin?.kind !== ChatOriginKind.SideChat && chat.origin?.kind !== ChatOriginKind.Tool) || !chat.origin.parentChat) {
			return undefined;
		}
		const parentResource = chat.origin.parentChat.toString();
		if (group.activeResourceId.get() !== chat.resource.toString() || !group.resourceIds.get().includes(parentResource)) {
			return undefined;
		}
		return group.chats.get().find(candidate => candidate.resource.toString() === parentResource);
	}

	startFocusedChatTitleEditing(): boolean {
		return this._getFocusedGroup()?.view.startFocusedChatTitleEditing() ?? false;
	}

	startChatTitleEditing(chatResource: URI): boolean {
		const group = this._groups.find(group => group.chats.get().some(chat => chat.resource.toString() === chatResource.toString()));
		return group?.view.startChatTitleEditing(chatResource) ?? false;
	}

	private _getFocusedGroup(): IGroupEntry | undefined {
		return this._groups.find(group => isAncestorOfActiveElement(group.view.element));
	}

	/**
	 * Handles focus entering a group: promotes it to the active group and, when
	 * that group is currently collapsed to its minimum size in a split, expands it
	 * so the other groups collapse to their minimum. Focusing an already-expanded
	 * group (or a balanced/manual layout) leaves the sizes untouched.
	 */
	private _onGroupFocused(entry: IGroupEntry): void {
		this._setActiveGroup(entry);
		const content = this._content;
		const session = content?.session;
		const activeResourceId = entry.activeResourceId.get();
		if (session && activeResourceId && content.chat.get().resource.toString() !== activeResourceId) {
			this._sessionsService.openChat(session, URI.parse(activeResourceId), { from: this._sessionHost }).catch(onUnexpectedError);
		}

		this._expandGroupIfCollapsed(entry);
	}

	private _expandGroupIfCollapsed(entry: IGroupEntry): void {
		if (!this._grid || this._groups.length < 2 || !this._isGroupCollapsed(entry.view)) {
			return;
		}
		// Grow the focused group to the grid's full extent; the split view clamps
		// it to the space left once the siblings reach their minimum size, so the
		// others collapse to min along whichever axis they are split.
		const gridSize = this._grid.getViewSize();
		this._grid.resizeView(entry.view, { width: gridSize.width, height: gridSize.height });
		this._persistLayout();
	}

	/**
	 * Whether the group is squeezed to (near) its minimum along an axis where the
	 * grid has room to be larger — i.e. the user has collapsed it in a split.
	 */
	private _isGroupCollapsed(view: ChatGroupView): boolean {
		if (!this._grid) {
			return false;
		}
		const COLLAPSE_THRESHOLD = 8;
		const size = this._grid.getViewSize(view);
		const gridSize = this._grid.getViewSize();
		const collapsedHorizontally = size.width <= view.minimumWidth + COLLAPSE_THRESHOLD
			&& gridSize.width > view.minimumWidth + COLLAPSE_THRESHOLD;
		const collapsedVertically = size.height <= view.minimumHeight + COLLAPSE_THRESHOLD
			&& gridSize.height > view.minimumHeight + COLLAPSE_THRESHOLD;
		return collapsedHorizontally || collapsedVertically;
	}

	private _setGroupCount(count: number): void {
		const changed = this._groupCount.get() !== count;
		this._groupCount.set(count, undefined);
		this._primaryGroup.set(this._groups[0]?.view, undefined);
		this.element.classList.toggle('single-group', count <= 1);
		this._groups.forEach((group, index) => group.view.setGroupPosition(index, count));
		if (changed) {
			this._gridTopologyChanged = true;
			this._applyLayout();
		}
	}

	private _openChat(entry: IGroupEntry, resource: URI): void {
		const resourceId = resource.toString();
		transaction(tx => {
			if (entry.pinnedResourceId.get() !== resourceId) {
				entry.pinnedResourceId.set(undefined, tx);
			}
			entry.activeResourceId.set(resourceId, tx);
		});
		this._setActiveGroup(entry);
		if (this._session) {
			this._sessionsService.openChat(this._session, resource, { from: this._sessionHost }).catch(onUnexpectedError);
		}
	}

	focusAdjacentGroup(direction: 'previous' | 'next'): void {
		const activeIndex = this._activeGroup ? this._groups.indexOf(this._activeGroup) : -1;
		if (activeIndex < 0 || this._groups.length < 2) {
			return;
		}
		const offset = direction === 'next' ? 1 : -1;
		const target = this._groups[(activeIndex + offset + this._groups.length) % this._groups.length];
		this._onGroupFocused(target);
		target.view.focus();
	}

	splitActiveChat(direction: 'right' | 'bottom'): void {
		const source = this._activeGroup;
		const resource = source?.activeResourceId.get();
		if (source && resource && source.resourceIds.get().length > 1) {
			this._splitChatIntoNewGroup(URI.parse(resource), source, source, direction).catch(onUnexpectedError);
		}
	}

	/**
	 * Saves the layout of the groups of the session shown, with their current sizes, which another view restores when it
	 * shows the session, such as the view the session moves to.
	 */
	saveLayout(): void {
		this._persistLayout();
	}

	/** Gives the groups of each row and column equal sizes, keeping their arrangement. */
	evenSizes(): void {
		if (this._grid && this._groups.length > 1) {
			this._grid.distributeViewSizes();
			this._persistLayout();
		}
	}

	moveActiveChatToAdjacentGroup(direction: 'previous' | 'next'): void {
		const source = this._activeGroup;
		const sourceIndex = source ? this._groups.indexOf(source) : -1;
		const resource = source?.activeResourceId.get();
		if (!source || sourceIndex < 0 || !resource || this._groups.length < 2) {
			return;
		}
		const offset = direction === 'next' ? 1 : -1;
		const target = this._groups[(sourceIndex + offset + this._groups.length) % this._groups.length];
		this._moveChatToGroup(URI.parse(resource), source, target);
		target.view.focus();
	}

	private _zoneToDirection(zone: ChatDropZone): Direction {
		switch (zone) {
			case 'left': return Direction.Left;
			case 'right': return Direction.Right;
			case 'top': return Direction.Up;
			case 'bottom': return Direction.Down;
			default: return Direction.Right;
		}
	}

	setSessionActive(active: boolean): void {
		if (this._sessionActive === active) {
			return;
		}
		this._sessionActive = active;
		for (const group of this._groups) {
			group.view.setSessionActive(active);
		}
	}

	/** Whether the session is shown; `partVisible` is false while what hosts it is hidden, such as the Sessions part. */
	setSessionVisible(visible: boolean, partVisible = true): void {
		if (this._sessionVisible === visible && this._sessionPartVisible === partVisible) {
			return;
		}
		this._sessionVisible = visible;
		this._sessionPartVisible = partVisible;
		for (const group of this._groups) {
			group.view.setSessionVisible(visible, partVisible);
		}
	}

	submitInput(): Promise<boolean> {
		return this._activeGroup?.view.submitInput() ?? Promise.resolve(false);
	}

	selectWorkspace(folderUri: URI, options?: ISelectWorkspaceOptions): WorkspaceSelectionResult {
		return this._activeGroup?.view.selectWorkspace(folderUri, options) ?? 'notReady';
	}

	getWorkspaceSelectionId(): number | undefined {
		return this._activeGroup?.view.getWorkspaceSelectionId();
	}

	selectNoWorkspace(options?: ISelectNoWorkspaceOptions): WorkspaceSelectionResult {
		return this._activeGroup?.view.selectNoWorkspace(options) ?? 'notReady';
	}

	selectEnvironment(providerId: string): WorkspaceSelectionResult {
		return this._activeGroup?.view.selectEnvironment(providerId) ?? 'notReady';
	}

	prefillInput(text: string): void {
		this._activeGroup?.view.prefillInput(text);
	}

	sendQuery(text: string): void {
		this._activeGroup?.view.sendQuery(text);
	}

	attach(uris: URI[]): void {
		this._activeGroup?.view.attach(uris);
	}

	focus(): void {
		this._activeGroup?.view.focus();
	}

	reopenChat(resource: URI): Promise<void> {
		const group = this._groups.find(group => group.activeResourceId.get() === resource.toString());
		return group?.view.reopenChat(resource) ?? Promise.resolve();
	}

	layout(width: number, height: number, top: number, left: number, gap = 0): void {
		this._lastLayout = { width, height, top, left, gap: Math.max(0, gap) };
		this._applyLayout();
	}

	/** Changes the grid and the groups together; see {@link _gridMutations}. */
	private _mutateGrid(mutate: () => void): void {
		this._gridMutations++;
		try {
			mutate();
		} finally {
			this._gridMutations--;
			if (!this._gridMutations && this._layoutDeferred) {
				this._layoutDeferred = false;
				this._applyLayout();
			}
		}
	}

	private _applyLayout(): void {
		if (this._gridMutations) {
			this._layoutDeferred = true;
			return;
		}
		if (!this._lastLayout) {
			return;
		}
		const { width, height, top, left, gap } = this._lastLayout;
		size(this.element, width, height);
		if (this._grid) {
			const hasGaps = gap > 0 && this._groups.length > 1;
			this.element.classList.toggle('chat-groups-view-has-gaps', hasGaps);
			updateGridGapSashes(this._grid, hasGaps, gap);
			const corners = getGridBottomCornerViews(this._grid);
			for (const group of this._groups) {
				group.view.element.classList.toggle('chat-grid-bottom-left', group.view === corners.bottomLeft);
				group.view.element.classList.toggle('chat-grid-bottom-right', group.view === corners.bottomRight);
			}
			if (hasGaps && (this._gridTopologyChanged || !this._gridDidLayout)) {
				this._grid.layout(width, height, top, left);
				this._gridDidLayout = true;
			}
			const changedGroups: ChatGroupView[] = [];
			for (const group of this._groups) {
				if (group.view.setInsets(hasGaps ? getGridEdgeInsets(this._grid, group.view, gap) : NO_GRID_EDGE_INSETS)) {
					changedGroups.push(group.view);
				}
			}
			for (const group of changedGroups) {
				group.notifyConstraintsChanged();
			}
			this._applyGridStyles(hasGaps);
			this._grid.layout(width, height, top, left);
			this._gridDidLayout = true;
			this._gridTopologyChanged = false;
			updateSashEndpoints(this._grid.element, hasGaps);
		} else {
			this.element.classList.remove('chat-groups-view-has-gaps');
		}
	}

	private get _separatorBorder(): Color {
		return this.theme.getColor(agentsPanelBorder) || this.theme.getColor(contrastBorder) || Color.transparent;
	}

	override updateStyles(): void {
		super.updateStyles();
		const hasGaps = (this._lastLayout?.gap ?? 0) > 0 && this._groups.length > 1;
		this._applyGridStyles(hasGaps);
	}

	private _applyGridStyles(hasGaps: boolean): void {
		this._grid?.style({ separatorBorder: hasGaps ? Color.transparent : this._separatorBorder });
	}

	/** Persists the current grid layout for the active session (or clears it when a single group). */
	private _persistLayout(): void {
		if (this._content?.state.isDetached) {
			return;
		}
		if (!this._session || !this._grid || this._restorePending) {
			return;
		}
		const sessionId = this._session.sessionId;
		if (!isSessionCreated(this._session)) {
			this._saveStored(sessionId, undefined);
			return;
		}
		this._saveStored(sessionId, this._serializeLayout());
	}

	/** The layout of the groups shown, while there is more than one. */
	private _serializeLayout(): ISerializedChatGroupsLayout | undefined {
		if (!this._grid || this._restorePending || this._groups.length <= 1) {
			return undefined;
		}
		this._groups.forEach((group, i) => group.view.setSerializationIndex(i));
		return {
			version: 1,
			grid: this._grid.serialize(),
			groups: this._groups.map(group => ({
				resourceIds: group.resourceIds.get(),
				activeResourceId: group.activeResourceId.get(),
				pinnedResourceId: group.pinnedResourceId.get(),
			})),
			activeGroupIndex: Math.max(0, this._groups.indexOf(this._activeGroup!)),
		};
	}

	private _readStoredLayouts(): Record<string, ISerializedChatGroupsLayout> {
		const raw = this._storageService.get(ChatGroupsView.STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return {};
		}
		try {
			return JSON.parse(raw) as Record<string, ISerializedChatGroupsLayout>;
		} catch {
			return {};
		}
	}

	private _loadStored(sessionId: string): ISerializedChatGroupsLayout | undefined {
		const entry = this._readStoredLayouts()[sessionId];
		return entry?.version === 1 ? entry : undefined;
	}

	private _saveStored(sessionId: string, layout: ISerializedChatGroupsLayout | undefined): void {
		const layouts = this._readStoredLayouts();
		if (layout) {
			layouts[sessionId] = layout;
		} else if (layouts[sessionId] === undefined) {
			return;
		} else {
			delete layouts[sessionId];
		}
		this._storageService.store(ChatGroupsView.STORAGE_KEY, JSON.stringify(layouts), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	override dispose(): void {
		this._persistLayout();
		this._mainChatResource = undefined;
		super.dispose();
	}
}
