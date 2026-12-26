/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../../base/common/arrays.js';
import { disposableTimeout, raceCancellation, raceTimeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IObservable, IReader, autorun, constObservable, derived, observableValue, transaction } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService, ResourceTrustRequestOptions } from '../../../../platform/workspace/common/workspaceTrust.js';
import { getSessionFoldersTrustMessages, isSessionWorkspaceFileTrustRequired } from '../../../services/sessions/common/sessionWorkspaces.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, isSessionCreated, SessionStatus } from '../../../services/sessions/common/session.js';
import { ICreateNewChatInSessionOptions, ICreateNewSessionOptions, inheritableSessionTarget, INewSessionDraftSlot, IRecentlyOpenedSessions, ISessionsChangeEvent, ISessionsManagementService, IToggleSessionStickinessEvent } from '../common/sessionsManagement.js';
import { IChatMovedEvent } from '../common/sessionsProvider.js';
import { ISessionsProvidersService } from './sessionsProvidersService.js';
import { prepareSessionForOpen, waitForSession, waitForSessionToLoad } from './sessionOpen.js';
import { requestSessionWorkspaceTrust } from '../../../services/sessions/browser/worktreeTrust.js';
import { ClosedItemHistory } from './closedItemHistory.js';
import { SessionNavigationIntent, SessionsNavigation } from './sessionNavigation.js';
import { SessionsRecencyHistory } from '../../../services/sessions/browser/sessionsRecencyHistory.js';
import { IVisibleChatCloseOptions, VisibleSessions } from '../../../services/sessions/browser/visibleSessions.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ISessionsPartService, SessionGridRequest } from '../../../services/sessions/browser/sessionsPartService.js';
import { IChatHostClosedChat, IChatHostOpener, IChatHostOpenerService } from '../../../services/sessions/browser/chatHostOpener.js';
import { ICustomViewService } from './customView.js';
import { IWindowCanvasService } from './windowCanvas.js';
import { IsNewChatSessionContext } from '../common/contextkeys.js';
import { setHostSessionContextKeys } from '../common/sessionContextKeys.js';
import { ISessionChangesStatsCache } from '../../../services/sessions/common/sessionChangesStatsCache.js';
import { ISessionOpenTelemetryAttempt, ISessionOpenTelemetryService, SessionOpenSource } from './sessionOpenTelemetryService.js';
import { isAgentHostProvider } from '../common/agentHostSessionsProvider.js';
import { getRequestedSessionFolders } from '../common/sessionFolders.js';
import { Direction } from '../../../../base/browser/ui/grid/grid.js';
import { ISessionGridState, evenSessionGrid, isSessionGridState, projectSessionGrid } from '../../../browser/parts/sessions/sessionGridState.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { ISessionGridPanes, ISessionHost, SessionHost, SessionHostKind } from '../../../services/sessions/browser/sessionHost.js';
import { ISessionGridPane, paneViewStateOf, SessionGridPaneKind } from '../../../services/sessions/browser/sessionGridPane.js';
import { ShownChatReadMarker } from './shownChatReadMarker.js';
import { isSideChat, ISideChatPlacementService } from './sideChatPlacement.js';

const ACTIVE_SESSION_STATES_KEY = 'agentSessions.activeSessionStates';
const SESSION_GRID_STATE_KEY = 'agentSessions.gridState';

export type SessionGridDirection = 'left' | 'right' | 'up' | 'down';

export function toSessionGridDirection(direction: Direction): SessionGridDirection {
	return direction === Direction.Left ? 'left' : direction === Direction.Right ? 'right' : direction === Direction.Up ? 'up' : 'down';
}

/** The chat `pane` shows apart from its session's slot: a detached pane's chat; `undefined` for a slot. */
function detachedChatOf(pane: ISessionGridPane | undefined): URI | undefined {
	return pane?.kind === SessionGridPaneKind.Detached ? pane.chat.get()?.resource : undefined;
}

/** Upper bound on redirecting every persisted slot before the grid is restored. */
const RESTORE_RESOLVE_BUDGET_MS = 10_000;

/**
 * Upper bound on how long restore waits for a persisted session to resurface
 * via its provider. Generous (providers may load after auth settles) but finite
 * so a session that is gone for good cannot keep restore — and its provider
 * listeners — alive indefinitely.
 */
const RESTORE_SESSION_WAIT_TIMEOUT = 30_000;

/** Maximum number of recently opened sessions reported by {@link SessionsService.getRecentlyOpenedSessions}. */
const MAX_RECENTLY_OPENED_SESSIONS = 10;

/** How long a removed session's slot waits for a chat move out of it to be known, as long as providers pair a move's ends. */
const DEPARTED_SESSION_PAIRING_MS = 10_000;

export interface ISessionNavigationRequest {
	/** The caller's token, so deferred handoffs can recognize their own navigation. */
	readonly token: CancellationToken;
}

/**
 * Options for {@link ISessionsService.openNewSession}.
 */
export interface IOpenNewSessionOptions extends ICreateNewSessionOptions {
	/**
	 * Folder to create a concrete draft session for. When set, a new draft is
	 * created and shown; when omitted, the new-session composer is shown
	 * (restoring any pending draft).
	 */
	readonly folderUri?: URI;
	/** Cancel startup session restoration so this new-session navigation wins. */
	readonly cancelRestore?: boolean;
	/** Keep the current navigation intent when the composer creates or updates its own draft. */
	readonly preserveNavigation?: boolean;
	/** Prepare a draft without changing the Sessions grid or navigation, or hiding its hosting custom view. */
	readonly preserveCustomView?: boolean;
	/**
	 * Replace the composer's draft in the background, such as when its host moves to another provider: the draft takes
	 * its previous draft's place in the Sessions grid, or the empty new-session slot's while that is active, without
	 * changing the active pane, navigation, focus, or the custom view or canvas shown.
	 */
	readonly background?: boolean;

	/**
	 * When `true`, opens the new session (or empty composer slot) to the side
	 * of the active session in the grid instead of replacing it in place.
	 */
	readonly toSide?: boolean;
	/** A request for a new composer is an {@link IOpenNewComposerOptions}. */
	readonly newComposer?: undefined;
	/** Require the created draft to start in a Dev Container rather than falling back to host execution. */
	readonly requireDevContainer?: boolean;
	/**
	 * Whether to prompt the user when the workspace requires trust that has not
	 * yet been granted. Defaults to `true`. When `false`, an untrusted workspace
	 * returns `{ session: undefined, trustDeclined: false, trustRequired: true }`
	 * without showing a trust dialog.
	 */
	readonly promptForTrust?: boolean;
	/**
	 * Create the draft in this slot instead of the main composer's. Like {@link preserveCustomView}, the Sessions grid,
	 * navigation and custom view are left alone; the result is the slot's draft.
	 */
	readonly draftSlot?: INewSessionDraftSlot;
}

/**
 * A request of {@link ISessionsService.openNewSession} for a new composer, where the window has composers of its own, such
 * as an editor window's chat part: aimed at exactly its folder, also none, rather than at the window's folder, with the
 * agent, model, mode and Dev Container requirement asked for. It creates no draft, so the options of a draft, such as a
 * draft slot of its own, cannot go with it. A window with one composer opens that one at the target.
 */
export interface IOpenNewComposerOptions {
	readonly newComposer: true;
	readonly folderUri?: URI;
	readonly providerId?: string;
	readonly sessionTypeId?: string;
	readonly modelId?: string;
	readonly modeId?: string;
	/** Require the composer's drafts to start in a Dev Container rather than falling back to host execution. */
	readonly requireDevContainer?: boolean;
	/** Aims the composer at a chat without a workspace, a quick chat, rather than at the window's folder ({@link INewSessionTarget.noWorkspace}). */
	readonly noWorkspace?: boolean;
	/** Opens the composer to the side. */
	readonly toSide?: boolean;
	readonly draftSlot?: never;
}

/**
 * Result of {@link ISessionsService.openNewSession}. `session` holds the
 * created/restored draft on success. `trustDeclined` is `true` only when a
 * `folderUri` was supplied, the folder required workspace trust, and the
 * user explicitly declined it — distinct from any other resolution/creation
 * failure (where `session` is also `undefined` but `trustDeclined` is
 * `false`, since that may still succeed later once a provider registers).
 */
export interface IOpenNewSessionResult {
	readonly session: ISession | undefined;
	readonly trustDeclined: boolean;
	/**
	 * `true` when `promptForTrust: false` was passed and the folder or workspace
	 * required trust that has not yet been granted (so no dialog was shown).
	 */
	readonly trustRequired?: boolean;
	/**
	 * Whether {@link session} is a draft created for this request. Otherwise it is a draft shown before, such as when
	 * creating one fails.
	 */
	readonly created?: boolean;
}

/**
 * The trust request for a new session in `folderUri`, made before the session is created. The agent works in every
 * folder of the session, not only its first, so it lists all of them. It also lists the session's saved workspace file,
 * as an editor window trusts a workspace with its folders, unless the Agents window wrote that file itself (see
 * {@link isSessionWorkspaceFileTrustRequired}); an untitled workspace's file is left out too. The dialog asks for those
 * not yet trusted, all together, and its message fits how many it shows.
 */
export function getNewSessionTrustRequest(folderUri: URI, options: Pick<IOpenNewSessionOptions, 'folders' | 'workspaceConfig'> | undefined, environmentService: IWorkbenchEnvironmentService): ResourceTrustRequestOptions & { readonly uris: readonly URI[] } {
	const workspaceFile = options?.workspaceConfig?.uri;
	return {
		uri: folderUri,
		uris: getRequestedSessionFolders(folderUri, options?.folders, options?.workspaceConfig?.folders),
		workspaceFile: workspaceFile && isSessionWorkspaceFileTrustRequired(workspaceFile, environmentService) ? workspaceFile : undefined,
		...getSessionFoldersTrustMessages(),
	};
}

/** Options for {@link ISessionsService.closeChat}. */
export interface ICloseChatOptions extends IVisibleChatCloseOptions {
	/**
	 * Do not remember the chat as the most recently closed item. Used by batch
	 * closes (e.g. "Close All Chats" and "Close Others"), where remembering just
	 * the final chat of the batch would make one arbitrary member of it reopenable.
	 */
	readonly skipHistory?: boolean;
	/**
	 * When the active pane is the session's own pane and shows the chat, show
	 * the new-session view in its place, as marking its session done does,
	 * instead of another chat of the session. Used when the chat is marked done.
	 */
	readonly showNewSession?: boolean;
}

/** Options for {@link ISessionsService.closeSession}. */
export interface ICloseSessionOptions {
	/**
	 * Do not remember the session as the most recently closed item, keeping
	 * what is remembered. Used for a session that is going away, such as one
	 * being deleted, which reopening must not bring back.
	 */
	readonly skipHistory?: boolean;
}

export interface IOpenSessionOptions {
	readonly preserveFocus?: boolean;
	readonly source?: SessionOpenSource;
	readonly restoreOnlySideOrToolChat?: boolean;
	readonly forceMainChat?: boolean;
}

/** Where a navigation to a chat or a new chat of a session comes from. */
export interface INavigationOrigin {
	/**
	 * The host it comes from, such as a view of a pane or the host a command names. The views of a detached pane of the
	 * session navigate within that pane, as its chat picker and New Chat do. Without one, or from a host that stands for no
	 * such pane, it opens in the session's slot, as from the sessions list.
	 */
	readonly from?: ISessionHost;
}

export interface IOpenChatOptions extends IOpenSessionOptions, INavigationOrigin {
	/** The chat this one was started from. When another surface, such as a chat window, shows it, the chat opens beside it there. */
	readonly referenceChatResource?: URI;
}

export interface IOpenNewChatInSessionOptions extends ICreateNewChatInSessionOptions, INavigationOrigin { }

export interface IOpenSessionsOptions extends IOpenSessionOptions {
	readonly activate?: 'first' | 'last' | false;
	/** Target a specific pane, including a standalone child of the reference session. */
	readonly referenceSlotId?: string;
}

/**
 * Persisted state for a session.
 * Extend this interface to store additional per-session state that should be
 * remembered across restarts.
 */
interface ISessionState {
	/** Legacy count-based arrangement hint, consumed only during migration. */
	gridLayout?: 'columns' | 'grid';
	/** The resource URI of the session. */
	sessionResource: string;
	/** The resource URI of the last active chat within the session. */
	activeChatResource?: string;
	/** The origin of the last active chat within the session. */
	activeChatOrigin?: ChatOriginKind;
	/**
	 * Resource URIs of chats that were closed (hidden from the tab strip) at save
	 * time. Restored so closed chats stay hidden across reloads; reopen them from
	 * the session header's chats dropdown.
	 */
	closedChatResources?: string[];
	/** Resource URIs of chats that were opened as tabs. */
	openedChatResources?: string[];
	/** Whether this session was the active session at the time of save. */
	isActive?: boolean;
	/**
	 * Position (left-to-right) of the session in the grid at save time, when
	 * the session was visible. `undefined` when the session was not visible.
	 */
	visibleOrder?: number;
	/** Whether the session was pinned (sticky) in the grid at save time. */
	isSticky?: boolean;
}

/**
 * Owns the visible sessions shown in the sessions part's grid and everything
 * that drives them: opening sessions/chats, the new-session composer view,
 * grid arrangement (insert / stickiness / close), Back/Forward navigation,
 * focus, and per-session view persistence (restore).
 *
 * This is the *view* counterpart to the *model*
 * {@link ISessionsManagementService}: it reflects model changes reactively and
 * owns the {@link activeSession} (the visible active slot). It never performs
 * model lifecycle operations (creating sessions, sending requests, CRUD)
 * itself — those stay in the management service.
 */
export interface ISessionsService extends ISessionGridPanes {
	readonly _serviceBrand: undefined;

	/**
	 * The host of the main window, which shows the grid's active pane: its session, or none for the new-session (empty)
	 * slot, and the chat it shows. The one instance {@link ISessionHostService} registers for the main window.
	 */
	readonly gridHost: ISessionHost;

	/** The panes of the grid: its slots, including the new-session slot, then its detached panes, in binding order. */
	readonly panes: IObservable<readonly ISessionGridPane[]>;

	/** The slots of the grid, without its detached panes: one per session it shows, and the new-session slot. */
	readonly slotPanes: IObservable<readonly ISessionGridPane[]>;

	/** The active pane of the grid, which the grid host shows: the new-session slot's while that is active. */
	readonly activePane: IObservable<ISessionGridPane | undefined>;

	/**
	 * Makes `pane` the active pane, the new-session slot's for `undefined`, and moves focus into it unless `preserveFocus`.
	 * No-op for a pane the grid does not show, such as one that has left it: this and the other members that take a pane.
	 */
	activatePane(pane: ISessionGridPane | undefined, preserveFocus?: boolean): void;

	/**
	 * Closes `pane`: a detached pane returns its chat to its session's slot; a slot leaves the grid with its session, keeping
	 * the session's detached panes, like {@link closeSession}; the new-session slot leaves while other panes remain.
	 */
	closePane(pane: ISessionGridPane): void;

	/** Removes every pane except `pane`, without starting or cancelling navigation. */
	collapseToPane(pane: ISessionGridPane): void;

	/** Moves focus to the pane next to `pane` in `direction`, and makes it the active pane. */
	focusPaneInDirection(pane: ISessionGridPane, direction: Direction): void;
	/**
	 * Swaps `pane` with the pane next to it in `direction`, keeping the grid's shape. With `dock`, docks it beside that
	 * pane instead, or beside one across the direction when there is none, changing the shape.
	 */
	movePaneInDirection(pane: ISessionGridPane, direction: Direction, dock?: boolean): void;
	/** Resizes `pane` in `direction`. */
	resizePaneInDirection(pane: ISessionGridPane, direction: Direction): void;
	/** Swaps the places of two panes, each place keeping its size; other panes are left alone. Two slots also swap their order, activating `first`. */
	swapPanes(first: ISessionGridPane, second: ISessionGridPane): void;

	/** Whether the initial persisted visible-session restore has settled. */
	readonly initialRestoreComplete: IObservable<boolean>;

	/** Latest explicit navigation, including requests to an already-active empty composer. */
	readonly navigationRequest: IObservable<ISessionNavigationRequest | undefined>;

	/** Fires after a session's stickiness was toggled via {@link toggleSessionStickiness}. */
	readonly onDidToggleSessionStickiness: Event<IToggleSessionStickinessEvent>;

	/**
	 * Get all sessions from all registered providers, split into two groups:
	 * - `recent`: sessions opened in this workspace, most recently opened first,
	 *   capped at a fixed maximum.
	 * - `other`: the remaining sessions, sorted by their last update time (most
	 *   recently updated first).
	 *
	 * Used to populate the sessions picker.
	 */
	getRecentlyOpenedSessions(): IRecentlyOpenedSessions;

	/**
	 * Synchronously select an existing session as active and show it in the grid
	 * without waiting for its provider-backed state to load.
	 */
	showSession(sessionResource: URI, options?: { preserveFocus?: boolean }): void;

	/**
	 * Select an existing session as the active session and show it in the grid.
	 * When `options.preserveFocus` is set, the session is shown without moving
	 * keyboard focus into it.
	 */
	openSession(sessionResource: URI, options?: IOpenSessionOptions): Promise<void>;

	/** Place a session to the right of a visible reference, or the last visible session, and activate it. */
	openSessionToSide(session: ISession, options?: IOpenSessionOptions & { chatResource?: URI; referenceSessionId?: string }): Promise<void>;

	/** Open a chat beside a visible reference chat, or its current group, redirecting a superseded resource first. */
	openChatToSide(session: ISession, chatResource: URI, options?: { preserveFocus?: boolean; referenceChatResource?: URI }): Promise<void>;

	/**
	 * Whether the given session may be opened, honoring workspace trust. Prompts
	 * for trust on any untrusted folder the session runs in and resolves to
	 * `false` if the user declines.
	 */
	canOpenSession(session: ISession): Promise<boolean>;

	/**
	 * Open a specific chat within a session and show it in the grid.
	 * When `options.preserveFocus` is set, the chat is shown without moving
	 * keyboard focus into it.
	 */
	openChat(session: ISession, chatUri: URI, options?: IOpenChatOptions): Promise<void>;
	/** Place a child chat in the outer grid without changing its owning session. */
	moveChatToGrid(sessionId: string, chatResource: URI, referenceSlotId: string, direction: SessionGridDirection): Promise<void>;
	/** Place a chat of the session of `pane` beside `pane` without changing provider ownership. */
	detachChat(pane: ISessionGridPane, chatResource: URI): Promise<void>;
	/** Return a standalone chat to its owning session's chat grid. */
	attachChat(session: ISession, chatResource: URI): void;

	/**
	 * Close a chat from the session view. The chat is hidden from the tab strip
	 * and can be reopened from the session header's chats dropdown. The main chat
	 * only closes with {@link ICloseChatOptions.allowMainChat}.
	 */
	closeChat(session: ISession, chat: IChat, options?: ICloseChatOptions): Promise<void>;

	/**
	 * Reopen the single most recently closed chat or session and focus it.
	 *
	 * A closed chat is un-hidden in its session. A session that was closed
	 * explicitly returns to the grid at the index it occupied; a session that
	 * was pushed out of the grid by a newly opened one takes its slot back,
	 * removing the session that replaced it.
	 *
	 * The entry is consumed, so pressing the shortcut repeatedly does not walk
	 * further back through history. No-op when nothing is remembered.
	 */
	reopenLastClosedItem(): Promise<void>;

	/**
	 * Stop remembering `session` or a chat of it as the most recently closed
	 * item, such as while deleting it can still be undone, so that reopening
	 * does not bring it back.
	 */
	forgetClosedSession(session: ISession): void;

	/**
	 * Open the new-session composer.
	 *
	 * - Without `options.folderUri`: switch to the new-session view, restoring
	 *   the pending (composed-but-not-sent) draft if one exists, otherwise
	 *   showing the empty placeholder. No-op when the empty placeholder is
	 *   already showing (no session active). Returns the restored pending
	 *   draft as `result.session`, or `undefined` when none; `trustDeclined`
	 *   is always `false`.
	 * - With `options.folderUri`: resolve the workspace and, when it requires
	 *   workspace trust, prompt for it first (single gate for every path that
	 *   creates a concrete session for a folder). If trust is declined,
	 *   returns `{ session: undefined, trustDeclined: true }` without
	 *   creating a session. Otherwise creates a concrete draft session for
	 *   that folder (via {@link ISessionsManagementService.createNewSession})
	 *   and shows it as the active session, returning it as `result.session`.
	 */
	openNewSession(options?: IOpenNewSessionOptions | IOpenNewComposerOptions, token?: CancellationToken): Promise<IOpenNewSessionResult>;

	/**
	 * Open a new **quick chat**: create a concrete workspace-less draft session
	 * (via {@link ISessionsManagementService.createQuickChat}) and show it as the
	 * active session. Returns the activated session, or `undefined` when no
	 * provider supports quick chats. Automatic fallbacks preserve pending navigation.
	 */
	openQuickChat(options?: ICreateNewSessionOptions, preserveNavigation?: boolean, preserveFocus?: boolean): ISession | undefined;

	/**
	 * Switch to the new-chat-in-session view.
	 * Adds a new chat to the session via the provider, makes it the active chat,
	 * and shows a rich input for composing a message. Pass
	 * {@link ICreateNewChatInSessionOptions.forceNew} to always create a fresh
	 * chat (e.g. when resetting the composer right after a background send).
	 */
	openNewChatInSession(session: ISession, options?: IOpenNewChatInSessionOptions): Promise<void>;

	/**
	 * Discard the pending new session and clear the active session, returning
	 * to the empty new-session placeholder.
	 */
	unsetNewSession(): void;

	/**
	 * Insert (or move) a session into the grid positioned next to a target
	 * session that is already visible. Passing `undefined` operates on the
	 * empty (new-session) slot.
	 * Supply a reference slot to target an independent chat pane.
	 */
	insertAt(session: ISession | undefined, targetSessionId: string | undefined, side: SessionGridDirection, activate?: boolean, referenceSlotId?: string): void;

	/** Prepare and atomically place sessions, moving existing leaves without replacing them. */
	openSessionsAt(sessions: readonly ISession[], referenceSessionId: string | undefined, direction: SessionGridDirection, options?: IOpenSessionsOptions): Promise<void>;
	/**
	 * Prepare `session` and open it in the slot of `targetSessionId` (`undefined` for the new-session slot), in place of what
	 * that slot shows, such as for a session dropped on the middle of its view. The slot keeps its place; a session the grid
	 * shows elsewhere moves there. The session it replaces leaves the grid and can be reopened ({@link reopenLastClosedItem}).
	 */
	openSessionInSlot(session: ISession, targetSessionId: string | undefined, options?: IOpenSessionOptions): Promise<void>;
	/** Open an ordered set in a balanced arrangement, retaining the included live views. */
	openSessionsInGrid(sessions: readonly ISession[]): Promise<void>;
	/** Opens exact chats, including multiple chats of one session, in a tiled grid. */
	openChatsInGrid(chats: readonly { readonly session: ISession; readonly chatResource: URI }[]): Promise<void>;
	/**
	 * Shows chats that move into the main window, such as those of a chat window: the first one as the active chat, the
	 * other chats of its session beside it, and the sessions of the others beside its session, keeping those the grid
	 * already shows. Only the session of the first one becomes active.
	 */
	openMovedChats(chats: readonly { readonly session: ISession; readonly chatResource: URI }[]): Promise<void>;
	arrangeSessions(): void;
	/** Gives the panes of the grid, and the chat groups of each pane, equal sizes, keeping their arrangement. */
	evenSessionSizes(): void;

	/**
	 * Toggle a session's stickiness in the grid. The session keeps its grid
	 * slot when toggled. If the session is not currently visible, it is
	 * appended to the grid as sticky.
	 */
	toggleSessionStickiness(session: ISession): void;

	/**
	 * Close a session: remove it from the grid. If it was the active one, the
	 * previous visible session becomes active; if no session remains visible,
	 * the new-session view is opened. Passing `undefined` closes the empty
	 * (new-session) slot if it is currently visible.
	 */
	closeSession(session: ISession | undefined, options?: ICloseSessionOptions): void;

	/**
	 * Close all sessions currently shown in the grid and land on the
	 * new-session view. No-op when no session is currently visible.
	 */
	closeAllSessions(): void;

	/** Moves focus into the grid's active pane: its session's chat, or the new-session composer. */
	focusActiveSession(): void;


	/**
	 * Hides `chat` of `session` from the grid while the returned disposable is not disposed, such as while a chat window
	 * shows it: its tab leaves the session's slot, and the session's slot leaves the grid when that was the only chat it
	 * showed there; its chats in panes of their own stay. Releasing it does not show the chat in the grid again. Idempotent,
	 * and safe whichever ends first, the hold or the session.
	 */
	hideChatFromGrid(session: ISession, chat: URI): IDisposable;

	/** Submit the live input in the active new-session composer. */
	submitNewSessionInput(): Promise<boolean>;

	/**
	 * Restore the sessions that were visible in the grid from persisted state.
	 * Restores their order, sticky (pinned) state and the active session,
	 * waiting until each session's provider makes it available. Falls back to
	 * the new-session view when nothing can be restored.
	 */
	restoreVisibleSessions(): Promise<void>;

	/** Navigate to the previous session in the navigation history. */
	openPreviousSession(): Promise<void>;

	/** Navigate to the next session in the navigation history. */
	openNextSession(): Promise<void>;

	/** Registers history restoration; return false without changing input when unavailable, and honor cancellation and preserveNavigation when opening. */
	registerSavedDraftOpener(opener: (draftId: string, token: CancellationToken) => Promise<boolean>): IDisposable;

	/** Identifies the current composition; preserve its history entry when clearing a draft during navigation. */
	setCurrentDraftId(draftId: string | undefined, preserveCurrentEntry?: boolean): void;
}

export const ISessionsService = createDecorator<ISessionsService>('sessionsService');

export class SessionsService extends Disposable implements ISessionsService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidToggleSessionStickiness = this._register(new Emitter<IToggleSessionStickinessEvent>());
	readonly onDidToggleSessionStickiness: Event<IToggleSessionStickinessEvent> = this._onDidToggleSessionStickiness.event;

	/** Owns the active/sticky/transient visibility model and the panes of the grid. */
	private readonly _visibility: VisibleSessions;
	private readonly _gridRequest = observableValue<SessionGridRequest | undefined>(this, undefined);
	/** The sessions of the grid's slots, in order; `undefined` for the new-session slot. */
	private readonly _slotSessions: IObservable<readonly (ISession | undefined)[]>;
	readonly panes: IObservable<readonly ISessionGridPane[]>;
	readonly slotPanes: IObservable<readonly ISessionGridPane[]>;
	readonly activePane: IObservable<ISessionGridPane | undefined>;

	/** Remembers the single most recently closed chat or session for {@link reopenLastClosedItem}. */
	private readonly _closedItems: ClosedItemHistory;

	readonly gridHost: ISessionHost;
	private readonly _initialRestoreComplete = observableValue<boolean>(this, false);
	readonly initialRestoreComplete: IObservable<boolean> = this._initialRestoreComplete;
	private readonly _navigationRequest = observableValue<ISessionNavigationRequest | undefined>(this, undefined);
	readonly navigationRequest: IObservable<ISessionNavigationRequest | undefined> = this._navigationRequest;

	private readonly _isNewChatSessionContext: IContextKey<boolean>;

	/** Cancelled on every navigation action so in-flight async opens bail out. */
	private readonly _openSessionCts = this._register(new MutableDisposable<CancellationTokenSource>());
	/**
	 * Cancellation for the in-flight {@link restoreVisibleSessions}. Kept
	 * separate from {@link _openSessionCts} so that additive new-session
	 * operations (the new-chat composer eagerly creating a draft on startup)
	 * do not abort restoring the previously visible grid. Explicit navigation
	 * to a session, or a new-session handoff with `cancelRestore`, cancels it.
	 */
	private readonly _restoreCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private _restoringGridState: ISessionGridState | undefined;
	/** The pending restore's snapshot once Reset Session Sizes evened it: pruning sessions still missing can unbalance it again. */
	private _evenedRestoringGridState: ISessionGridState | undefined;

	private readonly _sessionStates: ResourceMap<ISessionState>;
	/**
	 * Where removed sessions were shown, for a while: a session that ends by moving its chat under another session may be
	 * removed before the move is known, and its slot then goes to the session the chat moved to.
	 */
	private readonly _departedSessions = new ResourceMap<{ readonly index: number; readonly sticky: boolean; readonly activeChat: URI | undefined; readonly newSessionSlots: readonly (string | undefined)[] }>();
	private readonly _departedSessionTimeouts = this._register(new DisposableMap<URI>());
	private readonly _pendingRestoredChatResources = new ResourceMap<URI>();
	private readonly _pendingExplicitChatOpens = new ResourceMap<{ readonly chatResource: URI; readonly token: CancellationToken }>();
	private readonly _navigation: SessionsNavigation;
	private _savedDraftOpener: ((draftId: string, token: CancellationToken) => Promise<boolean>) | undefined;
	/**
	 * The single source of truth for session recency (most-recently-opened
	 * first), persisted across restarts. Both the recent-sessions picker (via
	 * {@link getRecentlyOpenedSessions}) and {@link SessionsNavigation} build on
	 * top of it.
	 */
	private readonly _recencyHistory: SessionsRecencyHistory;

	/** The active pane, and the session it showed, that focus last moved into: focus moves again when either changes. */
	private _focusedActive: { readonly pane: ISessionGridPane | undefined; readonly session: ISession | undefined } | undefined;
	/** The window that last gained focus; sticky, so the app being in the background doesn't change it. */
	private _focusedWindowId = mainWindow.vscodeWindowId;
	/** A focus the main window skipped while another window was focused; applied once when the main window next becomes active. */
	private _focusPendingForMainWindow = false;
	/** What held focus in the main window when its focus was skipped: focus that is still there did not move on its own. */
	private _focusSkippedAt: Element | null = null;

	/** The in-flight foreground send's "keep newest chat active" follow. */
	private readonly _sendFollow = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@ISessionsPartService private readonly sessionsPartService: ISessionsPartService,
		@ICustomViewService private readonly customViewService: ICustomViewService,
		@IWindowCanvasService private readonly windowCanvasService: IWindowCanvasService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@ISessionChangesStatsCache private readonly changesStatsCache: ISessionChangesStatsCache,
		@ISessionOpenTelemetryService private readonly sessionOpenTelemetryService: ISessionOpenTelemetryService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IChatHostOpenerService private readonly chatHostOpenerService: IChatHostOpenerService,
		@IHostService hostService: IHostService,
		@ISideChatPlacementService private readonly sideChatPlacementService: ISideChatPlacementService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		this._register(hostService.onDidChangeActiveWindow(windowId => this._onDidChangeActiveWindow(windowId)));
		this._register(toDisposable(() => this._focusSkippedAt = null));

		// Load persisted state
		this._sessionStates = this._loadSessionStates();

		// Visibility model — owns the panes, active/sticky/transient state, and
		// observables exposed to the UI.
		this._visibility = this._register(this.instantiationService.createInstance(
			VisibleSessions,
			session => this._restoreInitialChat(session, this._pendingChatResource(session)),
			session => this._restoreClosedChats(session),
			session => this._restoreShownRelatedChats(session),
			(replaced, index, sticky, replacedBySessionId) => this._closedItems.recordReplacedSlot(replaced, index, sticky, replacedBySessionId),
		));
		this._slotSessions = this._visibility.slotSessions;
		this.panes = this._visibility.panes;
		this.slotPanes = this._visibility.slotPanes;
		this.activePane = this._visibility.activePane;
		this._holdSideChatsFromGrid();
		this.gridHost = new SessionHost({
			kind: SessionHostKind.MainWindow,
			parent: undefined,
			session: derived(reader => this._visibility.activePane.read(reader)?.session.read(reader)),
			chat: derived(reader => this._visibility.activePane.read(reader)?.chat.read(reader)),
			contextKeyService: this.contextKeyService,
			windowId: constObservable(mainWindow.vscodeWindowId),
		});

		this._closedItems = this._register(this.instantiationService.createInstance(
			ClosedItemHistory,
			this._visibility,
			(session, chatResource) => this.openChat(session, chatResource),
		));

		// Bind active-session context keys. These reflect the visible active
		// slot (the view's `activeSession`); `isNewChatSession` also consults
		// the model's in-progress draft (`newSession`).
		this._isNewChatSessionContext = IsNewChatSessionContext.bindTo(this.contextKeyService);

		// Save on shutdown
		this._register(this.storageService.onWillSaveState(() => this._saveSessionStates()));

		// Session recency history — the single source of truth for "recently
		// opened" ordering, shared by the picker and navigation.
		this._recencyHistory = this._register(new SessionsRecencyHistory(
			this.storageService,
			this.logService,
		));

		// Session navigation history (Back/Forward) builds on the recency history.
		this._navigation = this._register(new SessionsNavigation(
			{
				openSession: (resource, options) => this._openSession(resource, options, 'history'),
				openChat: (session, resource) => this._openChatSession(session, resource, { source: 'navigation' }, 'history'),
				openNewSession: async () => { await this._openNewSession({ cancelRestore: true }, CancellationToken.None, 'history'); },
				openSavedDraft: async (draftId, token) => this._savedDraftOpener?.(draftId, token) ?? false,
			},
			this.activePane,
			this.customViewService,
			this.windowCanvasService,
			this.sessionsManagementService,
			this._recencyHistory,
			this.contextKeyService,
			this.logService,
		));
		this._register(this.sessionsManagementService.onDidChangeSessions(e => this._navigation.onDidRemoveSessions(e)));
		this._register(this.sessionsManagementService.onDidDeleteSession(session => this._recencyHistory.remove(entry => entry.kind === 'session' && this.uriIdentityService.extUri.isEqual(entry.sessionResource, session.resource))));

		this._register(autorun(reader => {
			const customViewOpen = this.customViewService.activeCustomViewOpen.read(reader);
			if (customViewOpen) {
				this._openSessionCts.value?.cancel();
				this.windowCanvasService.deactivateCanvas();
				// Like a restored canvas, a restored view is not the user's navigation.
				if (customViewOpen.source !== 'restore') {
					this._recordNavigation();
				}
			}
		}));
		this._register(autorun(reader => {
			if (this.windowCanvasService.navigationRequest.read(reader)) {
				this._openSessionCts.value?.cancel();
				this._recordNavigation();
			}
		}));

		// Keep the active-session context keys in sync with the visible active
		// slot and the model's in-progress draft. The helper reads the session's
		// observable properties via `reader`, so this autorun re-applies the keys
		// whenever any of them change.
		this._register(autorun(reader => {
			const activePane = this.activePane.read(reader);
			const activeSession = activePane?.session.read(reader);
			const newSession = this.sessionsManagementService.newSession.read(reader);
			// `isNewChatSession` is true when no active session exists, OR when the
			// active session is still the in-progress new session (created but not yet
			// sent for the first time). Scoping to the active session avoids flipping
			// into "new chat" mode while viewing a different established session.
			this._isNewChatSessionContext.set(activeSession === undefined || activeSession.sessionId === newSession?.sessionId);
			setHostSessionContextKeys(activeSession, activePane?.chat.read(reader), activePane && paneViewStateOf(activePane), this.contextKeyService, reader, this.changesStatsCache);
		}));

		// Per-active-session view reactions (archived → new-session view,
		// active-chat removed → fallback chat, persist the active chat).
		// They rebind for a new session of the same pane, such as a draft graduating, as for another pane.
		this._register(autorun(reader => {
			const activePane = this._visibility.activePane.read(reader);
			const activeSession = activePane?.session.read(reader);
			if (activePane && activeSession) {
				reader.store.add(this._activePaneViewListeners(activePane, activeSession));
			}
		}));

		// Reflect provider-level session changes onto the grid: drop removed
		// sessions and pick a fallback (or the new-session view) when the active
		// one disappears.
		this._register(this.sessionsManagementService.onDidChangeSessions(e => this._onDidChangeSessions(e)));

		// Reflect both provider session replacement (e.g. a draft graduating)
		// and pre-send draft replacement onto the same visible grid slot.
		this._register(this.sessionsManagementService.onDidReplaceSession(({ from, to, chats }) => this._onDidReplaceSession(from, to, chats)));
		this._register(this.sessionsManagementService.onDidReplaceNewDraftSession(({ from, to }) => this._onDidReplaceSession(from, to)));

		// A chat that moved to another session keeps being shown there.
		this._register(this.sessionsManagementService.onDidMoveChat(e => this._onDidMoveChat(e)));

		// While a foreground send materialises new chats, keep the newest chat
		// active in the visible slot so the user sees the chat being sent.
		this._register(this.sessionsManagementService.onWillSendRequest(session => this._startSendFollow(session)));
		this._register(this.sessionsManagementService.onDidSendRequest(({ session }) => {
			if (!this._isIndependentDraftSlotSession(session)) {
				this._sendFollow.clear();
			}
		}));

		// Drive the part: reconcile the grid and move focus into the active
		// session whenever the visible sessions or the active session change.
		// Focus does not move into the grid's initial pane.
		this._focusedActive = { pane: this._visibility.activePane.get(), session: this._visibility.activePane.get()?.session.get() };
		this._register(autorun(reader => {
			// The grid publishes its panes again with every incarnation of a session it shows, as do its panes' sessions: the
			// views of the panes bind to a replacement as the part renders the panes again.
			const panes = this._visibility.panes.read(reader);
			for (const pane of panes) {
				pane.session.read(reader);
			}
			const activePane = this._visibility.activePane.read(reader);
			const activePaneSession = activePane?.session.read(reader);
			const preserveFocus = this._visibility.activePreserveFocus.read(reader);
			const canvasNavigation = this.windowCanvasService.navigationRequest.read(reader);
			const request = this._gridRequest.read(reader);
			this.sessionsPartService.updatePanes(panes, activePane, this._visibility.getRenderedGridSlots(), request);

			// A replacement keeps the pane but changes its session, such as a draft graduating: focus moves into it again.
			if (activePane !== this._focusedActive?.pane || activePaneSession !== this._focusedActive?.session) {
				this._focusedActive = { pane: activePane, session: activePaneSession };
				// Startup restoration may populate the grid underneath an open or opening canvas.
				if (!preserveFocus && !canvasNavigation) {
					// Another window of the app holding focus (e.g. a chat window a chat just moved into) must not be pulled back to the main window.
					if (this._focusedWindowId !== mainWindow.vscodeWindowId) {
						this._skipMainWindowFocus();
					} else if (activePane) {
						this.sessionsPartService.focusPane(activePane);
					} else {
						this.sessionsPartService.focusNewSessionSlot();
					}
				}
			}
		}));

		// When a session view in the grid receives focus, promote that session
		// to the active session.
		this._register(this.sessionsPartService.onDidFocusPane(paneId => {
			const pane = this._visibility.getPane(paneId);
			if (pane) {
				this.activatePane(pane);
			}
		}));
		this._register(this.sessionsPartService.onDidInteractWithGrid(() => {
			this._cancelRestore();
			this._startOpenSession();
		}));
	}

	private _onDidReplaceSession(from: ISession, to: ISession, chats?: ResourceMap<URI>): void {
		const sessionView = this.sessionsPartService.getSessionView(from.sessionId);
		const preserveFocus = !sessionView || this.sessionsPartService.getFocusedSessionView() !== sessionView;
		this._visibility.updateSession(from, to, preserveFocus, chats);
	}

	/**
	 * Keeps showing a chat that moved to another session: the slot that showed it
	 * shows its new session instead (or that session's own slot, when it is
	 * already visible), with the chat active.
	 */
	private _rememberDepartedSession(session: ISession): void {
		const slot = this._visibility.getSlot(session.sessionId);
		const visible = this._slotPaneOf(session.sessionId);
		if (!slot || !visible) {
			return;
		}
		this._departedSessions.set(session.resource, { index: slot.index, sticky: slot.sticky, activeChat: visible.chat.get()?.resource, newSessionSlots: this._getNewSessionSlots() });
		this._departedSessionTimeouts.set(session.resource, disposableTimeout(() => {
			this._departedSessions.delete(session.resource);
			this._departedSessionTimeouts.deleteAndDispose(session.resource);
		}, DEPARTED_SESSION_PAIRING_MS));
	}

	private _onDidMoveChat(event: IChatMovedEvent): void {
		const extUri = this.uriIdentityService.extUri;
		const { from, to } = event;
		const shown = this._slotSessions.get().find(session => session && extUri.isEqual(session.resource, from.session.resource));
		if (!shown) {
			this._onDidMoveChatFromDepartedSession(event);
			return;
		}
		// The view may already have fallen back when the session dropped the chat before the move was known.
		if (!extUri.isEqual(this._slotPaneOf(shown.sessionId)?.chat.get()?.resource, from.chat) && !extUri.isEqual(this._visibility.getChatFallenBackFrom(shown), from.chat)) {
			return;
		}
		const wasActive = this._activeGridSession()?.sessionId === shown.sessionId;
		const preserveFocus = this.sessionsPartService.getFocusedSessionView() !== this.sessionsPartService.getSessionView(shown.sessionId);
		if (!this._slotSessions.get().some(session => session && extUri.isEqual(session.resource, to.session.resource))) {
			this._visibility.updateSession(shown, to.session, preserveFocus);
		}
		if (wasActive) {
			void this._openChatSession(to.session, to.chat, { preserveFocus }, 'automatic').catch(onUnexpectedError);
		} else {
			const chat = to.session.chats.get().find(candidate => extUri.isEqual(candidate.resource, to.chat));
			if (chat) {
				this._visibility.openChat(to.session, chat);
				this._visibility.setActiveChat(to.session, chat);
				this._setChatVisibilityState(to.session, chat, true);
			}
		}
	}

	/** The grid slots showing the new-session composer: the empty slot (`undefined`) and the new-session draft's. */
	private _getNewSessionSlots(): (string | undefined)[] {
		const slots: (string | undefined)[] = [];
		if (this._slotSessions.get().some(session => session === undefined)) {
			slots.push(undefined);
		}
		const draft = this.sessionsManagementService.newSession.get();
		if (draft && this._visibility.getSlot(draft.sessionId)) {
			slots.push(draft.sessionId);
		}
		return slots;
	}

	/** A session that ended by moving its shown chat under another session, and was removed before the move was known. */
	private _onDidMoveChatFromDepartedSession({ from, to }: IChatMovedEvent): void {
		const extUri = this.uriIdentityService.extUri;
		const departed = this._departedSessions.get(from.session.resource);
		if (!departed || !extUri.isEqual(departed.activeChat, from.chat)) {
			return;
		}
		this._departedSessions.delete(from.session.resource);
		this._departedSessionTimeouts.deleteAndDispose(from.session.resource);
		if (!this._slotSessions.get().some(session => session && extUri.isEqual(session.resource, to.session.resource))) {
			// Its removal may have opened the new-session fallback (the empty slot or the new-session draft) in its
			// slot: the moved chat's session takes that slot over instead of adding another.
			const fallback = this._getNewSessionSlots().filter(slotId => !departed.newSessionSlots.includes(slotId) && this._visibility.getSlot(slotId)?.index === departed.index);
			const replaced = fallback.length ? this._visibility.replaceSlot(fallback[0], to.session, departed.sticky) : false;
			if (!replaced) {
				this._visibility.insertAtIndex(to.session, departed.index, departed.sticky);
			}
		}
		void this._openChatSession(to.session, to.chat, { preserveFocus: true }, 'automatic').catch(onUnexpectedError);
	}

	/** The reactions to the active pane `pane` showing `activeSession`, the session it shows. */
	private _activePaneViewListeners(pane: ISessionGridPane, activeSession: ISession): IDisposable {
		const disposables = new DisposableStore();
		// The chat the pane shows of this session: none once the pane shows another, as these reactions go with this session.
		const paneChat = derived(reader => pane.session.read(reader) === activeSession ? pane.chat.read(reader) : undefined);
		const initialChatResource = paneChat.get()?.resource;
		let pendingRestoredChatResource: URI | undefined;
		this._pendingRestoredChatResources.delete(activeSession.resource);
		const storedResource = this._sessionStates.get(activeSession.resource)?.activeChatResource;
		const requested = this._pendingChatResource(activeSession);
		const storedActiveChatResource = !detachedChatOf(pane)
			&& !(requested && this.uriIdentityService.extUri.isEqual(initialChatResource, requested))
			&& !this._visibility.panes.get().some(candidate => candidate.session.get()?.sessionId === activeSession.sessionId && detachedChatOf(candidate)?.toString() === storedResource)
			? storedResource : undefined;
		if (storedActiveChatResource) {
			try {
				const resource = URI.parse(storedActiveChatResource);
				if (!initialChatResource || !this.uriIdentityService.extUri.isEqual(resource, initialChatResource)) {
					pendingRestoredChatResource = resource;
					this._pendingRestoredChatResources.set(activeSession.resource, resource);
				}
			} catch (error) {
				this.logService.warn('[SessionsView] Failed to restore active chat from stored session state', error);
			}
		}

		// When the active session becomes archived, return to the new-session
		// view (or the quick-chat composer for a quick chat), keeping context.
		let wasArchived = activeSession.isArchived.get();
		disposables.add(autorun(reader => {
			const isArchived = activeSession.isArchived.read(reader);
			if (isArchived && !wasArchived) {
				this._showNewSessionInPlaceOf(activeSession).catch(onUnexpectedError);
			}
			wasArchived = isArchived;
		}));

		// Track chat list changes — if the active chat is removed, fall back.
		if (activeSession.status.get() !== SessionStatus.Untitled) {
			disposables.add(autorun(reader => {
				const chats = activeSession.chats.read(reader);
				const activeChat = paneChat.read(reader);
				if (activeChat && !chats.some(c => this.uriIdentityService.extUri.isEqual(c.resource, activeChat.resource))) {
					// Fall back to the last visible (non-hidden) chat, or the main chat.
					const visible = chats.filter(c => c.interactivity.read(reader) !== ChatInteractivity.Hidden);
					const fallback = visible[visible.length - 1] ?? activeSession.mainChat.read(reader);
					if (fallback) {
						void this._openChatSession(activeSession, fallback.resource, undefined, 'automatic').catch(onUnexpectedError);
					}
				}
			}));
		}

		if (pendingRestoredChatResource) {
			disposables.add(autorun(reader => {
				const resource = pendingRestoredChatResource;
				if (!resource) {
					return;
				}
				const chat = activeSession.chats.read(reader).find(candidate =>
					this.uriIdentityService.extUri.isEqual(candidate.resource, resource));
				if (chat) {
					pendingRestoredChatResource = undefined;
					this._pendingRestoredChatResources.delete(activeSession.resource);
					const gridChat = this._gridChatFor(activeSession, chat);
					this._visibility.openChat(activeSession, gridChat);
					this._visibility.setActiveChat(activeSession, gridChat);
					this._hideRestoredMainChat(activeSession, gridChat);
				}
			}));
		}

		// Track active chat changes to persist per-session state. The visible /
		// active / sticky flags are snapshotted from the live grid at save time
		// (see `_snapshotVisibleSessionStates`); here we only remember the last
		// active chat so reopening the session restores its selected chat. The
		// chat visibility is persisted deterministically in `closeChat`/`openChat`
		// instead, so it never depends on chats being loaded or on autorun timing.
		// The main chat also shows again by itself once it is the chat shown, such
		// as when the last other chat is deleted, so that is persisted here too.
		disposables.add(autorun(reader => {
			const chat = paneChat.read(reader);
			if (chat && chat.status.read(undefined) !== SessionStatus.Untitled) {
				if (pendingRestoredChatResource && initialChatResource && this.uriIdentityService.extUri.isEqual(chat.resource, initialChatResource)) {
					return;
				}
				pendingRestoredChatResource = undefined;
				this._pendingRestoredChatResources.delete(activeSession.resource);
				const existing = this._sessionStates.get(activeSession.resource);
				this._sessionStates.set(activeSession.resource, {
					...existing,
					sessionResource: activeSession.resource.toString(),
					activeChatResource: chat.resource.toString(),
					activeChatOrigin: chat.origin?.kind,
				});
				if (this.uriIdentityService.extUri.isEqual(chat.resource, activeSession.mainChat.read(undefined).resource)) {
					this._setMainChatHidden(activeSession, false);
				}
			}
		}));

		const readMarker = new ShownChatReadMarker(this.sessionsManagementService, this.uriIdentityService.extUri);
		disposables.add(autorun(reader => {
			if (this.customViewService.activeCustomViewOpen.read(reader)) {
				readMarker.reset();
				return;
			}
			readMarker.update(activeSession, paneChat.read(reader), reader, chat => {
				const pendingExplicitChat = this._pendingExplicitChatOpens.get(activeSession.resource)?.chatResource;
				return !pendingExplicitChat || this.uriIdentityService.extUri.isEqual(chat.resource, pendingExplicitChat);
			});
		}));

		return disposables;
	}

	private _onDidChangeSessions(e: ISessionsChangeEvent): void {
		const currentActive = this._activeGridSession();
		const activeRemoved = !!currentActive && e.removed.some(r => r.sessionId === currentActive.sessionId);
		const preserveFocus = activeRemoved && this._hasFocusOutsideGrid();

		// Clean removed sessions out of the visibility model (drops their grid
		// slot and disposes their slot state). If the active session is among the
		// removed, removeMany picks a fallback active session (or clears it when
		// no slot remains); drive the open flow below so the fallback is fully
		// opened.
		if (e.removed.length) {
			for (const session of e.removed) {
				this._sessionStates.delete(session.resource);
				this._rememberDepartedSession(session);
			}
			this._visibility.removeMany(e.removed.map(r => r.sessionId), false, preserveFocus);
		}

		if (activeRemoved) {
			const fallbackPane = this._visibility.activePane.get();
			const fallback = fallbackPane?.session.get();
			const fallbackChat = detachedChatOf(fallbackPane);
			if (fallback && this.sessionsManagementService.getSession(fallback.resource)) {
				if (fallbackChat) {
					void this._openChatSession(fallback, fallbackChat, { source: 'fallback', preserveFocus }, 'automatic').catch(onUnexpectedError);
				} else {
					void this._openSession(fallback.resource, { source: 'fallback', preserveFocus }, 'automatic').catch(onUnexpectedError);
				}
			} else {
				void this._openNewSession(undefined, CancellationToken.None, 'automatic', preserveFocus).catch(onUnexpectedError);
			}
		}
	}

	/**
	 * Shows the new-session view, or the quick-chat composer for a quick chat, in place of `session`, keeping its
	 * workspace and target, such as when the session or its shown chat is marked done. Resolves once it shows, which can
	 * wait for workspace trust; it does not show once `token` is cancelled meanwhile, such as by opening another session.
	 */
	private async _showNewSessionInPlaceOf(session: ISession, token: CancellationToken = CancellationToken.None): Promise<void> {
		const preserveFocus = this._hasFocusOutsideGrid();
		if (session.isQuickChat?.get()) {
			this._openQuickChat(undefined, 'automatic', preserveFocus);
		} else {
			const folderUri = session.workspace.get()?.folders[0]?.root;
			await this._openNewSession(folderUri
				? { folderUri, ...inheritableSessionTarget(this.sessionsManagementService, session, folderUri) }
				: undefined, token, 'automatic', preserveFocus);
		}
	}

	/**
	 * Whether focus is in the main window outside the session grid, such as in the sessions list. Navigation that happens
	 * on its own, such as when the active session is archived or removed, or when the new-session composer creates its
	 * draft, leaves focus there: it moves focus into the grid only from within the grid, or when nothing has focus.
	 */
	private _hasFocusOutsideGrid(): boolean {
		if (this._focusedWindowId !== mainWindow.vscodeWindowId) {
			return false;
		}
		const focused = mainWindow.document.activeElement;
		if (!focused || focused === mainWindow.document.body) {
			return false;
		}
		return !this.sessionsPartService.getFocusedSessionView();
	}

	/**
	 * Whether activating a draft that the new-session composer creates on its own leaves focus where it is: while the
	 * new-session slot is active, the draft fills that slot in place, which moves no focus from outside the grid.
	 */
	private _keepsFocusForComposerDraft(): boolean {
		return !this._activeGridSession() && this._hasFocusOutsideGrid();
	}

	/** Whether a send is from a composer outside the main window, which never shows in the grid. */
	private _isIndependentDraftSlotSession(session: ISession): boolean {
		const owner = this.sessionsManagementService.getNewSessionOwner(session.sessionId);
		return !!owner && owner !== this.sessionsManagementService.defaultNewSessionSlot;
	}

	private _startSendFollow(session: ISession): void {
		// Neither starts nor ends the grid's follow (see the onDidSendRequest listener).
		if (this._isIndependentDraftSlotSession(session)) {
			return;
		}
		const store = new DisposableStore();
		let followId = session.sessionId;
		// A foreground send can replace the session id (draft graduating into a
		// committed session); keep following the new id.
		store.add(this.sessionsManagementService.onDidReplaceSession(({ from, to }) => {
			if (from.sessionId === followId) {
				followId = to.sessionId;
			}
		}));
		store.add(autorun(reader => {
			const activePane = this._visibility.activePane.read(reader);
			const active = activePane?.session.read(reader);
			if (activePane && active && active.sessionId === followId) {
				const chats = activePane.tabs.visibleChatTabs.read(reader);
				const lastChat = chats[chats.length - 1];
				if (lastChat) {
					this._visibility.setActiveChat(active, lastChat);
				}
			}
		}));
		this._sendFollow.value = store;
	}

	getPaneOfHost(host: ISessionHost, reader?: IReader): ISessionGridPane | undefined {
		if (host === this.gridHost) {
			return this._visibility.activePane.read(reader);
		}
		const id = this.sessionsPartService.getPaneIdOfHost(host);
		return id === undefined ? undefined : this._visibility.getPane(id, reader);
	}

	isActivePane(host: ISessionHost): boolean {
		if (host === this.gridHost) {
			return true;
		}
		const pane = this.getPaneOfHost(host);
		return !!pane && pane === this._visibility.activePane.get();
	}

	isDetachedPane(host: ISessionHost): boolean {
		return this.getPaneOfHost(host)?.kind === SessionGridPaneKind.Detached;
	}

	activatePane(pane: ISessionGridPane | undefined, preserveFocus?: boolean): void {
		if (!pane || this._isLivePane(pane)) {
			this._setActivePane(pane, preserveFocus);
		}
	}

	closePane(pane: ISessionGridPane): void {
		if (!this._isLivePane(pane)) {
			return;
		}
		const session = pane.session.get();
		const chat = detachedChatOf(pane);
		if (session && chat) {
			// A detached pane closes by attaching its chat back to its session's slot.
			this._cancelRestore();
			this._startOpenSession();
			this._visibility.attachChat(session, chat);
			return;
		}
		this.closeSession(session);
	}

	collapseToPane(pane: ISessionGridPane): void {
		if (this._isLivePane(pane)) {
			this._collapseToPane(pane);
		}
	}

	focusPaneInDirection(pane: ISessionGridPane, direction: Direction): void {
		if (!this._isLivePane(pane)) {
			return;
		}
		this._cancelRestore();
		this._startOpenSession();
		const neighbor = this.sessionsPartService.getNeighborPane(pane, direction);
		if (neighbor) {
			this.activatePane(neighbor);
			this.sessionsPartService.focusPane(neighbor);
		}
	}

	movePaneInDirection(pane: ISessionGridPane, direction: Direction, dock = false): void {
		// Like Move Editor Group, docking falls back to a neighbor across the direction: two side-by-side panes can stack.
		const directions = !dock ? [direction] : direction === Direction.Left || direction === Direction.Right
			? [direction, Direction.Up, Direction.Down] : [direction, Direction.Left, Direction.Right];
		const neighbor = this._isLivePane(pane) ? directions.map(d => this.sessionsPartService.getNeighborPane(pane, d)).find(n => !!n) : undefined;
		if (!neighbor) {
			return;
		}
		if (!dock) {
			this.swapPanes(pane, neighbor);
			return;
		}
		this._cancelRestore();
		this._startOpenSession();
		const session = pane.session.get();
		const chat = pane.chat.get();
		if (pane.kind === SessionGridPaneKind.Detached && session && chat) {
			void this.moveChatToGrid(session.sessionId, chat.resource, neighbor.id, toSessionGridDirection(direction)).catch(onUnexpectedError);
			return;
		}
		this._visibility.insertAtGridSlot(session, neighbor.id, toSessionGridDirection(direction), true);
	}

	resizePaneInDirection(pane: ISessionGridPane, direction: Direction): void {
		if (!this._isLivePane(pane)) {
			return;
		}
		this._cancelRestore();
		this._startOpenSession();
		this.sessionsPartService.resizePane(pane, direction, 40);
	}

	swapPanes(first: ISessionGridPane, second: ISessionGridPane): void {
		if (first.id === second.id || !this._isLivePane(first) || !this._isLivePane(second)) {
			return;
		}
		this._cancelRestore();
		this._startOpenSession();
		// Detached panes come after the slots in the order of the panes, whatever their places: only two slots reorder.
		const reordered = first.kind === SessionGridPaneKind.Slot && second.kind === SessionGridPaneKind.Slot;
		transaction(tx => {
			if (!reordered || this._visibility.swapSlots(first.session.get()?.sessionId, second.session.get()?.sessionId, tx)) {
				this._gridRequest.set({ type: 'swap', first: first.id, second: second.id, reordered }, tx);
			}
		});
	}

	/** Moves focus into the view of the active pane. */
	private _focusActivePane(): void {
		const pane = this._visibility.activePane.get();
		if (pane) {
			this.sessionsPartService.focusPane(pane);
		} else {
			this.sessionsPartService.focusNewSessionSlot();
		}
	}

	/**
	 * What a navigation of `session` from `from` activates: the detached pane of `session` that `from` stands for, so that
	 * it navigates within that pane and a slot for the session goes beside it; else `session`, which opens in the session's
	 * slot, replacing another slot when it has none.
	 */
	private _navigationTarget(session: ISession, from: ISessionHost | undefined): ISession | ISessionGridPane {
		const pane = from && this.getPaneOfHost(from);
		return pane?.kind === SessionGridPaneKind.Detached && pane.session.get()?.sessionId === session.sessionId ? pane : session;
	}

	/** The session of the grid's active pane: `undefined` while the new-session slot, or no pane, is active. */
	private _activeGridSession(reader?: IReader): ISession | undefined {
		return this._visibility.activePane.read(reader)?.session.read(reader);
	}

	/** The slot pane of the session `sessionId`, if the grid shows the session in a slot. */
	private _slotPaneOf(sessionId: string): ISessionGridPane | undefined {
		return this._visibility.slotPanes.get().find(pane => pane.session.get()?.sessionId === sessionId);
	}

	/**
	 * Whether `pane` is a pane the grid shows now: a pane that has left the grid, or another grid's, must not reach the
	 * members that act on a pane.
	 */
	private _isLivePane(pane: ISessionGridPane): boolean {
		return this._visibility.getPane(pane.id) === pane;
	}

	getRecentlyOpenedSessions(): IRecentlyOpenedSessions {
		const seen = new Set<string>();
		const recent: ISession[] = [];

		// Sessions in recency order (most-recently-opened first), deduplicated by
		// session so a session with multiple opened chats appears only once and
		// capped at the most recent {@link MAX_RECENTLY_OPENED_SESSIONS}.
		for (const entry of this._recencyHistory.entries) {
			if (recent.length >= MAX_RECENTLY_OPENED_SESSIONS) {
				break;
			}
			if (entry.kind !== 'session') {
				continue;
			}
			const key = entry.sessionResource.toString();
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			const session = this.sessionsManagementService.getSession(entry.sessionResource);
			if (session) {
				recent.push(session);
			}
		}

		// Sessions that have not been included in the recently opened group,
		// sorted by most recently updated first.
		const other = this.sessionsManagementService.getSessions()
			.filter(s => !seen.has(s.resource.toString()))
			.sort((a, b) => b.updatedAt.get().getTime() - a.updatedAt.get().getTime());

		return { recent, other };
	}

	/**
	 * Cancel any in-flight open-session/restore and return a fresh cancellation token.
	 */
	private _startOpenSession(): CancellationToken {
		this._openSessionCts.value?.cancel();
		const cts = new CancellationTokenSource();
		this._openSessionCts.value = cts;
		return cts.token;
	}

	private _beginNavigation(intent: SessionNavigationIntent, token: CancellationToken = CancellationToken.None, preserveNavigation = false): void {
		if (intent !== 'automatic') {
			this.windowCanvasService.cancelPendingOpen();
			if (!preserveNavigation) {
				this._recordNavigation(token);
			}
		}
	}

	private _recordNavigation(token: CancellationToken = CancellationToken.None): void {
		this._navigationRequest.set({ token }, undefined);
	}

	/**
	 * Cancel an in-flight {@link restoreVisibleSessions}. Called when the user
	 * explicitly navigates to a session, including a new-session handoff that
	 * sets `cancelRestore`, so restore stops fighting the user's choice.
	 */
	private _cancelRestore(): void {
		// `cancel()` (not just `clear()`/dispose) so the in-flight restore's
		// token actually fires cancellation and bails out; `MutableDisposable`
		// disposes the source without cancelling it.
		this._restoreCts.value?.cancel();
		this._restoreCts.clear();
		this._restoringGridState = this._evenedRestoringGridState = undefined;
	}

	/**
	 * Make the given session active in the visibility model, optionally without
	 * moving focus into it. The preserve-focus intent is published atomically
	 * with the active session by the visibility model, and the model's
	 * canonical active session is updated reactively by the mirror autorun.
	 */
	private _activate(target: ISession | ISessionGridPane | undefined, preserveFocus?: boolean, intent: SessionNavigationIntent = 'automatic'): ISession | undefined {
		const previousPane = this._visibility.activePane.get();
		const previousSession = previousPane?.session.get();
		const leavingCanvas = intent !== 'automatic' && !!this.windowCanvasService.activeCanvasOpen.get();
		transaction(tx => {
			// Dismiss the custom view atomically so its covered session is not recorded as a visit.
			if (intent !== 'automatic') {
				this.customViewService.hideCustomView(tx);
				this.windowCanvasService.deactivateCanvas(tx);
				this.layoutService.setPartHidden(false, Parts.SESSIONS_PART);
			}
			this._visibility.setActive(target, preserveFocus);
		});
		const activePane = this._visibility.activePane.get();
		const active = activePane?.session.get();
		// Activating what was active already moves no focus by itself: move it out of the canvas being left.
		if (leavingCanvas && !preserveFocus && active === previousSession && (!active || activePane === previousPane)) {
			this._focusActivePane();
		}
		return active;
	}

	openChat(session: ISession, chatUri: URI, options?: IOpenChatOptions): Promise<void> {
		return this._openChatSession(session, chatUri, options, 'explicit');
	}

	private async _openChatSession(session: ISession, chatUri: URI, options: IOpenChatOptions | undefined, intent: SessionNavigationIntent): Promise<void> {
		const t0 = Date.now();
		this._cancelRestore();
		this._beginNavigation(intent);
		const token = this._startOpenSession();
		const navigation = this._navigation.beginSessionOpen(intent, token);
		try {
			// Redirect an adopted resource before activating its session or chat.
			const resolved = await this._resolveSessionForOpen(session, chatUri);
			if (token.isCancellationRequested) {
				return;
			}
			session = resolved.session;
			chatUri = resolved.chatUri ?? chatUri;
			// A chat that another surface shows, such as a chat window, is revealed there, not shown in the grid.
			const opener = this.chatHostOpenerService.getOpenerOf(chatUri);
			if (opener) {
				navigation.complete();
				await opener.reveal(chatUri, { preserveFocus: options?.preserveFocus });
				return;
			}
			const referenceOpener = this._getOpenerShowingReference(options?.referenceChatResource, chatUri);
			if (referenceOpener) {
				navigation.complete();
				await referenceOpener.openBeside(chatUri, options!.referenceChatResource!, { preserveFocus: options?.preserveFocus });
				return;
			}
			const claimant = this.chatHostOpenerService.getOpenerFor(chatUri);
			if (claimant) {
				navigation.complete();
				await claimant.reveal(chatUri, { preserveFocus: options?.preserveFocus });
				return;
			}
			if (options?.source) {
				await this.sessionOpenTelemetryService.withOpenRequest(options.source, token, async telemetryAttempt => {
					this.sessionOpenTelemetryService.sessionResolved(
						telemetryAttempt,
						session.resource,
						session.providerId,
						this._activeGridSession()?.sessionId === session.sessionId,
						session.loading.get(),
					);
					await this._openChat(session, chatUri, options.preserveFocus, token, t0, telemetryAttempt, intent, options.from);
				});
				return;
			}
			await this._openChat(session, chatUri, options?.preserveFocus, token, t0, undefined, intent, options?.from);
		} finally {
			navigation.cancel();
		}
	}

	private async _openChat(session: ISession, chatUri: URI, preserveFocus: boolean | undefined, token: CancellationToken, startTime: number, telemetryAttempt?: ISessionOpenTelemetryAttempt, intent: SessionNavigationIntent = 'explicit', from?: ISessionHost): Promise<void> {
		const pendingOpen = { chatResource: chatUri, token };
		this._pendingExplicitChatOpens.set(session.resource, pendingOpen);
		const navigation = this._navigation.beginSessionOpen(intent, token);
		try {
			if (telemetryAttempt) {
				this.sessionOpenTelemetryService.sessionActivated(telemetryAttempt, chatUri);
			}
			this.logService.trace(`[SessionsView] openChat start uri=${chatUri.toString()} provider=${session.providerId}`);
			const opened = this._activate(this._visibility.getChatPane(session.sessionId, chatUri) ?? this._navigationTarget(session, from), preserveFocus, intent);
			if (!await waitForSessionToLoad(session, token)) {
				this.logService.trace(`[SessionsView] openChat cancelled while waiting for session to load uri=${chatUri.toString()}`);
				return;
			}
			// A side chat is claimed only once its session's chats load.
			const claimant = this.chatHostOpenerService.getOpenerFor(chatUri);
			if (claimant) {
				navigation.complete();
				await claimant.reveal(chatUri, { preserveFocus });
				return;
			}

			// Find the chat and update active chat: in the session opened, also once focus moved into another window,
			// whose session is then active.
			let chat: IChat | undefined;
			const current = this._activeGridSession();
			const activeSession = current?.sessionId === session.sessionId ? current : opened;
			if (activeSession) {
				chat = activeSession.chats.get().find(c => this.uriIdentityService.extUri.isEqual(c.resource, chatUri));
				if (chat) {
					// Opening a chat also un-hides it if it was previously closed.
					this._visibility.openChat(session, chat);
					this._visibility.setActiveChat(session, chat);
					this._setChatVisibilityState(session, chat, true);
				}
			}
			navigation.complete();
			if (telemetryAttempt) {
				if (chat) {
					this.sessionOpenTelemetryService.sessionActivated(telemetryAttempt, chat.resource);
				}
				this.sessionOpenTelemetryService.sessionLoaded(telemetryAttempt);
			}
			if (chat && intent === 'explicit' && !token.isCancellationRequested) {
				const reopening = this.sessionsPartService.getSessionView(session.sessionId)?.reopenChat(chat.resource);
				if (reopening) {
					// A retained grid view can keep loading after this navigation is superseded.
					await raceCancellation(reopening, token);
				}
			}

			if (chat && chat.status.get() === SessionStatus.Untitled) {
				this.logService.trace(`[SessionsView] openChat done total=${Date.now() - startTime}ms uri=${chatUri.toString()} path=untitled`);
				return;
			}

			this.logService.trace(`[SessionsView] openChat done total=${Date.now() - startTime}ms uri=${chatUri.toString()}`);
		} finally {
			if (this._pendingExplicitChatOpens.get(session.resource) === pendingOpen) {
				this._pendingExplicitChatOpens.delete(session.resource);
			}
			navigation.cancel();
		}
	}

	async closeChat(session: ISession, chat: IChat, options?: ICloseChatOptions): Promise<void> {
		// A chat another surface shows, such as a chat editor, closes there: the grid does not show it.
		const shownBy = this.chatHostOpenerService.getOpenerOf(chat.resource);
		if (shownBy) {
			await shownBy.close(chat.resource);
			return;
		}
		this._cancelRestore();
		const token = this._startOpenSession();
		const activePane = this._visibility.activePane.get();
		// A detached pane closes with its chat, so only the session's own slot would show another of its chats instead.
		if (options?.showNewSession && activePane?.kind === SessionGridPaneKind.Slot && activePane.session.get()?.sessionId === session.sessionId && this.uriIdentityService.extUri.isEqual(activePane.chat.get()?.resource, chat.resource)) {
			// Before closing it, which would first show another chat of the session, and the sessions list scroll to it.
			// The chat closes even when opening another session meanwhile cancels this.
			await this._showNewSessionInPlaceOf(session, token).catch(onUnexpectedError);
		}
		// Closing hides the chat from the tab strip; it stays reopenable from the
		// session header's chats dropdown.
		this._visibility.closeChat(session, chat, options);
		this._setChatVisibilityState(session, chat, false);
		if (!options?.skipHistory) {
			this._closedItems.recordClosedChat(session, chat.resource);
		}
	}

	async moveChatToGrid(sessionId: string, chatResource: URI, referenceSlotId: string, direction: SessionGridDirection): Promise<void> {
		let session = this.sessionsManagementService.getSessions().find(session => session.sessionId === sessionId);
		if (!session) {
			throw new Error(`Cannot move a chat from unavailable session '${sessionId}'`);
		}
		// Where the chat shows outside of the grid, such as a chat window it is dragged out of
		const shownBy = this.chatHostOpenerService.getOpenerOf(chatResource);
		const shownResource = chatResource;
		this._cancelRestore();
		const token = this._startOpenSession();
		const isTargetValid = () => this._visibility.getRenderedGridSlots().some(slot => slot.id === referenceSlotId);
		if (!isTargetValid()) {
			return;
		}
		let prepared: ISession[] | undefined;
		if (!this._visibility.panes.get().some(pane => pane.session.get()?.sessionId === sessionId)) {
			const resolved = await this._resolveSessionForOpen(session, chatResource);
			session = resolved.session;
			chatResource = resolved.chatUri ?? chatResource;
			prepared = await this.prepareGridSessions([session], token);
			if (!prepared || token.isCancellationRequested || !this.areGridSessionsCurrent(prepared) || !isTargetValid()) {
				return;
			}
			session = prepared[0];
		}
		const chat = session.chats.get().find(chat => this.uriIdentityService.extUri.isEqual(chat.resource, chatResource));
		if (!chat) {
			throw new Error(`Cannot move unavailable chat '${chatResource}'`);
		}
		// Once the grid can take it, the chat leaves where it shows: its window closes with its last chat. While it cannot
		// leave, such as when its close is vetoed, it stays there; when the grid changed as it left, it goes back there.
		let closed: IChatHostClosedChat | undefined;
		if (shownBy) {
			closed = await shownBy.close(shownResource);
			if (!closed) {
				return;
			}
			if (token.isCancellationRequested || !isTargetValid() || (prepared && !this.areGridSessionsCurrent(prepared))) {
				await closed.restore();
				return;
			}
		}
		if (this.uriIdentityService.extUri.isEqual(chat.resource, session.mainChat.get().resource)) {
			const slots = this._visibility.getRenderedGridSlots();
			const index = slots.findIndex(slot => slot.id === referenceSlotId);
			const target = this._visibility.panes.get()[index]?.session.get();
			const placed = () => this._visibility.panes.get().some(pane => pane.session.get()?.sessionId === session.sessionId);
			// The chat it closed shows again where it showed unless the grid took it, such as when the target went away or
			// the opening was cancelled meanwhile
			let failure: unknown;
			try {
				await this.openSessionsAt([session], target?.sessionId, direction, { referenceSlotId, forceMainChat: true });
			} catch (error) {
				failure = error;
			}
			if (closed && (failure !== undefined || !placed())) {
				await closed.restore();
			}
			if (failure !== undefined) {
				throw failure;
			}
			return;
		}
		this._visibility.moveChatToGrid(session, chat, referenceSlotId,
			direction === 'left' ? Direction.Left : direction === 'right' ? Direction.Right : direction === 'up' ? Direction.Up : Direction.Down);
		this._focusActivePane();
	}

	async detachChat(pane: ISessionGridPane, chatResource: URI): Promise<void> {
		const session = pane.session.get();
		if (!session || this.uriIdentityService.extUri.isEqual(chatResource, session.mainChat.get().resource)
			|| (pane.kind === SessionGridPaneKind.Detached && this.uriIdentityService.extUri.isEqual(chatResource, pane.chat.get()?.resource))) {
			return;
		}
		if (!this._isLivePane(pane)) {
			throw new Error(`Cannot detach a chat from unavailable pane '${session.sessionId}'`);
		}
		await this.moveChatToGrid(session.sessionId, chatResource, pane.id, 'right');
	}

	attachChat(session: ISession, chatResource: URI): void {
		this._visibility.attachChat(session, chatResource);
	}

	reopenLastClosedItem(): Promise<void> {
		this._cancelRestore();
		this._startOpenSession();
		return this._closedItems.reopenLast();
	}

	forgetClosedSession(session: ISession): void {
		this._closedItems.forgetSession(session);
	}

	/**
	 * Persist a chat's closed/open state into the session's stored view state so
	 * it survives switching the session out of the grid (which disposes its
	 * slot state) and reloads. Done synchronously on the close/open action rather
	 * than reactively from `closedChats`, which would depend on the session's
	 * chats being loaded. The main chat hides only when the view model agrees, so
	 * it follows that instead, see {@link _syncMainChatVisibilityState}.
	 */
	private _setChatVisibilityState(session: ISession, chat: IChat, visible: boolean): void {
		if (this.uriIdentityService.extUri.isEqual(chat.resource, session.mainChat.get().resource)) {
			this._syncMainChatVisibilityState(session);
			return;
		}
		const existing = this._sessionStates.get(session.resource);
		const chatResource = chat.resource.toString();
		const closedChatResources = new Set(existing?.closedChatResources);
		const openedChatResources = new Set(existing?.openedChatResources);
		if (visible) {
			closedChatResources.delete(chatResource);
			openedChatResources.add(chatResource);
		} else {
			closedChatResources.delete(chatResource);
			openedChatResources.delete(chatResource);
			if (chat.origin?.kind !== ChatOriginKind.Tool) {
				closedChatResources.add(chatResource);
			}
		}
		// A session that the grid no longer shows, such as after its shown chat was marked done, must not reopen on a closed chat.
		const keepsActiveChat = visible || existing?.activeChatResource !== chatResource;
		this._sessionStates.set(session.resource, {
			...existing,
			sessionResource: session.resource.toString(),
			activeChatResource: keepsActiveChat ? existing?.activeChatResource : undefined,
			activeChatOrigin: keepsActiveChat ? existing?.activeChatOrigin : undefined,
			closedChatResources: closedChatResources.size ? [...closedChatResources] : undefined,
			openedChatResources: openedChatResources.size ? [...openedChatResources] : undefined,
		});
		// Closing the last other chat falls back to the main chat, which shows as a tab again.
		this._syncMainChatVisibilityState(session);
	}

	/**
	 * Persist whether the main chat is hidden from the tab strip as the view model has it: it hides
	 * only when asked to and another chat remains, and shows again once it is the chat shown.
	 */
	private _syncMainChatVisibilityState(session: ISession): void {
		const { extUri } = this.uriIdentityService;
		const mainResource = session.mainChat.get().resource;
		const slot = this._slotPaneOf(session.sessionId);
		// The closed chats the view model reports are those of the chats loaded so far.
		if (slot && session.chats.get().some(chat => extUri.isEqual(chat.resource, mainResource))) {
			this._setMainChatHidden(session, slot.tabs.closedChats.get().some(chat => extUri.isEqual(chat.resource, mainResource)));
		}
	}

	private _setMainChatHidden(session: ISession, hidden: boolean): void {
		const existing = this._sessionStates.get(session.resource);
		const mainResource = session.mainChat.get().resource.toString();
		const closedChatResources = new Set(existing?.closedChatResources);
		if (closedChatResources.has(mainResource) === hidden) {
			return;
		}
		if (hidden) {
			closedChatResources.add(mainResource);
		} else {
			closedChatResources.delete(mainResource);
		}
		this._sessionStates.set(session.resource, {
			...existing,
			sessionResource: session.resource.toString(),
			closedChatResources: closedChatResources.size ? [...closedChatResources] : undefined,
		});
	}

	/**
	 * The chat a session was left on can load after the session: until then its main chat shows, closed or not, as the only
	 * chat there is. Once that chat shows, a main chat that was closed hides again, unless it was opened since.
	 */
	private _hideRestoredMainChat(session: ISession, shownChat: IChat): void {
		const mainChat = session.mainChat.get();
		if (this.uriIdentityService.extUri.isEqual(shownChat.resource, mainChat.resource)
			|| !this._sessionStates.get(session.resource)?.closedChatResources?.includes(mainChat.resource.toString())) {
			return;
		}
		this._visibility.closeChat(session, mainChat, { allowMainChat: true });
	}

	private _applyActiveChatSelection(session: ISession, options: IOpenSessionOptions | undefined): void {
		if (!options?.forceMainChat && !options?.restoreOnlySideOrToolChat) {
			return;
		}
		const state = this._sessionStates.get(session.resource);
		if (!options.forceMainChat && (state?.activeChatOrigin === ChatOriginKind.SideChat || state?.activeChatOrigin === ChatOriginKind.Tool)) {
			return;
		}
		const mainChat = session.mainChat.get();
		this._visibility.setActiveChat(session, mainChat);
		// Selecting the main chat shows it as a tab again, also in a session that is not in the grid yet.
		this._setMainChatHidden(session, false);
		this._sessionStates.set(session.resource, {
			...this._sessionStates.get(session.resource),
			sessionResource: session.resource.toString(),
			activeChatResource: mainChat.resource.toString(),
			activeChatOrigin: mainChat.origin?.kind,
		});
	}

	openSession(sessionResource: URI, options?: IOpenSessionOptions): Promise<void> {
		return this._openSession(sessionResource, options, 'explicit');
	}

	/**
	 * The chat opening `session` shows: its main chat when asked for, or as {@link _applyActiveChatSelection} selects it;
	 * else the chat the grid shows of it, or the one it showed last.
	 */
	private _chatToOpen(session: ISession, options: IOpenSessionOptions | undefined): URI {
		const origin = this._sessionStates.get(session.resource)?.activeChatOrigin;
		if (options?.forceMainChat || (options?.restoreOnlySideOrToolChat && origin !== ChatOriginKind.SideChat && origin !== ChatOriginKind.Tool)) {
			return session.mainChat.get().resource;
		}
		return (this._slotPaneOf(session.sessionId)?.chat.get() ?? this._restoreInitialChat(session)).resource;
	}

	private async _openSession(sessionResource: URI, options: IOpenSessionOptions | undefined, intent: SessionNavigationIntent): Promise<void> {
		this.logService.trace(`[SessionsView] openSession requested uri=${sessionResource.toString()}`);
		// Claim the open before resolving: resolution can take seconds for a legacy
		// Copilot CLI resource, and a newer open must win regardless of which
		// resolution finishes first.
		this._cancelRestore();
		this._beginNavigation(intent);
		const token = this._startOpenSession();
		const navigation = this._navigation.beginSessionOpen(intent, token);
		try {
			await this.sessionOpenTelemetryService.withOpenRequest(options?.source ?? 'unknown', token, async telemetryAttempt => {
				// Providers redirect superseded resources and leave unfamiliar resources unchanged.
				const resolved = await this.sessionsManagementService.resolveSessionResource(sessionResource, 'open');
				if (token.isCancellationRequested) {
					return;
				}
				const sessionData = this._getSession(resolved);
				// The chat it opens to, when another surface shows it, such as a chat window, is revealed there.
				const target = this._chatToOpen(sessionData, options);
				const shownBy = this.chatHostOpenerService.getOpenerOf(target);
				if (shownBy) {
					this.sessionOpenTelemetryService.discard(telemetryAttempt);
					await shownBy.reveal(target, { preserveFocus: options?.preserveFocus });
					return;
				}
				this._applyActiveChatSelection(sessionData, options);
				this.sessionOpenTelemetryService.sessionResolved(
					telemetryAttempt,
					sessionData.resource,
					sessionData.providerId,
					this._activeGridSession()?.sessionId === sessionData.sessionId,
					sessionData.loading.get(),
				);
				// Mount before connecting so existing loading and recovery UI can render.
				this._showSession(sessionData, options, intent);
				if (intent !== 'history') {
					navigation.complete();
				}
				const activePane = this._visibility.activePane.get();
				const activeChat = activePane?.session.get()?.sessionId === sessionData.sessionId ? activePane.chat.get() : undefined;
				const reopening = intent === 'explicit' && activeChat && !token.isCancellationRequested
					? this.sessionsPartService.getSessionView(sessionData.sessionId)?.reopenChat(activeChat.resource)
					: undefined;
				await Promise.all([
					reopening ? raceCancellation(reopening, token) : undefined,
					prepareSessionForOpen(this.sessionsProvidersService, sessionData),
				]);
				if (token.isCancellationRequested) {
					return;
				}
				await this._waitForOpenSessionToLoad(sessionData, token, telemetryAttempt);
			});
		} finally {
			navigation.cancel();
		}
	}

	showSession(sessionResource: URI, options?: { preserveFocus?: boolean }): void {
		const session = this._getSession(sessionResource);
		const target = this._chatToOpen(session, undefined);
		const shownBy = this.chatHostOpenerService.getOpenerOf(target);
		if (shownBy) {
			void shownBy.reveal(target, options).catch(onUnexpectedError);
			return;
		}
		this._cancelRestore();
		this._beginNavigation('explicit');
		this._startOpenSession();
		this._showSession(session, options);
	}

	async canOpenSession(session: ISession): Promise<boolean> {
		// Re-focusing the already-active session is not a new open, so never gate it.
		if (this._activeGridSession()?.sessionId === session.sessionId) {
			return true;
		}
		// Every folder the session operates in must be trusted before it opens, after its worktrees inherited the trust of
		// their base repository. Run from this imperative open path (not the reactive mount, whose equivalent step only runs
		// once the session is active), the prompt fires once per open and cannot loop; declining any folder leaves the
		// current session (or empty new-session slot) untouched.
		const workspace = session.workspace.get();
		return requestSessionWorkspaceTrust(workspace, () => workspace && this.sessionsManagementService.getRemoteHostLabel(workspace, session.providerId), this.workspaceTrustManagementService, this.workspaceTrustRequestService);
	}

	async openSessionToSide(session: ISession, options?: IOpenSessionOptions & { chatResource?: URI; referenceSessionId?: string }): Promise<void> {
		const referenceWasVisible = options?.referenceSessionId !== undefined && !!this._visibility.getSlot(options.referenceSessionId);
		this._cancelRestore();
		this._beginNavigation('explicit');
		const token = this._startOpenSession();
		session = this.sessionsManagementService.getSession(session.resource) ?? session;
		// Redirect a superseded resource before inserting a slot, so the side-by-side
		// view/terminal never briefly binds to the old facade.
		const resolved = await this._resolveSessionForOpen(session, options?.chatResource);
		if (token.isCancellationRequested) {
			return;
		}
		session = resolved.session;
		if (options?.chatResource && resolved.chatUri) {
			options = { ...options, chatResource: resolved.chatUri };
		}
		if (!this.areGridSessionsCurrent([session]) || !await this.canOpenSession(session) || token.isCancellationRequested || !this.areGridSessionsCurrent([session])) {
			return;
		}
		await prepareSessionForOpen(this.sessionsProvidersService, session);
		if (token.isCancellationRequested || !this.areGridSessionsCurrent([session])) {
			return;
		}
		const visible = this._slotSessions.get();
		if (referenceWasVisible && !this._visibility.getSlot(options?.referenceSessionId)) {
			return;
		}
		if (options?.forceMainChat && !options.chatResource && visible.some(candidate => candidate?.sessionId === session.sessionId)) {
			await this.openChatToSide(session, session.mainChat.get().resource, { preserveFocus: options.preserveFocus });
			return;
		}
		const reference = visible.find(candidate => candidate?.sessionId === options?.referenceSessionId) ?? visible[visible.length - 1];
		const navigation = this._navigation.beginSessionOpen('explicit', token);
		try {
			await this.sessionOpenTelemetryService.withOpenRequest(options?.source ?? 'unknown', token, async attempt => {
				if (token.isCancellationRequested || !this.areGridSessionsCurrent([session])) {
					return;
				}
				this.sessionOpenTelemetryService.sessionResolved(attempt, session.resource, session.providerId, this._activeGridSession()?.sessionId === session.sessionId, session.loading.get());
				transaction(() => {
					if (reference && reference.sessionId !== session.sessionId) {
						this._visibility.insertAt(session, reference.sessionId, 'right', false);
					}
					this._applyActiveChatSelection(session, options);
					this._showSession(session, options);
				});
				if (options?.chatResource) {
					await this._openChat(session, options.chatResource, options.preserveFocus, token, Date.now(), attempt);
				} else {
					navigation.complete();
					await this._waitForOpenSessionToLoad(session, token, attempt);
				}
			});
		} finally {
			navigation.cancel();
		}
	}

	private async prepareGridSessions(sessions: readonly ISession[], token: CancellationToken): Promise<ISession[] | undefined> {
		const result: ISession[] = [];
		const ids = new Set<string>();
		const candidates = sessions.map(candidate => this.sessionsManagementService.getSession(candidate.resource) ?? candidate);
		for (const candidate of candidates) {
			const { session } = await this._resolveSessionForOpen(candidate, undefined);
			if (token.isCancellationRequested || !this.areGridSessionsCurrent([session])) {
				return undefined;
			}
			if (ids.has(session.sessionId)) {
				continue;
			}
			if (!this._visibility.getSlot(session.sessionId)) {
				if (!await this.canOpenSession(session) || token.isCancellationRequested || !this.areGridSessionsCurrent([session])) {
					return undefined;
				}
				await prepareSessionForOpen(this.sessionsProvidersService, session);
				if (token.isCancellationRequested) {
					return undefined;
				}
			}
			ids.add(session.sessionId);
			result.push(session);
		}
		return result;
	}

	private areGridSessionsCurrent(sessions: readonly ISession[]): boolean {
		if (sessions.some(session => this.sessionsManagementService.getSession(session.resource) !== session)) {
			this.logService.trace('[SessionsView] Cancelled grid opening because a candidate was removed or replaced');
			return false;
		}
		return true;
	}

	async openSessionsAt(sessions: readonly ISession[], referenceSessionId: string | undefined, direction: SessionGridDirection, options?: IOpenSessionsOptions): Promise<void> {
		this._cancelRestore();
		this._beginNavigation('explicit');
		const token = this._startOpenSession();
		const activePane = this._visibility.activePane.get();
		const referenceSlotId = options?.referenceSlotId ?? (activePane && detachedChatOf(activePane) && activePane.session.get()?.sessionId === referenceSessionId
			? activePane.id
			: undefined);
		const prepared = await this.prepareGridSessions(sessions, token);
		const hasReference = referenceSlotId
			? this._visibility.getRenderedGridSlots().some(slot => slot.id === referenceSlotId)
			: !!this._visibility.getSlot(referenceSessionId);
		if (!prepared || token.isCancellationRequested || !hasReference || !this.areGridSessionsCurrent(prepared)) {
			return;
		}
		const primary = options?.activate === 'last' ? prepared.at(-1) : prepared[0];
		if (!primary) {
			return;
		}
		const splitMainChat = !referenceSlotId && options?.activate !== false && options?.forceMainChat && !!this._visibility.getSlot(primary.sessionId);
		const entries = prepared.filter(session => (referenceSlotId
			? this._visibility.getGridSlots()[this._slotSessions.get().findIndex(visible => visible?.sessionId === session.sessionId)]?.id !== referenceSlotId
			: session.sessionId !== referenceSessionId) && (!splitMainChat || session !== primary));
		const open = async (attempt?: ISessionOpenTelemetryAttempt): Promise<void> => {
			if (token.isCancellationRequested || !this.areGridSessionsCurrent(prepared)) {
				return;
			}
			if (attempt) {
				this.sessionOpenTelemetryService.sessionResolved(attempt, primary.resource, primary.providerId, this._activeGridSession()?.sessionId === primary.sessionId, primary.loading.get());
			}
			const navigation = splitMainChat ? this._navigation.beginSessionOpen('explicit', token) : undefined;
			try {
				transaction(tx => {
					this.customViewService.hideCustomView(tx);
					this.layoutService.setPartHidden(false, Parts.SESSIONS_PART);
					const ordered = direction === 'right' || direction === 'down' ? [...entries].reverse() : entries;
					for (const session of ordered) {
						if (referenceSlotId) {
							this._visibility.insertAtGridSlot(session, referenceSlotId, direction, false);
						} else {
							this._visibility.insertAt(session, referenceSessionId, direction, false);
						}
					}
					if (options?.activate !== false) {
						if (!splitMainChat) {
							this._applyActiveChatSelection(primary, options);
						}
						this._showSession(primary, options);
					}
				});
				if (splitMainChat) {
					await this._showChatToSide(primary, primary.mainChat.get().resource, options);
					if (token.isCancellationRequested) {
						return;
					}
					navigation?.complete();
				}
				if (options?.activate !== false && !options?.preserveFocus) {
					this._focusActivePane();
				}
				if (attempt) {
					await this._waitForOpenSessionToLoad(primary, token, attempt);
				}
			} finally {
				navigation?.cancel();
			}
		};
		if (options?.source && options.activate !== false) {
			await this.sessionOpenTelemetryService.withOpenRequest(options.source, token, open);
		} else {
			await open();
		}
	}

	async openSessionInSlot(session: ISession, targetSessionId: string | undefined, options?: IOpenSessionOptions): Promise<void> {
		this._cancelRestore();
		this._beginNavigation('explicit');
		const token = this._startOpenSession();
		const prepared = (await this.prepareGridSessions([session], token))?.[0];
		if (!prepared || token.isCancellationRequested || !this._visibility.getSlot(targetSessionId) || !this.areGridSessionsCurrent([prepared])) {
			return;
		}
		const open = async (attempt?: ISessionOpenTelemetryAttempt): Promise<void> => {
			if (token.isCancellationRequested || !this._visibility.getSlot(targetSessionId) || !this.areGridSessionsCurrent([prepared])) {
				return;
			}
			if (attempt) {
				this.sessionOpenTelemetryService.sessionResolved(attempt, prepared.resource, prepared.providerId, this._activeGridSession()?.sessionId === prepared.sessionId, prepared.loading.get());
			}
			transaction(() => {
				this._visibility.openInSlot(prepared, targetSessionId);
				this._applyActiveChatSelection(prepared, options);
				this._showSession(prepared, options);
			});
			if (!options?.preserveFocus) {
				this._focusActivePane();
			}
			if (attempt) {
				await this._waitForOpenSessionToLoad(prepared, token, attempt);
			}
		};
		if (options?.source) {
			await this.sessionOpenTelemetryService.withOpenRequest(options.source, token, open);
		} else {
			await open();
		}
	}

	async openSessionsInGrid(sessions: readonly ISession[]): Promise<void> {
		return this._openGrid(sessions.map(session => ({ session })));
	}

	async openChatsInGrid(chats: readonly { readonly session: ISession; readonly chatResource: URI }[]): Promise<void> {
		return this._openGrid(chats);
	}

	async openMovedChats(chats: readonly { readonly session: ISession; readonly chatResource: URI }[]): Promise<void> {
		const [first, ...others] = chats;
		if (!first) {
			return;
		}
		await this.openChat(first.session, first.chatResource);
		const ofOtherSessions: { readonly session: ISession; readonly chatResource: URI }[] = [];
		for (const other of others) {
			if (other.session.sessionId === first.session.sessionId) {
				await this.openChatToSide(first.session, other.chatResource, { preserveFocus: true, referenceChatResource: first.chatResource });
			} else {
				ofOtherSessions.push(other);
			}
		}
		// Placed without activating them: each would otherwise become the active session in turn.
		const toPlace = distinct(ofOtherSessions.map(other => other.session), session => session.sessionId).filter(session => !this._visibility.getSlot(session.sessionId));
		if (toPlace.length) {
			await this.openSessionsAt(toPlace, first.session.sessionId, 'right', { activate: false, preserveFocus: true });
		}
		// Each moved chat shows as a tab of its session, and stays so, such as a closed chat or a subagent the main window
		// never showed; the first moved chat of each other session is its active chat.
		const activeChatSet = new Set<string>();
		for (const moved of chats) {
			const chat = moved.session.chats.get().find(candidate => this.uriIdentityService.extUri.isEqual(candidate.resource, moved.chatResource));
			if (!chat || !this._visibility.getSlot(moved.session.sessionId)) {
				continue;
			}
			this._visibility.openChat(moved.session, chat);
			this._setChatVisibilityState(moved.session, chat, true);
			if (moved.session.sessionId !== first.session.sessionId && !activeChatSet.has(moved.session.sessionId)) {
				activeChatSet.add(moved.session.sessionId);
				this._visibility.setActiveChat(moved.session, chat);
			}
		}
	}

	private async _openGrid(targets: readonly { readonly session: ISession; readonly chatResource?: URI }[]): Promise<void> {
		this._cancelRestore();
		this._beginNavigation('explicit');
		const token = this._startOpenSession();
		const hasChats = targets.some(target => target.chatResource);
		const resolved = hasChats ? await Promise.all(targets.map(async target => {
			const { session, chatUri } = await this._resolveSessionForOpen(target.session, target.chatResource);
			return { session, chatResource: chatUri };
		})) : targets;
		if (token.isCancellationRequested || (hasChats && !this.areGridSessionsCurrent(resolved.map(target => target.session)))) {
			return;
		}
		const prepared = await this.prepareGridSessions(resolved.map(target => target.session), token);
		if (!prepared || token.isCancellationRequested || !prepared.length || !this.areGridSessionsCurrent(prepared)) {
			return;
		}
		const activePane = this._visibility.activePane.get();
		const active = activePane?.session.get();
		const activeChat = activePane?.chat.get();
		const keys = new Set<string>();
		const candidates = hasChats ? resolved : prepared.map(session => ({ session, chatResource: undefined }));
		const slots = candidates.filter(({ session, chatResource }) => {
			const key = chatResource?.toString() ?? session.sessionId;
			if (keys.has(key)) {
				return false;
			}
			keys.add(key);
			return true;
		}).map(({ session, chatResource }) => ({ session, chatResource, sticky: this._visibility.getSlot(session.sessionId)?.sticky ?? false }));
		if (slots.some(({ session, chatResource }) => chatResource && !session.chats.get().some(chat => this.uriIdentityService.extUri.isEqual(chat.resource, chatResource)))) {
			return;
		}
		transaction(tx => {
			this.customViewService.hideCustomView(tx);
			this.windowCanvasService.deactivateCanvas(tx);
			this.layoutService.setPartHidden(false, Parts.SESSIONS_PART);
			this._visibility.restoreGrid(slots, Math.max(0, slots.findIndex(({ session, chatResource }) => session.sessionId === active?.sessionId
				&& (!chatResource || this.uriIdentityService.extUri.isEqual(chatResource, activeChat?.resource)))), tx);
			this._gridRequest.set({ type: 'arrange' }, tx);
		});
	}

	arrangeSessions(): void {
		this._cancelRestore();
		this._startOpenSession();
		this._gridRequest.set({ type: 'arrange' }, undefined);
	}

	evenSessionSizes(): void {
		// The sessions a pending restore still awaits take their saved places, which a reload meanwhile keeps: even those too.
		if (this._restoringGridState) {
			evenSessionGrid(this._restoringGridState.grid.root);
			this._evenedRestoringGridState = this._restoringGridState;
		}
		this._gridRequest.set({ type: 'even' }, undefined);
	}

	/**
	 * Opens a chat to the side of its session view, redirecting a superseded
	 * resource first so a migrating session opens its adopted twin to the side
	 * rather than the old facade. Provider-neutral: the redirect is the
	 * `resolveSessionResource` hook, not a scheme check.
	 */
	async openChatToSide(session: ISession, chatResource: URI, options?: { preserveFocus?: boolean; referenceChatResource?: URI }): Promise<void> {
		this._beginNavigation('explicit');
		const token = this._startOpenSession();
		const navigation = this._navigation.beginSessionOpen('explicit', token);
		try {
			const resolved = await this._resolveSessionForOpen(session, chatResource);
			if (token.isCancellationRequested) {
				return;
			}
			session = resolved.session;
			chatResource = resolved.chatUri ?? chatResource;
			await this._showChatToSide(session, chatResource, options);
			navigation.complete();
		} finally {
			navigation.cancel();
		}
	}

	/**
	 * Returns the chat host opener, such as a chat window, that shows the chat a new chat, `chat`, was started from, so the
	 * new chat opens in that host rather than in the main window, unless its `opensBeside(chat)` returns false.
	 */
	private _getOpenerShowingReference(referenceChatResource: URI | undefined, chat: URI): IChatHostOpener | undefined {
		const opener = referenceChatResource ? this.chatHostOpenerService.getOpenerOf(referenceChatResource) : undefined;
		return opener?.opensBeside?.(chat) === false ? undefined : opener;
	}

	private async _showChatToSide(session: ISession, chatResource: URI, options?: { preserveFocus?: boolean; referenceChatResource?: URI }): Promise<void> {
		// A chat another surface shows, such as a chat window, is revealed there; a subagent chat opens beside its reference
		// chat where that surface shows it.
		const shownBy = this.chatHostOpenerService.getOpenerOf(chatResource);
		if (shownBy) {
			await shownBy.reveal(chatResource, options);
			return;
		}
		const reference = options?.referenceChatResource;
		const referenceShownBy = this._getOpenerShowingReference(reference, chatResource);
		if (reference && referenceShownBy) {
			await referenceShownBy.openBeside(chatResource, reference, options);
			return;
		}
		const claimant = this.chatHostOpenerService.getOpenerFor(chatResource);
		if (claimant) {
			await claimant.reveal(chatResource, options);
			return;
		}
		this._showSession(this._getSession(session.resource), options);
		const sessionView = this.sessionsPartService.getSessionView(session.sessionId);
		if (!sessionView) {
			throw new Error(`Unable to open chat to the side because session view '${session.sessionId}' is not mounted`);
		}
		await sessionView.openChatToSide(chatResource, options?.referenceChatResource);
	}

	/**
	 * Redirects a superseded session to its authoritative facade before it is
	 * shown (mirrors `openSession`'s URI resolution). Provider-neutral: it asks
	 * `resolveSessionResource`, which declines unfamiliar resources, rather than
	 * inspecting the provider's URI scheme. Returns the redirected session (and
	 * its main chat) when it changes, otherwise the inputs unchanged.
	 */
	private async _resolveSessionForOpen(session: ISession, chatUri: URI | undefined): Promise<{ session: ISession; chatUri: URI | undefined }> {
		const resolved = await this.sessionsManagementService.resolveSessionResource(session.resource, 'open');
		if (this.uriIdentityService.extUri.isEqual(resolved, session.resource)) {
			return { session, chatUri };
		}
		const superseding = this.sessionsManagementService.getSession(resolved);
		if (!superseding) {
			return { session, chatUri };
		}
		return { session: superseding, chatUri: chatUri ? superseding.mainChat.get().resource : undefined };
	}

	private _getSession(sessionResource: URI): ISession {
		const sessionData = this.sessionsManagementService.getSession(sessionResource);
		if (!sessionData) {
			this.logService.warn(`[SessionsView] openSession: session not found uri=${sessionResource.toString()}`);
			throw new Error(`Session with resource ${sessionResource.toString()} not found`);
		}
		return sessionData;
	}

	private _showSession(sessionData: ISession, options?: { preserveFocus?: boolean }, intent: SessionNavigationIntent = 'explicit'): void {
		const t0 = Date.now();
		this.logService.trace(`[SessionsView] openSession start uri=${sessionData.resource.toString()} provider=${sessionData.providerId}`);

		this._activate(sessionData, options?.preserveFocus, intent);
		this.logService.trace(`[SessionsView] showSession done total=${Date.now() - t0}ms uri=${sessionData.resource.toString()}`);
	}

	private async _waitForOpenSessionToLoad(sessionData: ISession, token: CancellationToken, telemetryAttempt: ISessionOpenTelemetryAttempt): Promise<void> {
		const t0 = Date.now();
		if (!await waitForSessionToLoad(sessionData, token)) {
			this.logService.trace(`[SessionsView] openSession cancelled while waiting for session to load uri=${sessionData.resource.toString()}`);
			return;
		}

		const activePane = this._visibility.activePane.get();
		const activeChat = activePane?.session.get()?.sessionId === sessionData.sessionId ? activePane.chat.get() : undefined;
		if (activeChat) {
			this.sessionOpenTelemetryService.sessionActivated(telemetryAttempt, activeChat.resource);
		}
		this.sessionOpenTelemetryService.sessionLoaded(telemetryAttempt);
		this.logService.trace(`[SessionsView] openSession loaded total=${Date.now() - t0}ms uri=${sessionData.resource.toString()}`);
	}

	unsetNewSession(): void {
		this.sessionsManagementService.discardNewSession();
		this._activate(undefined);
	}

	openNewSession(options?: IOpenNewSessionOptions | IOpenNewComposerOptions, token: CancellationToken = CancellationToken.None): Promise<IOpenNewSessionResult> {
		// The Agents window has one composer, which a request for a new one opens at its target
		return this._openNewSession(options?.newComposer ? { ...options, newComposer: undefined } : options, token, 'explicit');
	}

	registerSavedDraftOpener(opener: (draftId: string, token: CancellationToken) => Promise<boolean>): IDisposable {
		this._navigation.cancelPendingDraftOpen();
		this._savedDraftOpener = opener;
		return toDisposable(() => {
			if (this._savedDraftOpener === opener) {
				this._savedDraftOpener = undefined;
				this._navigation.cancelPendingDraftOpen();
			}
		});
	}

	setCurrentDraftId(draftId: string | undefined, preserveCurrentEntry?: boolean): void {
		this._navigation.setCurrentDraftId(draftId, preserveCurrentEntry);
	}

	private async _openNewSession(options: IOpenNewSessionOptions | undefined, token: CancellationToken, intent: SessionNavigationIntent, preserveFocus?: boolean): Promise<IOpenNewSessionResult> {
		// A draft of another slot is never shown in the grid, so it does not navigate, like a preserved custom view.
		const draftSlot = options?.draftSlot && options.draftSlot !== this.sessionsManagementService.defaultNewSessionSlot ? options.draftSlot : undefined;
		const preserveCustomView = options?.preserveCustomView || !!draftSlot;
		const background = !preserveCustomView && !!options?.background;
		if (preserveCustomView || background) {
			intent = 'automatic';
		}
		if (options?.cancelRestore) {
			this._cancelRestore();
		}
		const folderUri = options?.folderUri;
		if (folderUri) {
			// Single trust gate for every path that creates a concrete session for
			// a folder (the workspace picker dropdown, the folder Quick Pick, etc.):
			// resolve the workspace and, if it requires trust, prompt before
			// creating the session. A no-op if the folder is already trusted.
			// Resolved with the same provider `createNewSession` below will use
			// (honoring `options.providerId`), so the trust decision always
			// reflects the workspace that is actually about to be created.
			const resolved = this.sessionsManagementService.resolveWorkspace(folderUri, options?.providerId);
			if (resolved?.workspace.requiresWorkspaceTrust) {
				const trustRequest = getNewSessionTrustRequest(folderUri, options, this.environmentService);
				if (options?.promptForTrust === false) {
					const urisToCheck = trustRequest.workspaceFile ? [...trustRequest.uris, trustRequest.workspaceFile] : trustRequest.uris;
					const trustInfos = await Promise.all(urisToCheck.map(uri => this.workspaceTrustManagementService.getUriTrustInfo(uri)));
					if (token.isCancellationRequested) {
						return { session: undefined, trustDeclined: false };
					}
					if (!trustInfos.every(info => info.trusted)) {
						return { session: undefined, trustDeclined: false, trustRequired: true };
					}
				} else {
					const trusted = await this.workspaceTrustRequestService.requestResourcesTrust({
						...trustRequest,
						remoteHostLabel: this.sessionsManagementService.getRemoteHostLabel(resolved.workspace, resolved.providerId),
					});
					if (token.isCancellationRequested) {
						return { session: undefined, trustDeclined: false };
					}
					if (!trusted) {
						return { session: undefined, trustDeclined: true };
					}
				}
			}

			if (token.isCancellationRequested) {
				return { session: undefined, trustDeclined: false };
			}
			if (!preserveCustomView && !background) {
				this._beginNavigation(intent, token, options?.preserveNavigation);
				this._startOpenSession();
			}
			try {
				const session = draftSlot ? draftSlot.createNewSession(folderUri, options) : this.sessionsManagementService.createNewSession(folderUri, options);
				const discard = () => draftSlot ? draftSlot.discardNewSession(session) : this.sessionsManagementService.discardNewSession(session);
				if (options?.requireDevContainer) {
					const provider = this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
					if (!provider || !isAgentHostProvider(provider) || !provider.preferDevContainer) {
						discard();
						throw new Error(`Session provider '${session.providerId}' does not support Dev Container drafts.`);
					}
					try {
						provider.preferDevContainer(session.sessionId, { required: true });
					} catch (error) {
						discard();
						throw error;
					}
				}
				if (background) {
					this._showBackgroundDraft(session);
				} else if (!preserveCustomView) {
					this._activateOrInsert(session, options?.toSide, intent, preserveFocus ?? (!!options?.preserveNavigation && this._keepsFocusForComposerDraft()));
				}
				if (intent === 'explicit' && !options?.preserveNavigation) {
					this._navigation.recordNewSessionOpened();
				}
				return { session, trustDeclined: false, created: true };
			} catch (e) {
				// When the folder cannot be resolved (e.g. the active session's
				// workspace uses an unsupported scheme like 'unknown:/'), fall
				// through to the folder-less composer view.
				this.logService.trace(`[SessionsView] openNewSession: createNewSession failed for folder ${folderUri.toString()}, falling back to composer view`);
			}
		}

		if (preserveCustomView || background) {
			return { session: (draftSlot ?? this.sessionsManagementService).newSession.get(), trustDeclined: false };
		}

		// Without a folder (or when folder resolution failed above): switch to
		// the new-session composer view.
		// No-op when the empty new-session placeholder is active, unless opening to the side.
		if (!folderUri) {
			this._beginNavigation(intent, token, options?.preserveNavigation);
		}
		if (!this._activeGridSession() && !options?.toSide) {
			if (intent !== 'automatic') {
				if (!folderUri && !options?.preserveNavigation) {
					this._startOpenSession();
				}
				if (!options?.preserveCustomView) {
					this._activate(undefined, undefined, intent);
				}
			}
			if (intent === 'explicit' && !options?.preserveNavigation) {
				this._navigation.recordNewSessionOpened();
			}
			return { session: undefined, trustDeclined: false };
		}
		if (!folderUri) {
			this._startOpenSession();
		}

		// Restore the in-progress new session if one exists, so pickers re-derive
		// their state from the still-alive session object. Otherwise clear the
		// active session (first time / after send).
		const newSession = this.sessionsManagementService.newSession.get();

		const activeSession = this._activeGridSession();
		const targetSession = options?.toSide && newSession?.sessionId === activeSession?.sessionId
			? undefined
			: newSession;
		this._activateOrInsert(targetSession, options?.toSide, intent, options?.preserveCustomView || preserveFocus);
		if (intent === 'explicit' && !options?.preserveNavigation) {
			this._navigation.recordNewSessionOpened();
		}
		return { session: targetSession, trustDeclined: false };
	}

	/**
	 * Shows a draft replaced in the background where the composer that created it shows: in its previous draft's slot,
	 * which the replacement took already, or in the active empty new-session slot, keeping focus where it is.
	 */
	private _showBackgroundDraft(session: ISession): void {
		const activePane = this._visibility.activePane.get();
		if (this._visibility.getSlot(session.sessionId) || !activePane || activePane.session.get()) {
			return;
		}
		const emptySlotView = this.sessionsPartService.getSessionView(undefined);
		this._activate(session, !emptySlotView || this.sessionsPartService.getFocusedSessionView() !== emptySlotView);
	}

	/** Open or move beside the active session when requested, keeping a single empty slot. */
	private _activateOrInsert(session: ISession | undefined, toSide: boolean | undefined, intent: SessionNavigationIntent, preserveFocus?: boolean): void {
		const activePane = this._visibility.activePane.get();
		const activeSessionId = activePane?.session.get()?.sessionId;
		const sessionId = session?.sessionId;
		if (toSide && activeSessionId !== sessionId) {
			const visible = this._slotSessions.get();
			const reference = activePane && detachedChatOf(activePane) ? activePane.id : undefined;
			// An empty active slot has no id; fall back to the rightmost session.
			const anchorId = activeSessionId ?? visible[visible.length - 1]?.sessionId;
			if (reference || anchorId && anchorId !== sessionId) {
				transaction(tx => {
					if (intent !== 'automatic') {
						this.customViewService.hideCustomView(tx);
						this.windowCanvasService.deactivateCanvas(tx);
						this.layoutService.setPartHidden(false, Parts.SESSIONS_PART);
					}
					if (reference) {
						this._visibility.insertAtGridSlot(session, reference, 'right', true);
					} else {
						this.insertAt(session, anchorId, 'right', true);
					}
				});
				return;
			}
		}
		this._activate(session, preserveFocus, intent);
	}

	openQuickChat(options?: ICreateNewSessionOptions, preserveNavigation = false, preserveFocus?: boolean): ISession | undefined {
		return this._openQuickChat(options, preserveNavigation ? 'automatic' : 'explicit', preserveFocus);
	}

	private _openQuickChat(options: ICreateNewSessionOptions | undefined, intent: SessionNavigationIntent, preserveFocus?: boolean): ISession | undefined {
		this._beginNavigation(intent);
		this._startOpenSession();
		try {
			const session = this.sessionsManagementService.createQuickChat(options);
			return this._activate(session, preserveFocus ?? (intent === 'automatic' && this._keepsFocusForComposerDraft()), intent);
		} catch (e) {
			// No provider supports quick chats: leave whatever was visible as-is
			// rather than activating an unrelated workspace-bound draft.
			this.logService.trace(`[SessionsView] openQuickChat: createQuickChat failed: ${e}`);
			return undefined;
		}
	}

	async openNewChatInSession(session: ISession, options?: IOpenNewChatInSessionOptions): Promise<void> {
		this._cancelRestore();
		this._beginNavigation('explicit');
		const token = this._startOpenSession();
		const { from, ...createOptions } = options ?? {};
		const chat = await this.sessionsManagementService.createNewChatInSession(session, Object.keys(createOptions).length ? createOptions : undefined);
		if (!chat || token.isCancellationRequested) {
			return;
		}

		const navigation = this._navigation.beginSessionOpen('explicit', token);
		try {
			this._activate(this._navigationTarget(session, from), undefined, 'explicit');
			this._visibility.setActiveChat(session, chat);
			navigation.complete();
		} finally {
			navigation.cancel();
		}
	}

	focusActiveSession(): void {
		this._focusActivePane();
	}

	/** Makes `pane` of the grid the active pane, the new-session slot for `undefined`. */
	private _setActivePane(pane: ISessionGridPane | undefined, preserveFocus?: boolean): void {
		if (this.windowCanvasService.activeCanvasOpen.get() || pane?.session.get()?.sessionId !== this._activeGridSession()?.sessionId) {
			this._cancelRestore();
			this._startOpenSession();
			this._recordNavigation();
		}
		transaction(tx => {
			this.windowCanvasService.deactivateCanvas(tx);
			this._activate(pane, preserveFocus);
		});
	}

	async submitNewSessionInput(): Promise<boolean> {
		let activeSession = this._activeGridSession();
		if (isSessionCreated(activeSession)) {
			return false;
		}

		// The composer is not necessarily mounted in the grid (e.g. every slot
		// holds a created session), so open it before submitting into it.
		if (!this.sessionsPartService.getSessionView(activeSession)) {
			await this.openNewSession();
			activeSession = this._activeGridSession();
			if (isSessionCreated(activeSession)) {
				return false;
			}
		}

		return this.sessionsPartService.getSessionView(activeSession)?.submitInput() ?? false;
	}

	toggleSessionStickiness(session: ISession): void {
		this._cancelRestore();
		this._startOpenSession();
		const sticky = this._visibility.toggleStickiness(session);
		this._onDidToggleSessionStickiness.fire({ session, sticky });
	}

	insertAt(session: ISession | undefined, targetSessionId: string | undefined, side: SessionGridDirection, activate: boolean = true, referenceSlotId?: string): void {
		this._cancelRestore();
		this._startOpenSession();
		if (referenceSlotId) {
			this._visibility.insertAtGridSlot(session, referenceSlotId, side, activate);
		} else {
			this._visibility.insertAt(session, targetSessionId, side, activate);
		}
	}

	private _onDidChangeActiveWindow(windowId: number): void {
		this._focusedWindowId = windowId;
		if (windowId !== mainWindow.vscodeWindowId || !this._focusPendingForMainWindow) {
			return;
		}
		this._focusPendingForMainWindow = false;
		const skippedAt = this._focusSkippedAt;
		this._focusSkippedAt = null;
		// Where focus would have gone, unless the user moved it meanwhile: it is not there only when the element that held it went away or did not move since.
		const focused = mainWindow.document.activeElement;
		if (!focused || focused === mainWindow.document.body || !focused.isConnected || focused === skippedAt) {
			this._focusActivePane();
		}
	}

	private _skipMainWindowFocus(): void {
		this._focusPendingForMainWindow = true;
		this._focusSkippedAt = mainWindow.document.activeElement;
	}

	hideChatFromGrid(session: ISession, chat: URI): IDisposable {
		// The session leaves the grid too when that is the only chat it shows there. Subagent chats it does not show as
		// tabs do not keep it there: they open on demand. Only its own slot leaves: its chats in panes of their own stay.
		// Read before the hold: with the chat gone, a closed main chat shows again as the chat left, and would keep the session.
		const slot = this._slotPaneOf(session.sessionId);
		const onlyChat = !!slot && slot.tabs.visibleChatTabs.get().every(tab => this.uriIdentityService.extUri.isEqual(tab.resource, chat));
		const hold = this._visibility.hideChatFromGrid(session.sessionId, chat);
		if (onlyChat) {
			this._cancelRestore();
			this._startOpenSession();
			const activeBefore = this._visibility.activePane.get();
			const activeSessionBefore = activeBefore?.session.get();
			this._visibility.removeMany([session.sessionId], true, true);
			// An active pane that stays, such as a detached child of the session, is not removed: no focus was skipped
			const activeAfter = this._visibility.activePane.get();
			const wasActive = activeSessionBefore !== undefined && (activeAfter !== activeBefore || activeAfter?.session.get() !== activeSessionBefore);
			if (wasActive) {
				// Only a removal that changes the active pane skips focus that would otherwise move into the next one
				this._skipMainWindowFocus();
			}
			if (wasActive && !this._activeGridSession() && !this._slotSessions.get().includes(undefined)) {
				// The grid shows the new-session composer instead, without taking focus from the window.
				this._visibility.setActive(undefined, true);
			}
		}
		return hold;
	}

	closeSession(session: ISession | undefined, options?: ICloseSessionOptions): void {
		this._cancelRestore();
		this._startOpenSession();
		const sessionId = session?.sessionId;
		const visible = this._slotSessions.get();
		if (!visible.some(s => s?.sessionId === sessionId)) {
			return;
		}

		// The empty/new-session slot has no sessionId; both it and "no active
		// session" are reported by activeSession as undefined. Since we already
		// confirmed the slot is present in `visible`, undefined === undefined
		// here means the empty slot is active.
		const activeSessionId = this._activeGridSession()?.sessionId;
		const wasActive = activeSessionId === sessionId;

		// Remember the slot so Reopen Closed Chat or Session can put it back
		// exactly where it was.
		if (session && !options?.skipHistory) {
			this._closedItems.recordClosedSession(session);
		}

		// Discard the in-progress new session when its slot (or the empty slot)
		// is the one being closed; closing an unrelated session leaves it intact.
		this.sessionsManagementService.discardNewSession(session);

		this._visibility.removeMany([sessionId], true);

		if (!wasActive) {
			return;
		}

		// removeMany already picked a fallback active session (or cleared the
		// active observable when no slot remains); drive the full open flow.
		if (!this._activeGridSession()) {
			this.openNewSession();
		}
	}

	/** Removes every pane of the grid but `pane`, a live pane, without starting or cancelling navigation. */
	private _collapseToPane(pane: ISessionGridPane): void {
		const session = pane.session.get();
		if (!session && !this._slotSessions.get().includes(undefined)) {
			return;
		}
		const chatResource = detachedChatOf(pane);
		this._visibility.restoreGrid([{
			session,
			sticky: pane.sticky.get(),
			chatResource,
			// A slot keeps its grid slot by session; a detached pane keeps its own.
			gridId: chatResource ? pane.id : undefined,
		}], 0);
	}

	closeAllSessions(): void {
		this._cancelRestore();
		this._startOpenSession();
		const ids = this._visibility.panes.get().flatMap(pane => {
			const session = pane.session.get();
			return session ? [session.sessionId] : [];
		});
		if (ids.length === 0) {
			return;
		}

		this.sessionsManagementService.discardNewSession();

		// Remove every visible session in a single pass; the visibility model
		// clears the active session, which drives the grid back to the
		// new-session view via the reconcile autorun.
		this._visibility.removeMany(ids);
	}

	private _pendingChatResource(session: ISession): URI | undefined {
		const pending = this._pendingExplicitChatOpens.get(session.resource);
		return pending && !pending.token.isCancellationRequested ? pending.chatResource : undefined;
	}

	private _restoreInitialChat(session: ISession, requested?: URI): IChat {
		const chats = session.chats.get();
		// Mount the requested chat directly, before the pane starts loading the previous chat's history.
		if (requested && !session.loading.get()) {
			const chat = chats.find(c => this.uriIdentityService.extUri.isEqual(c.resource, requested));
			if (chat) {
				return this._gridChatFor(session, chat);
			}
		}
		let initialChat = chats[0] ?? session.mainChat.get();
		const sessionState = this._sessionStates.get(session.resource);
		if (sessionState?.activeChatResource) {
			try {
				const lastChatResource = URI.parse(sessionState.activeChatResource);
				const found = chats.find(c => this.uriIdentityService.extUri.isEqual(c.resource, lastChatResource));
				if (found) {
					initialChat = found;
				}
			} catch (error) {
				this.logService.warn('[SessionsView] Failed to restore active chat from stored session state', error);
			}
		}
		return this._gridChatFor(session, initialChat);
	}

	/**
	 * The chat the grid shows for `chat`: `chat` itself, or, while side chats show in the side pane, the nearest chat a side
	 * chat came from, else the main chat.
	 */
	private _gridChatFor(session: ISession, chat: IChat): IChat {
		if (!this.sideChatPlacementService.inSidePane.get()) {
			return chat;
		}
		const chats = session.chats.get();
		const visited = new Set<string>();
		while (isSideChat(chat) && !visited.has(chat.resource.toString())) {
			visited.add(chat.resource.toString());
			const parentChat = chat.origin?.parentChat;
			chat = (parentChat && chats.find(c => this.uriIdentityService.extUri.isEqual(c.resource, parentChat))) || session.mainChat.get();
		}
		return isSideChat(chat) ? session.mainChat.get() : chat;
	}

	/**
	 * Holds the side chats of the sessions the grid shows out of its chat tabs while side chats show in the side pane
	 * ({@link ISideChatPlacementService.inSidePane}), whether the side pane shows them now or not.
	 */
	private _holdSideChatsFromGrid(): void {
		const holds = this._register(new DisposableMap<string, IDisposable>());
		this._register(autorun(reader => {
			const wanted = new Map<string, { readonly sessionId: string; readonly chat: URI }>();
			if (this.sideChatPlacementService.inSidePane.read(reader)) {
				for (const pane of this._visibility.panes.read(reader)) {
					const session = pane.session.read(reader);
					for (const chat of session?.chats.read(reader) ?? []) {
						if (session && isSideChat(chat)) {
							wanted.set(`${session.sessionId}\n${chat.resource.toString()}`, { sessionId: session.sessionId, chat: chat.resource });
						}
					}
				}
			}
			for (const key of [...holds.keys()]) {
				if (!wanted.has(key)) {
					holds.deleteAndDispose(key);
				}
			}
			for (const [key, { sessionId, chat }] of wanted) {
				if (!holds.has(key)) {
					holds.set(key, this._visibility.hideChatFromGrid(sessionId, chat, { showAncestorInstead: true }));
				}
			}
		}));
	}

	/**
	 * The resource strings of chats that were closed (hidden from the tab strip)
	 * when the session was last saved, so they stay hidden across reloads. Stale
	 * URIs that no longer match a chat are harmless: the visible session
	 * intersects them with the live chat list.
	 */
	private _restoreClosedChats(session: ISession): readonly string[] {
		return this._sessionStates.get(session.resource)?.closedChatResources ?? [];
	}

	private _restoreShownRelatedChats(session: ISession): readonly string[] {
		return this._sessionStates.get(session.resource)?.openedChatResources ?? [];
	}

	private _loadSessionStates(): ResourceMap<ISessionState> {
		const map = new ResourceMap<ISessionState>();
		const raw = this.storageService.get(ACTIVE_SESSION_STATES_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return map;
		}
		try {
			const entries: ISessionState[] = JSON.parse(raw);
			for (const entry of entries) {
				const uri = URI.parse(entry.sessionResource);
				map.set(uri, entry);
			}
		} catch {
			// ignore corrupt data
		}
		return map;
	}

	private _saveSessionStates(): void {
		const entries = this._snapshotVisibleSessionStates();

		// Also persist the per-session state (closed chats, last active chat) of
		// sessions that are not currently visible, so a session switched out of
		// the grid keeps its closed-chat set across a reload. Grid-placement
		// fields are stripped so they are not restored into the grid.
		const visible = new ResourceMap<true>();
		for (const entry of entries) {
			visible.set(URI.parse(entry.sessionResource), true);
		}
		for (const [resource, state] of this._sessionStates) {
			if (visible.has(resource)) {
				continue;
			}
			entries.push({
				sessionResource: state.sessionResource,
				activeChatResource: state.activeChatResource,
				activeChatOrigin: state.activeChatOrigin,
				closedChatResources: state.closedChatResources,
				openedChatResources: state.openedChatResources,
			});
		}

		this.storageService.store(ACTIVE_SESSION_STATES_KEY, JSON.stringify(entries), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		if (this._restoringGridState) {
			// The rendered grid is only a projection until pending providers resolve.
			this.storageService.store(SESSION_GRID_STATE_KEY, JSON.stringify(this._restoringGridState), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			return;
		}
		const grid = this.sessionsPartService.getGridLayout();
		if (grid) {
			// The panes of the grid, in the order of its rendered slots: its slots, then its detached panes.
			const panes = this._visibility.panes.get();
			const visible = panes.map(pane => pane.session.get());
			const slots = this._visibility.getRenderedGridSlots();
			const activePane = this._visibility.activePane.get();
			const activeIndex = Math.max(0, panes.findIndex(pane => pane === activePane));
			const composerIndex = !isSessionCreated(visible[activeIndex]) ? activeIndex : visible.findIndex(session => !isSessionCreated(session));
			const bindings: ISessionGridState['sessions'][number][] = [];
			for (let index = 0; index < slots.length; index++) {
				const session = visible[index];
				const resource = session && isSessionCreated(session) ? session.resource.toString() : undefined;
				if (!resource && index !== composerIndex) {
					continue;
				}
				bindings.push({ id: slots[index].id, resource, chatResource: detachedChatOf(panes[index])?.toString(), sticky: resource ? panes[index].sticky.get() : false });
			}
			const projected = projectSessionGrid(grid, id => bindings.some(binding => binding.id === id) ? id : undefined);
			const active = slots[activeIndex].id;
			if (projected) {
				const state: ISessionGridState = { version: 1, grid: projected, sessions: bindings, active: bindings.some(binding => binding.id === active) ? active : bindings[0].id };
				this.storageService.store(SESSION_GRID_STATE_KEY, JSON.stringify(state), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
		}
	}

	private loadGridState(): ISessionGridState | undefined {
		const raw = this.storageService.get(SESSION_GRID_STATE_KEY, StorageScope.WORKSPACE);
		if (!raw) {
			return undefined;
		}
		try {
			const value: unknown = JSON.parse(raw);
			if (isSessionGridState(value)) {
				return value;
			}
			this.logService.warn('[SessionsView] Invalid or unsupported session grid state; restoring session order instead');
		} catch (error) {
			this.logService.warn('[SessionsView] Failed to read session grid state', error);
		}
		return undefined;
	}

	private _snapshotVisibleSessionStates(): ISessionState[] {
		const activeId = this._activeGridSession()?.sessionId;
		const visible = this._slotSessions.get();
		const entries: ISessionState[] = [];
		visible.forEach((session, index) => {
			if (!session) {
				return;
			}

			if (session.status.get() === SessionStatus.Untitled) {
				this._sessionStates.delete(session.resource);
				return;
			}

			// Keep the in-memory record up to date so the session's last active
			// chat is remembered while reopening it within this window. The
			// Chat visibility is maintained deterministically by open/close; prefer
			// persisted state over live, loaded-chat-only observables.
			const existing = this._sessionStates.get(session.resource);
			const slot = this._slotPaneOf(session.sessionId);
			const activeChat = slot?.chat.get();
			const state: ISessionState = {
				sessionResource: session.resource.toString(),
				activeChatResource: this._pendingRestoredChatResources.get(session.resource)?.toString() ?? activeChat?.resource.toString() ?? existing?.activeChatResource,
				activeChatOrigin: activeChat?.origin?.kind ?? existing?.activeChatOrigin,
				closedChatResources: existing?.closedChatResources ?? slot?.tabs.closedChats.get().map(c => c.resource.toString()) ?? [],
				openedChatResources: existing?.openedChatResources,
				visibleOrder: index,
				isSticky: slot?.sticky.get() ?? false,
				isActive: session.sessionId === activeId,
			};
			this._sessionStates.set(session.resource, state);
			entries.push(state);
		});
		return entries;
	}

	/**
	 * The persisted visible sessions, ordered left-to-right by their stored
	 * grid position.
	 */
	private _getVisibleSessionStates(): ISessionState[] {
		const states: ISessionState[] = [];
		for (const [, state] of this._sessionStates) {
			if (state.visibleOrder !== undefined) {
				states.push(state);
			}
		}
		return states.sort((a, b) => (a.visibleOrder! - b.visibleOrder!));
	}

	/**
	 * Wait for the session with the given resource to become available via its
	 * provider, resolving with the session or `undefined` if the token is
	 * cancelled before it appears. When `timeout` is given, resolves with
	 * `undefined` after that many milliseconds so a persisted session that never
	 * resurfaces (e.g. deleted while the window was closed) cannot keep restore
	 * pending — and its provider listeners alive — indefinitely.
	 */
	async restoreVisibleSessions(): Promise<void> {
		this._cancelRestore();
		const cts = new CancellationTokenSource();
		this._restoreCts.value = cts;
		try {
			await this._restoreVisibleSessions(cts.token);
		} finally {
			if (this._restoreCts.value === cts) {
				this._restoringGridState = this._evenedRestoringGridState = undefined;
				this._restoreCts.clear();
			}
			this._initialRestoreComplete.set(true, undefined);
		}
	}

	private async _restoreVisibleSessions(token: CancellationToken): Promise<void> {
		// Ordered list of slots to restore: real sessions plus, optionally, the
		// empty (new-session) slot when it was active.
		interface IRestoreTarget {
			readonly resource: URI | undefined;
			isSticky: boolean;
			isActive: boolean;
			readonly order: number;
			readonly gridId?: string;
			readonly chatResource?: URI;
		}

		const gridState = this.loadGridState();
		this._restoringGridState = gridState;
		const persisted = this._getVisibleSessionStates();
		const unresolved: IRestoreTarget[] = gridState ? gridState.sessions.map((binding, index) => ({
			resource: binding.resource ? URI.parse(binding.resource) : undefined,
			isSticky: binding.sticky,
			isActive: binding.id === gridState.active,
			order: index,
			gridId: binding.id,
			chatResource: binding.chatResource ? URI.parse(binding.chatResource) : undefined,
		})) : persisted.map(state => ({
			resource: URI.parse(state.sessionResource),
			isSticky: !!state.isSticky,
			isActive: !!state.isActive,
			order: state.visibleOrder!,
		}));
		// Redirecting a persisted slot can wait on a cold agent host. Bound the whole
		// pass so one slow slot cannot hold the entire grid blank; an unredirected
		// slot still opens, just against its persisted resource.
		const redirected: IRestoreTarget[] = await raceTimeout(Promise.all(unresolved.map(async target => ({
			// Persisted state names a session by URI, so a legacy Copilot CLI slot
			// restores through the old provider unless it is redirected here.
			...target,
			resource: target.resource ? await this.sessionsManagementService.resolveSessionResource(target.resource, 'restore') : undefined,
		}))), RESTORE_RESOLVE_BUDGET_MS) ?? unresolved;
		const targets: IRestoreTarget[] = [];
		const redirects = new Map<string, string>();
		for (const target of redirected) {
			const duplicate = targets.find(existing => this.uriIdentityService.extUri.isEqual(existing.resource, target.resource)
				&& this.uriIdentityService.extUri.isEqual(existing.chatResource, target.chatResource));
			if (duplicate) {
				duplicate.isSticky ||= target.isSticky;
				duplicate.isActive ||= target.isActive;
				if (target.gridId && duplicate.gridId) {
					redirects.set(target.gridId, duplicate.gridId);
				}
			} else {
				targets.push(target);
			}
		}

		if (token.isCancellationRequested) {
			return;
		}

		if (targets.length === 0) {
			targets.push({ resource: undefined, isSticky: false, isActive: true, order: 1 });
		}

		targets.sort((a, b) => a.order - b.order);

		let activeIdx = targets.findIndex(t => t.isActive);
		if (activeIdx < 0) {
			activeIdx = 0;
		}

		// Sessions resolved so far, indexed by their position in `targets`.
		// `null` marks the empty (new-session) slot, which has no session.
		const resolved: (ISession | null | undefined)[] = new Array(targets.length).fill(undefined);

		const restoreResolved = (preserveActive: boolean): void => {
			const slots: { session: ISession | undefined; sticky: boolean; gridId?: string; chatResource?: URI }[] = [];
			let activeIndex = -1;
			const activePane = this._visibility.activePane.get();
			const activeId = activePane?.session.get()?.sessionId;
			for (let index = 0; index < targets.length; index++) {
				const session = resolved[index];
				if (session === undefined) {
					continue;
				}
				if (preserveActive ? session?.sessionId === activeId
					&& this.uriIdentityService.extUri.isEqual(targets[index].chatResource, detachedChatOf(activePane)) : index === activeIdx) {
					activeIndex = slots.length;
				}
				slots.push({ session: session ?? undefined, sticky: targets[index].isSticky, gridId: targets[index].gridId, chatResource: targets[index].chatResource });
			}
			transaction(tx => {
				this._visibility.restoreGrid(slots, Math.max(0, activeIndex), tx);
				if (gridState) {
					const ids = new Set(slots.map(slot => slot.gridId));
					const grid = projectSessionGrid(gridState.grid, id => {
						const mapped = redirects.get(id) ?? id;
						return ids.has(mapped) ? mapped : undefined;
					});
					if (grid) {
						if (gridState === this._evenedRestoringGridState) {
							evenSessionGrid(grid.root);
						}
						this._gridRequest.set({ type: 'restore', grid }, tx);
					}
				} else if (persisted.some(state => state.gridLayout === 'grid')) {
					this._gridRequest.set({ type: 'arrange' }, tx);
				}
			});
		};

		/**
		 * Insert a resolved session into the grid next to the nearest
		 * already-placed neighbour, preserving the persisted order regardless of
		 * the order in which sessions become available. When a neighbour exists
		 * the active session is left unchanged; only in the edge case where no
		 * neighbour has been placed yet (e.g. the active target never resurfaced,
		 * so the grid laid out empty) does the first session to arrive become
		 * active as a sensible fallback.
		 */
		const place = (idx: number, session: ISession): void => {
			if (gridState) {
				resolved[idx] = session;
				restoreResolved(true);
				return;
			}
			let anchor: { id: string | undefined; side: 'left' | 'right' } | undefined;
			for (let j = idx - 1; j >= 0 && !anchor; j--) {
				const neighbour = resolved[j];
				if (neighbour !== undefined) {
					anchor = { id: neighbour?.sessionId, side: 'right' };
				}
			}
			for (let j = idx + 1; j < targets.length && !anchor; j++) {
				const neighbour = resolved[j];
				if (neighbour !== undefined) {
					anchor = { id: neighbour?.sessionId, side: 'left' };
				}
			}

			resolved[idx] = session;
			if (anchor) {
				this._visibility.insertAt(session, anchor.id, anchor.side, false);
			} else {
				this._activate(session);
			}
			if (targets[idx].isSticky) {
				this._visibility.toggleStickiness(session);
			}
		};

		// Resolve the active session first so it can act as the anchor for the
		// initial layout. The empty slot resolves immediately (the grid already
		// shows the new-session view). Load progress is surfaced per-leaf by the
		// chat view itself once the grid is laid out (mirroring how each editor
		// group owns its progress bar), so no part-wide progress is driven here.
		const activeTarget = targets[activeIdx];
		const activeSessionPromise: Promise<ISession | undefined> = activeTarget.resource
			? waitForSession(this.sessionsManagementService, this.sessionsProvidersService, activeTarget.resource, token, RESTORE_SESSION_WAIT_TIMEOUT).then(session => session ?? undefined)
			: Promise.resolve<ISession | undefined>(undefined);

		const activeSession = await activeSessionPromise;

		if (token.isCancellationRequested) {
			return;
		}
		if (activeSession) {
			const provider = this.sessionsProvidersService.getProvider(activeSession.providerId, activeSession.sessionId);
			void provider?.prepareSessionForOpen?.(activeSession, 'restore').catch(error => this.logService.warn(`[SessionsView] Failed to prepare restored session for provider '${provider.id}'`, error));
		}

		// Lay out all currently-available sessions atomically in the persisted
		// order so the grid appears in one shot rather than building up slot by
		// slot (which caused the active session to be shown alone and then
		// reflow as the others were inserted). Sessions whose provider has not
		// yet surfaced them are filled in incrementally below.
		for (let idx = 0; idx < targets.length; idx++) {
			const target = targets[idx];
			let session: ISession | null | undefined;
			if (!target.resource) {
				const draft = this.sessionsManagementService.newSession.get();
				// Workspace restoration can populate the composer before the persisted grid is applied.
				session = draft && this._slotSessions.get().some(visible => visible?.sessionId === draft.sessionId) ? draft : null;
			} else if (idx === activeIdx) {
				session = activeSession;
			} else {
				session = this.sessionsManagementService.getSession(target.resource);
			}
			if (session === undefined) {
				continue; // not yet available — placed incrementally below
			}
			resolved[idx] = session;
		}
		restoreResolved(false);

		if (token.isCancellationRequested) {
			return;
		}

		// Focus is moved into the restored active session by the reconcile
		// autorun, which observes the active-session change.

		// Place any sessions that became available later in their correct
		// positions around the already-established layout.
		await Promise.all(targets.map(async (target, idx) => {
			if (target.chatResource && target.resource && !token.isCancellationRequested) {
				const session = resolved[idx] ?? await waitForSession(this.sessionsManagementService, this.sessionsProvidersService, target.resource, token, RESTORE_SESSION_WAIT_TIMEOUT);
				if (!session || token.isCancellationRequested) {
					return;
				}
				const loading = new CancellationTokenSource(token);
				try {
					const loaded = await raceTimeout(waitForSessionToLoad(session, loading.token), RESTORE_SESSION_WAIT_TIMEOUT, () => loading.cancel());
					if (loaded && !token.isCancellationRequested) {
						resolved[idx] = session;
						restoreResolved(idx !== activeIdx);
					}
				} finally {
					loading.dispose(true);
				}
				return;
			}
			if (idx === activeIdx || !target.resource || token.isCancellationRequested || resolved[idx] !== undefined) {
				return;
			}
			const session = await waitForSession(this.sessionsManagementService, this.sessionsProvidersService, target.resource, token, RESTORE_SESSION_WAIT_TIMEOUT);
			if (!session || token.isCancellationRequested || resolved[idx] !== undefined) {
				return;
			}
			place(idx, session);
		}));
	}

	// -- Session Navigation --

	async openPreviousSession(): Promise<void> {
		await this._navigation.goBack();
	}

	async openNextSession(): Promise<void> {
		await this._navigation.goForward();
	}
}
