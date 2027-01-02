/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { disposableTimeout, Limiter, raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { isErrorWithActions, toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable, IReference } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { IArtifactModel } from '../../../../platform/artifactIntegrations/common/artifactIntegration.js';
import { derived, IObservable, IReader, ISettableObservable, observableValue, recomputeInitiallyAndOnChange, waitForState } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { hasKey } from '../../../../base/common/types.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IChatService } from '../../chat/common/chatService/chatService.js';
import { IChatSessionsService } from '../../chat/common/chatSessionsService.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
import { IChatWidgetHistoryService } from '../../chat/common/widget/chatWidgetHistoryService.js';
import { dedupeMigratedCopilotCliSessions } from '../../chat/browser/copilotCliEventsUri.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { ICanvasSessionDraft, IChatDeletedEvent, ISessionCanvasClosedEvent, ISessionChatMoveTarget, ICreateNewChatInSessionOptions, ICreateNewSessionOptions, ICreateNewSessionSlotOptions, IDeferredNewSessionRequestOptions, INewSessionDraftSlot, INewSessionRequestAcceptedEvent, INewSessionRequestDispatchedEvent, INewSessionRequestEndedEvent, IManagedSessionWorktree, IMarkSessionReadOptions, IProviderSessionType, IResolveFolderBranchesOptions, ISendRequestOptions, ISendRequestSentEvent, ISessionChange, ISessionsChangeEvent, ISessionsManagementService, NewSessionRequestOptions, WorkspaceNotTrustedError, getSessionChatOfResource } from '../common/sessionsManagement.js';
import { ISessionsProvidersChangeEvent, ISessionsProvidersService } from './sessionsProvidersService.js';
import { IChatMovedEvent, IDeleteChatOptions, type IFolderBranchInfo, type IForkChatOptions, type INestedChatWorkspace, IPreparedNewSession, NestedChatWorkspaceError, SessionMoveRefusedError, ISessionChangeEvent, ISessionChangesetOperationInvokedEvent, ISessionCreationTarget, type ISessionReplacedEvent, ISessionsProvider, type ISessionsProviderCreateSessionOptions, type SessionResourceResolveReason } from '../common/sessionsProvider.js';
import { ChatModelSource, IChat, ISession, ISessionCanvas, ISessionCanvasDefinition, ISessionWorkspace, ISideChatSelection, isActiveSessionStatus, SESSION_WORKSPACE_GROUP_REMOTE, SessionStatus, ISessionType, type SessionCanvasDefinitionSnapshot, getChatHarness } from '../../../services/sessions/common/session.js';
import type { ICanvasOpenOptions, ICanvasReference } from '../../../common/canvasReference.js';
import { getCanvasDefinitionInstanceId } from '../../canvases/common/canvas.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { localize } from '../../../../nls.js';
import { getRequestedSessionFolders } from '../common/sessionFolders.js';

/** Storage key for the last session type used to create a quick chat. */
const LAST_USED_QUICK_CHAT_SESSION_TYPE_STORAGE_KEY = 'sessions.quickChat.lastUsedSessionType';
/** How long a session started with a canvas waits for its chat to publish the canvas, which a close can supersede. */
const CANVAS_PUBLICATION_TIMEOUT_MS = 10_000;

/** The operations of {@link SessionsManagementService} a {@link NewSessionDraftSlot} delegates to. */
interface INewSessionDraftSlotOperations {
	createNewSession(slot: NewSessionDraftSlot, folderUri: URI, options: ICreateNewSessionOptions | undefined): ISession;
	createQuickChat(slot: NewSessionDraftSlot, options: ICreateNewSessionOptions | undefined): ISession;
	discardNewSession(slot: NewSessionDraftSlot, session: ISession | undefined): void;
	disposeSlot(slot: NewSessionDraftSlot): void;
}

class NewSessionDraftSlot implements INewSessionDraftSlot, IDisposable {

	constructor(
		readonly id: string,
		readonly newSession: ISettableObservable<ISession | undefined>,
		readonly readoptOnFailure: ((session: ISession) => boolean) | undefined,
		private readonly _operations: INewSessionDraftSlotOperations,
	) { }

	createNewSession(folderUri: URI, options?: ICreateNewSessionOptions): ISession {
		return this._operations.createNewSession(this, folderUri, options);
	}

	createQuickChat(options?: ICreateNewSessionOptions): ISession {
		return this._operations.createQuickChat(this, options);
	}

	discardNewSession(session?: ISession): void {
		this._operations.discardNewSession(this, session);
	}

	dispose(): void {
		this._operations.disposeSlot(this);
	}
}

/**
 * Who owns a session: a draft of a slot, or a request accepted from a slot until it ends. Kept by session id and moved
 * with the session's replacements.
 */
interface INewSessionOwnership {
	readonly owner: NewSessionDraftSlot;
	session: ISession;
	state: 'draft' | 'dispatched';
	/** Whether a failed dispatched request may become its owner's draft again; foreground requests only. */
	retry: boolean;
	/** Whether the provider removed the session while it was dispatched. */
	removed: boolean;
}

export class SessionsManagementService extends Disposable implements ISessionsManagementService {

	declare readonly _serviceBrand: undefined;

	get archivedSessionItems() { return this.chatSessionsService.archivedSessionItems; }

	acquireArchivedSessionItems(): IDisposable {
		return this.chatSessionsService.acquireArchivedSessionItems();
	}

	private readonly _onDidChangeSessions = this._register(new Emitter<ISessionsChangeEvent>());
	readonly onDidChangeSessions: Event<ISessionsChangeEvent> = this._onDidChangeSessions.event;
	private readonly _onDidChangeSession = this._register(new Emitter<readonly ISessionChange[]>());
	readonly onDidChangeSession: Event<readonly ISessionChange[]> = this._onDidChangeSession.event;
	private readonly _onDidStartSession = this._register(new Emitter<ISession>());
	readonly onDidStartSession: Event<ISession> = this._onDidStartSession.event;

	private readonly _onWillSendRequest = this._register(new Emitter<ISession>());
	readonly onWillSendRequest: Event<ISession> = this._onWillSendRequest.event;
	private readonly _onDidSendRequest = this._register(new Emitter<ISendRequestSentEvent>());
	readonly onDidSendRequest: Event<ISendRequestSentEvent> = this._onDidSendRequest.event;

	private readonly _onDidArchiveSession = this._register(new Emitter<ISession>());
	readonly onDidArchiveSession: Event<ISession> = this._onDidArchiveSession.event;
	private readonly _onDidUnarchiveSession = this._register(new Emitter<ISession>());
	readonly onDidUnarchiveSession: Event<ISession> = this._onDidUnarchiveSession.event;
	private readonly _onDidDeleteSession = this._register(new Emitter<ISession>());
	readonly onDidDeleteSession: Event<ISession> = this._onDidDeleteSession.event;
	private readonly _onDidDeleteChat = this._register(new Emitter<IChatDeletedEvent>());
	readonly onDidDeleteChat = this._onDidDeleteChat.event;
	private readonly _onDidCloseCanvas = this._register(new Emitter<ISessionCanvasClosedEvent>());
	readonly onDidCloseCanvas = this._onDidCloseCanvas.event;
	private readonly _onDidRenameChat = this._register(new Emitter<ISession>());
	readonly onDidRenameChat: Event<ISession> = this._onDidRenameChat.event;
	private readonly _onDidRenameSession = this._register(new Emitter<ISession>());
	readonly onDidRenameSession: Event<ISession> = this._onDidRenameSession.event;

	private readonly _onDidChangeSessionTypes = this._register(new Emitter<void>());
	readonly onDidChangeSessionTypes: Event<void> = this._onDidChangeSessionTypes.event;

	private readonly _onDidReplaceSession = this._register(new Emitter<ISessionReplacedEvent>());
	readonly onDidReplaceSession: Event<ISessionReplacedEvent> = this._onDidReplaceSession.event;
	private readonly _onDidMoveChat = this._register(new Emitter<IChatMovedEvent>());
	readonly onDidMoveChat: Event<IChatMovedEvent> = this._onDidMoveChat.event;
	private readonly _onDidInvokeChangesetOperation = this._register(new Emitter<ISessionChangesetOperationInvokedEvent>());
	readonly onDidInvokeChangesetOperation: Event<ISessionChangesetOperationInvokedEvent> = this._onDidInvokeChangesetOperation.event;
	private readonly _explicitlyMarkedUnreadChats = new ResourceMap<ResourceMap<number | undefined>>();

	private readonly _onDidDiscardNewSession = this._register(new Emitter<ISession>());
	readonly onDidDiscardNewSession: Event<ISession> = this._onDidDiscardNewSession.event;
	private readonly _onDidReplaceNewDraftSession = this._register(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
	readonly onDidReplaceNewDraftSession: Event<{ readonly from: ISession; readonly to: ISession }> = this._onDidReplaceNewDraftSession.event;

	private _sessionTypes: readonly ISessionType[] = [];

	/** Tracks the in-progress new session (composed but not yet sent). */
	private readonly _newSession = observableValue<ISession | undefined>(this, undefined);
	readonly newSession: IObservable<ISession | undefined> = this._newSession;

	private readonly _slotOperations: INewSessionDraftSlotOperations = {
		createNewSession: (slot, folderUri, options) => this._createNewSession(slot, folderUri, options),
		createQuickChat: (slot, options) => this._createQuickChat(slot, options),
		discardNewSession: (slot, session) => this._discardNewSession(slot, session),
		disposeSlot: slot => this._disposeSlot(slot),
	};
	private readonly _defaultSlot = new NewSessionDraftSlot('composer', this._newSession, undefined, this._slotOperations);
	readonly defaultNewSessionSlot: INewSessionDraftSlot = this._defaultSlot;
	/** The live slots: the default slot and the independent slots not yet disposed. */
	private readonly _slots = new Set<NewSessionDraftSlot>([this._defaultSlot]);
	/** Owners of drafts and of accepted requests, by session id. */
	private readonly _ownership = new Map<string, INewSessionOwnership>();
	/**
	 * The drafts whose first request is prepared in the foreground, by session id, and whether their slot let go of them
	 * meanwhile ({@link _releasePreparingDraft}).
	 */
	private readonly _preparingNewSessionRequests = new Map<string, { released: boolean }>();

	private readonly _onDidAcceptNewSessionRequest = this._register(new Emitter<INewSessionRequestAcceptedEvent>());
	readonly onDidAcceptNewSessionRequest: Event<INewSessionRequestAcceptedEvent> = this._onDidAcceptNewSessionRequest.event;
	private readonly _onDidDispatchNewSessionRequest = this._register(new Emitter<INewSessionRequestDispatchedEvent>());
	readonly onDidDispatchNewSessionRequest: Event<INewSessionRequestDispatchedEvent> = this._onDidDispatchNewSessionRequest.event;
	private readonly _onDidEndNewSessionRequest = this._register(new Emitter<INewSessionRequestEndedEvent>());
	readonly onDidEndNewSessionRequest: Event<INewSessionRequestEndedEvent> = this._onDidEndNewSessionRequest.event;

	/** Tracks the Automation dialog's in-progress session draft. */
	private readonly _automationSession = observableValue<ISession | undefined>(this, undefined);
	readonly automationSession: IObservable<ISession | undefined> = this._automationSession;

	private readonly _providerListeners = this._register(new DisposableMap<string, IDisposable>());
	private readonly _disposeCts = this._register(new CancellationTokenSource());
	private readonly _unlistedNewSessions = new ResourceMap<ISession>();
	private readonly _inFlightNewSessionRequests = new ResourceMap<{ readonly session: ISession; readonly input?: Pick<ISendRequestOptions, 'query' | 'attachedContext'>; readonly published: boolean; count: number }>();
	/**
	 * Chat resources for which this service has just kicked off a
	 * `provider.sendRequest` and will emit `_onDidSendRequest` manually after
	 * the provider call resolves. Used to suppress the duplicate event that
	 * would otherwise arrive via {@link IChatService.onDidSubmitRequest},
	 * which fires synchronously inside the same provider call.
	 */
	private readonly _pendingSendChatResources = new Set<string>();

	constructor(
		@ILogService private readonly logService: ILogService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IChatService private readonly chatService: IChatService,
		@IChatWidgetHistoryService private readonly chatWidgetHistoryService: IChatWidgetHistoryService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@INotificationService private readonly notificationService: INotificationService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
	) {
		super();

		// Subscribe to provider changes for session and session type updates
		this._register(this.sessionsProvidersService.onDidChangeProviders(e => {
			this._onProvidersChanged(e);
			this._updateSessionTypes();
		}));
		this._subscribeToProviders(this.sessionsProvidersService.getProviders({ includeSessionBackends: true }));
		this._sessionTypes = this._collectSessionTypes();

		// Mirror follow-up chat requests (sent from within an existing chat
		// widget, not through our own send paths) onto `_onDidSendRequest` so
		// downstream listeners (e.g., telemetry) can observe every user
		// request for a session, not just those initiated from the sessions
		// UI. Sends originating from {@link sendRequest} and
		// {@link sendNewChatRequest} are deduplicated via
		// {@link _pendingSendChatResources}.
		this._register(this.chatService.onDidSubmitRequest(({ chatSessionResource, message, attachedContext }) => {
			if (this._pendingSendChatResources.has(chatSessionResource.toString())) {
				return;
			}
			const ownedChat = this.getSessionForChatResource(chatSessionResource);
			if (ownedChat) {
				this._onDidSendRequest.fire({
					session: ownedChat.session,
					chat: ownedChat.chat,
					isNewSession: false,
					isNewChat: false,
					options: { query: message?.text ?? '', attachedContext },
				});
			}
		}));
	}

	private _onProvidersChanged(e: ISessionsProvidersChangeEvent): void {
		for (const provider of e.removed) {
			this._providerListeners.deleteAndDispose(provider.id);
		}
		const added: ISession[] = [];
		const allAdded: ISession[] = [];
		this._subscribeToProviders(e.added, added, allAdded);
		// Provider disappearance hides sessions; reporting removals would trigger deletion cleanup.
		this._fireDidChangeSessions({ added, removed: [], changed: [] }, { added: allAdded, removed: [], changed: [] });
	}

	/** Fires the change of the listed sessions, and of each session: the same, unless a provider's listing scope hides some. */
	private _fireDidChangeSessions(listed: ISessionsChangeEvent, all: ISessionsChangeEvent = listed): void {
		this._onDidChangeSessions.fire(listed);
		this._fireDidChangeEachSession(all);
	}

	private _fireDidChangeEachSession(e: ISessionsChangeEvent): void {
		const changes: ISessionChange[] = [
			...e.added.map(session => ({ session, kind: 'added' as const })),
			...e.removed.map(session => ({ session, kind: 'removed' as const })),
			...e.changed.map(session => ({ session, kind: 'changed' as const })),
		];
		// Also an empty batch, such as a provider's invalidation of what it lists, which those waiting for a session look up again on
		this._onDidChangeSession.fire(changes);
	}

	private _subscribeToProviders(providers: readonly ISessionsProvider[], added: ISession[] = [], allAdded: ISession[] = []): ISession[] {
		for (const provider of providers) {
			// Reading can synchronously announce cache population, so seed before subscribing.
			const sessions = provider.getSessions();
			const allSessions = provider.getAllSessions?.() ?? sessions;
			if (this.sessionsProvidersService.getProvider(provider.id) !== provider) {
				continue;
			}
			const disposables = new DisposableStore();
			this._providerListeners.set(provider.id, disposables);
			added.push(...sessions);
			allAdded.push(...allSessions);
			disposables.add(provider.onDidChangeSessions(e => this.onDidChangeSessionsFromSessionsProviders(e)));
			disposables.add((provider.onDidChangeAllSessions ?? provider.onDidChangeSessions)(e => this._fireDidChangeEachSession(e)));
			disposables.add(provider.onDidMoveChat(e => this._onDidMoveChat.fire(e)));
			if (provider.onDidReplaceSession) {
				disposables.add(provider.onDidReplaceSession(e => this._handleDidReplaceSession(e)));
			}
			if (provider.onDidInvokeChangesetOperation) {
				disposables.add(provider.onDidInvokeChangesetOperation(e => this._onDidInvokeChangesetOperation.fire(e)));
			}
			if (provider.onDidChangeSessionTypes) {
				disposables.add(provider.onDidChangeSessionTypes(() => this._updateSessionTypes()));
			}
		}
		return added;
	}

	private _handleDidReplaceSession(event: ISessionReplacedEvent): void {
		const { from, to } = event;
		this._moveOwnership(from, to);
		this._explicitlyMarkedUnreadChats.delete(from.resource);
		this.chatWidgetHistoryService.moveHistory(ChatAgentLocation.Chat, from.sessionId, to.sessionId);
		// Notify the view service so it can update the visible grid slot.
		this._onDidReplaceSession.fire(event);
		// Always fire the change event so the SessionsList refreshes even when
		// the user navigated to a different session while the new one was
		// being created (which is how duplicate rows appeared in the list).
		this._fireDidChangeSessions({
			added: [],
			removed: from.sessionId === to.sessionId ? [] : [from],
			changed: [to],
		});
	}

	private onDidChangeSessionsFromSessionsProviders(e: ISessionChangeEvent): void {
		// Clear stale new session if the provider removed it. The provider
		// already disposed it, so just drop the pointer (do not dispose again).
		if (e.removed.length) {
			const removedIds = new Set(e.removed.map(r => r.sessionId));
			for (const slot of this._slots) {
				const current = slot.newSession.get();
				if (current && removedIds.has(current.sessionId)) {
					slot.newSession.set(undefined, undefined);
					this._deleteOwnership(current.sessionId, 'draft');
				}
			}
			for (const ownership of this._ownership.values()) {
				if (ownership.state === 'dispatched' && removedIds.has(ownership.session.sessionId)) {
					ownership.removed = true;
				}
			}
			const automationSession = this._automationSession.get();
			if (automationSession && e.removed.some(r => r.sessionId === automationSession.sessionId)) {
				this._automationSession.set(undefined, undefined);
			}
		}

		// The view service reacts to this event to drop removed sessions from
		// the grid and pick a fallback active session.
		this._onDidChangeSessions.fire(e);
	}

	/**
	 * Resolves a session resource to the one that should actually be opened,
	 * giving providers a chance to supersede another provider's resource (legacy
	 * Copilot CLI adoption). Falls back to `resource` when no provider claims it,
	 * so an unresolvable session still opens the way it does today.
	 */
	async resolveSessionResource(resource: URI, reason?: SessionResourceResolveReason | 'automationHistory'): Promise<URI> {
		if (reason === 'automationHistory') {
			for (const provider of this.sessionsProvidersService.getProviders({ includeSessionBackends: true })) {
				const resolved = await provider.resolveAutomationHistoryResource?.(resource);
				if (resolved) {
					return resolved;
				}
			}
			return this.getSession(resource) ? resource : this.resolveSessionResource(resource, 'open');
		}
		for (const provider of this.sessionsProvidersService.getProviders({ includeSessionBackends: true })) {
			if (!provider.resolveSessionResource) {
				continue;
			}
			try {
				const resolved = await provider.resolveSessionResource(resource, reason);
				if (resolved) {
					return resolved;
				}
			} catch (error) {
				this.logService.warn(`[SessionsManagement] provider '${provider.id}' failed to resolve ${resource.toString()}`, error);
			}
		}
		return resource;
	}

	getSessions(options?: { readonly includeHidden?: boolean }): ISession[] {		// Dedup only affects the displayed list; lookups (`getSession`,
		// `getSessionForChatResource`) use every session, unscoped and undeduped, so a hidden row can
		// still be resolved by resource, and {@link resolveSessionResource} redirects
		// it to its agent-host twin when it is opened.
		const sessions = options?.includeHidden ? this._getAllSessions() : this._getMergedSessions();
		for (const { session } of this._inFlightNewSessionRequests.values()) {
			if (!sessions.some(candidate => this.uriIdentityService.extUri.isEqual(candidate.resource, session.resource))) {
				sessions.push(session);
			}
		}
		return this._dedupeMigratedCopilotCliSessions(sessions);
	}

	getInFlightNewSessionRequests(): readonly ISession[] {
		return Array.from(this._inFlightNewSessionRequests.values(), entry => entry.session);
	}

	getInFlightNewSessionRequest(resource: URI): Pick<ISendRequestOptions, 'query' | 'attachedContext'> | undefined {
		return this._inFlightNewSessionRequests.get(resource)?.input;
	}

	private trackInFlightNewSessionRequest(session: ISession, options?: ISendRequestOptions): IDisposable {
		const entry = this._inFlightNewSessionRequests.get(session.resource);
		if (entry) {
			entry.count++;
		} else {
			const published = !this._getMergedSessions().some(candidate =>
				this.uriIdentityService.extUri.isEqual(candidate.resource, session.resource));
			this._inFlightNewSessionRequests.set(session.resource, {
				session,
				input: options ? { query: options.query, attachedContext: options.attachedContext?.slice() } : undefined,
				published,
				count: 1,
			});
			if (published) {
				this._fireDidChangeSessions({ added: [session], removed: [], changed: [] });
			}
		}

		return toDisposable(() => {
			const current = this._inFlightNewSessionRequests.get(session.resource);
			if (current?.count === 1) {
				this._inFlightNewSessionRequests.delete(session.resource);
				if (current.published) {
					const listedSession = this._getMergedSessions().find(candidate =>
						this.uriIdentityService.extUri.isEqual(candidate.resource, session.resource));
					this._fireDidChangeSessions(listedSession
						? { added: [], removed: [], changed: [listedSession] }
						: { added: [], removed: [], changed: [] });
				}
			} else if (current) {
				current.count--;
			}
		});
	}

	private _getMergedSessions(): ISession[] {
		const sessions: ISession[] = [];
		for (const provider of this.sessionsProvidersService.getProviders({ includeSessionBackends: true })) {
			sessions.push(...provider.getSessions());
		}
		return sessions;
	}

	private _getAllSessions(): ISession[] {
		const sessions: ISession[] = [];
		for (const provider of this.sessionsProvidersService.getProviders({ includeSessionBackends: true })) {
			sessions.push(...(provider.getAllSessions?.() ?? provider.getSessions()));
		}
		return sessions;
	}

	/**
	 * A legacy Copilot CLI session migrated in place to the agent host is briefly
	 * listed by BOTH the extension-host provider (`copilotcli:/<id>`) and the
	 * agent-host provider (`agent-host-copilotcli:/<id>`) for the same underlying
	 * SDK session id — the workbench agent-session model caches the stale legacy
	 * entry even after the extension stops reporting it. Drop the legacy entry so
	 * exactly one row shows per session.
	 *
	 * A legacy row that has no twin yet stays visible: opening it redirects through
	 * {@link resolveSessionResource} and adopts it, so it is never a dead end.
	 */
	private _dedupeMigratedCopilotCliSessions(sessions: ISession[]): ISession[] {
		return dedupeMigratedCopilotCliSessions(sessions, session => session.resource);
	}

	getSession(resource: URI): ISession | undefined {
		const unlistedSession = this._unlistedNewSessions.get(resource);
		if (unlistedSession) {
			return unlistedSession;
		}
		for (const provider of this.sessionsProvidersService.getProviders({ includeSessionBackends: true })) {
			const session = provider.getSession(resource);
			if (session) {
				return session;
			}
		}
		// Providers match resources exactly. Where the scheme's file system ignores path casing, also find a case variant.
		const extUri = this.uriIdentityService.extUri;
		if (extUri.ignorePathCasing(resource)) {
			return this._getAllSessions().find(s =>
				extUri.isEqual(s.resource, resource)
				|| s.previousIdentities?.some(previous => extUri.isEqual(previous.resource, resource))
			);
		}
		return undefined;
	}

	getSessionForChatResource(resource: URI, reader?: IReader): { session: ISession; chat: IChat } | undefined {
		// The first request can use a chat before its provider publishes the session.
		for (const session of [...this._getAllSessions(), ...this.getInFlightNewSessionRequests()]) {
			const chat = getSessionChatOfResource(session, resource, this.uriIdentityService.extUri, reader);
			if (chat) {
				return { session, chat };
			}
		}
		return undefined;
	}

	getSessionContextReference(resource: URI): string | undefined {
		const ownedChat = this.getSessionForChatResource(resource);
		return ownedChat ? this._getProvider(ownedChat.session)?.getSessionContextReference?.(ownedChat.chat.resource) : undefined;
	}

	getAllSessionTypes(): ISessionType[] {
		return [...this._sessionTypes];
	}

	getAllProviderSessionTypes(): IProviderSessionType[] {
		const result: IProviderSessionType[] = [];
		for (const provider of this.sessionsProvidersService.getProviders()) {
			for (const sessionType of provider.sessionTypes) {
				result.push({ providerId: provider.id, sessionType });
			}
		}
		return result;
	}

	getSessionTypesForFolder(folderUri: URI): IProviderSessionType[] {
		const result: IProviderSessionType[] = [];
		for (const provider of this.sessionsProvidersService.getProviders()) {
			if (!provider.resolveWorkspace(folderUri)) {
				continue;
			}
			for (const sessionType of provider.getSessionTypes(folderUri)) {
				result.push({ providerId: provider.id, sessionType });
			}
		}
		return result;
	}

	getQuickChatSessionTypes(): IProviderSessionType[] {
		const result: IProviderSessionType[] = [];
		for (const provider of this.sessionsProvidersService.getProviders()) {
			if (!provider.supportsQuickChats) {
				continue;
			}
			for (const sessionType of provider.sessionTypes) {
				result.push({ providerId: provider.id, sessionType });
			}
		}
		return result;
	}

	isNewSessionTargetAvailable(folderUri: URI, options?: ICreateNewSessionOptions): boolean {
		return this._isTargetAvailable(this.getSessionTypesForFolder(folderUri), options);
	}

	getNewSessionTarget(providerId: string, sessionResource: URI): ISessionCreationTarget | undefined {
		return this.sessionsProvidersService.getProvider(providerId)?.getNewSessionTarget?.(sessionResource);
	}

	isQuickChatTargetAvailable(options?: ICreateNewSessionOptions): boolean {
		return this._isTargetAvailable(this.getQuickChatSessionTypes(), options);
	}

	private _isTargetAvailable(sessionTypes: readonly IProviderSessionType[], options?: ICreateNewSessionOptions): boolean {
		return sessionTypes.some(candidate =>
			(!options?.providerId || candidate.providerId === options.providerId)
			&& (!options?.sessionTypeId || candidate.sessionType.id === options.sessionTypeId)
		);
	}

	resolveWorkspace(folderUri: URI, preferredProviderId?: string): { providerId: string; workspace: ISessionWorkspace } | undefined {
		if (preferredProviderId) {
			const preferred = this.sessionsProvidersService.getProvider(preferredProviderId);
			const workspace = preferred?.resolveWorkspace(folderUri);
			if (workspace) {
				return { providerId: preferredProviderId, workspace };
			}
		}
		for (const provider of this.sessionsProvidersService.getProviders()) {
			const workspace = provider.resolveWorkspace(folderUri);
			if (workspace) {
				return { providerId: provider.id, workspace };
			}
		}
		return undefined;
	}

	getRemoteHostLabel(workspace: ISessionWorkspace, providerId: string): string | undefined {
		if (workspace.group !== SESSION_WORKSPACE_GROUP_REMOTE) {
			return undefined;
		}
		return this.sessionsProvidersService.getProvider(providerId)?.label ?? localize('sessionsManagement.remoteAgentEnvironment', "Remote Agent Environment");
	}

	canResolveFolderBranches(folderUri: URI, options?: IResolveFolderBranchesOptions): boolean {
		return this._resolveProviderForFolderBranches(folderUri, options) !== undefined;
	}

	async resolveFolderBranches(folderUri: URI, options?: IResolveFolderBranchesOptions, token: CancellationToken = CancellationToken.None): Promise<IFolderBranchInfo | undefined> {
		const resolved = this._resolveProviderForFolderBranches(folderUri, options);
		if (!resolved) {
			return undefined;
		}
		return resolved.provider.resolveFolderBranches(folderUri, resolved.sessionTypeId, token);
	}

	private _resolveProviderForFolderBranches(
		folderUri: URI,
		options?: IResolveFolderBranchesOptions,
	): { readonly provider: ISessionsProvider & Required<Pick<ISessionsProvider, 'resolveFolderBranches'>>; readonly sessionTypeId: string } | undefined {
		const providers = this.sessionsProvidersService.getProviders();
		const resolveSessionTypeId = (candidate: ISessionsProvider): string | undefined => {
			const sessionTypes = candidate.getSessionTypes(folderUri);
			if (options?.sessionTypeId) {
				return sessionTypes.find(type => type.id === options.sessionTypeId)?.id;
			}
			return sessionTypes[0]?.id;
		};

		if (options?.providerId) {
			const provider = providers.find(candidate => candidate.id === options.providerId);
			if (!provider?.resolveFolderBranches || !provider.resolveWorkspace(folderUri)) {
				return undefined;
			}
			const sessionTypeId = resolveSessionTypeId(provider);
			return sessionTypeId ? { provider: provider as ISessionsProvider & Required<Pick<ISessionsProvider, 'resolveFolderBranches'>>, sessionTypeId } : undefined;
		}

		for (const candidate of providers) {
			if (!candidate.resolveWorkspace(folderUri)) {
				continue;
			}
			const sessionTypeId = resolveSessionTypeId(candidate);
			if (!sessionTypeId) {
				continue;
			}
			if (!candidate.resolveFolderBranches) {
				return undefined;
			}
			return { provider: candidate as ISessionsProvider & Required<Pick<ISessionsProvider, 'resolveFolderBranches'>>, sessionTypeId };
		}
		return undefined;
	}

	private _collectSessionTypes(): ISessionType[] {
		const types: ISessionType[] = [];
		const seen = new Set<string>();
		for (const provider of this.sessionsProvidersService.getProviders({ includeSessionBackends: true })) {
			for (const type of provider.sessionTypes) {
				if (!seen.has(type.id)) {
					seen.add(type.id);
					types.push(type);
				}
			}
		}
		return types;
	}

	private _updateSessionTypes(): void {
		// Always fire — the deduplicated flat list (used by surfaces that
		// only need a set of type ids) may be unchanged, but the per-folder
		// result of {@link getSessionTypesForFolder} can change whenever any
		// provider's types or the set of providers changes, because each
		// entry is keyed by (providerId × sessionType) rather than by type
		// id alone.
		this._sessionTypes = this._collectSessionTypes();
		this._onDidChangeSessionTypes.fire();
	}

	discardNewSession(session?: ISession): void {
		this._discardNewSession(this._defaultSlot, session);
	}

	private _discardNewSession(slot: NewSessionDraftSlot, session: ISession | undefined): void {
		const current = slot.newSession.get();
		if (!current) {
			return;
		}
		// When a specific session is given, only discard if it is the current
		// new session; closing an unrelated session must not drop the draft.
		if (session && session.sessionId !== current.sessionId) {
			return;
		}
		const released = this._releasePreparingDraft(slot, current);
		slot.newSession.set(undefined, undefined);
		if (released) {
			return;
		}
		this._getProvider(current)?.deleteNewSession(current.sessionId);
		// The owner stays known while listeners handle the discard.
		this._onDidDiscardNewSession.fire(current);
		this._deleteOwnership(current.sessionId, 'draft', slot);
	}

	/**
	 * Lets `slot` go of `draft` while the draft's first request is prepared in the foreground, such as when the slot gets
	 * another draft, discards its draft or is disposed: the request owns the draft already, as a request of the slot
	 * accepted in the background, and goes on. Only the request then deletes the draft, when it does not start it.
	 * Returns whether the draft is such a draft.
	 */
	private _releasePreparingDraft(slot: NewSessionDraftSlot, draft: ISession): boolean {
		const preparing = this._preparingNewSessionRequests.get(draft.sessionId);
		if (!preparing) {
			return false;
		}
		preparing.released = true;
		const ownership = this._ownership.get(draft.sessionId);
		if (ownership?.state === 'draft' && ownership.owner === slot) {
			ownership.state = 'dispatched';
			ownership.retry = false;
			this._onDidAcceptNewSessionRequest.fire({ session: draft, owner: slot, background: true });
		}
		return true;
	}

	createNewSessionSlot(options?: ICreateNewSessionSlotOptions): INewSessionDraftSlot & IDisposable {
		const slot = new NewSessionDraftSlot(generateUuid(), observableValue<ISession | undefined>(this, undefined), options?.readoptOnFailure, this._slotOperations);
		this._slots.add(slot);
		return slot;
	}

	getNewSessionOwner(sessionId: string): INewSessionDraftSlot | undefined {
		return this._ownership.get(sessionId)?.owner;
	}

	/** A disposed slot can no longer hold a draft, which nothing would release; for example after an asynchronous trust prompt. */
	private _assertLiveSlot(slot: NewSessionDraftSlot): void {
		if (!this._slots.has(slot)) {
			throw new Error('The new-session draft slot is disposed');
		}
	}

	private _disposeSlot(slot: NewSessionDraftSlot): void {
		if (slot === this._defaultSlot || !this._slots.has(slot)) {
			return;
		}
		this._discardNewSession(slot, undefined);
		this._slots.delete(slot);
	}

	/**
	 * Makes `session` the draft of `slot`, replacing (and deleting) the slot's previous draft, unless that draft's first
	 * request is being prepared, which goes on ({@link _releasePreparingDraft}).
	 */
	private _setSlotDraft(slot: NewSessionDraftSlot, session: ISession): void {
		const previousNewSession = slot.newSession.get();
		this._ownership.set(session.sessionId, { owner: slot, session, state: 'draft', retry: false, removed: false });
		// Providers no longer dispose the previous new session implicitly, so
		// dispose the one this composer just replaced. Use its own provider
		// because switching workspace can switch providers. Done after a
		// successful create so a throw leaves the previous one intact.
		if (previousNewSession && previousNewSession.sessionId !== session.sessionId && !this._releasePreparingDraft(slot, previousNewSession)) {
			this._getProvider(previousNewSession)?.deleteNewSession(previousNewSession.sessionId);
			// Terminal ownership must move before the replacement is published:
			// publishing eagerly ensures a terminal for the new draft.
			this._onDidReplaceNewDraftSession.fire({ from: previousNewSession, to: session });
			this._deleteOwnership(previousNewSession.sessionId, 'draft', slot);
		}
		slot.newSession.set(session, undefined);
	}

	/** Deletes the ownership of `sessionId` when it is in `state` (and owned by `owner`, when given). */
	private _deleteOwnership(sessionId: string, state: INewSessionOwnership['state'], owner?: NewSessionDraftSlot): void {
		const ownership = this._ownership.get(sessionId);
		if (ownership?.state === state && (!owner || ownership.owner === owner)) {
			this._ownership.delete(sessionId);
		}
	}

	/** Moves the ownership of a replaced session to its replacement. */
	private _moveOwnership(from: ISession, to: ISession): void {
		const ownership = this._ownership.get(from.sessionId);
		if (!ownership) {
			return;
		}
		ownership.session = to;
		if (from.sessionId !== to.sessionId) {
			this._ownership.set(to.sessionId, ownership);
			this._ownership.delete(from.sessionId);
		}
	}

	discardAutomationSession(session?: ISession): void {
		const current = this._automationSession.get();
		if (!current || (session && session.sessionId !== current.sessionId)) {
			return;
		}
		this._automationSession.set(undefined, undefined);
		this._getProvider(current)?.deleteNewSession(current.sessionId);
	}

	/**
	 * Resolve the provider and session type to use for a new session in the
	 * given folder. Includes that provider's resolved workspace so headless
	 * callers can enforce provider-specific trust without resolving it again.
	 */
	private _resolveProviderForNewSession(folderUri: URI, options?: ICreateNewSessionOptions): { provider: ISessionsProvider; sessionTypeId: string; workspace: ISessionWorkspace } {
		const defaultFolder = getRequestedSessionFolders(folderUri, options?.folders, options?.workspaceConfig?.folders)[0];
		if (!defaultFolder || !this.uriIdentityService.extUri.isEqual(defaultFolder, folderUri)) {
			throw new Error(`The session folder ${folderUri.toString()} is not the default folder of the session's folders.`);
		}
		const providers = this.sessionsProvidersService.getProviders();
		let provider: ISessionsProvider | undefined;
		let workspace: ISessionWorkspace | undefined;
		let sessionTypeId: string | undefined;
		const requiresWorktreeConfiguration = options?.isolationMode === 'worktree'
			|| options?.branch !== undefined
			|| options?.pullRequestUrl !== undefined;
		const resolveSessionTypeId = (candidate: ISessionsProvider): string | undefined => {
			const sessionTypes = candidate.getSessionTypes(folderUri);
			if (options?.sessionTypeId) {
				const requested = sessionTypes.find(type => type.id === options.sessionTypeId);
				return requested && (!requiresWorktreeConfiguration || requested.supportsWorktreeConfiguration === true)
					? requested.id
					: undefined;
			}
			return (requiresWorktreeConfiguration
				? sessionTypes.find(type => type.supportsWorktreeConfiguration === true)
				: sessionTypes[0])?.id;
		};

		if (options?.providerId) {
			provider = providers.find(p => p.id === options.providerId);
			if (!provider) {
				throw new Error(`Sessions provider '${options.providerId}' not found`);
			}
			workspace = provider.resolveWorkspace(folderUri);
			if (!workspace) {
				throw new Error(`Sessions provider '${options.providerId}' cannot resolve folder '${folderUri.toString()}'`);
			}
			sessionTypeId = resolveSessionTypeId(provider);
			if (!sessionTypeId) {
				if (requiresWorktreeConfiguration) {
					throw new Error(`Sessions provider '${options.providerId}' does not support worktree configuration for folder '${folderUri.toString()}'`);
				}
				if (options.sessionTypeId) {
					throw new Error(`Sessions provider '${options.providerId}' does not advertise session type '${options.sessionTypeId}'`);
				}
				throw new Error(`No session types available for provider '${provider.id}'`);
			}
		} else {
			for (const candidate of providers) {
				const candidateWorkspace = candidate.resolveWorkspace(folderUri);
				if (!candidateWorkspace) {
					continue;
				}
				const candidateSessionTypeId = resolveSessionTypeId(candidate);
				if (!candidateSessionTypeId) {
					continue;
				}
				provider = candidate;
				workspace = candidateWorkspace;
				sessionTypeId = candidateSessionTypeId;
				break;
			}
			if (!provider || !workspace) {
				throw new Error(requiresWorktreeConfiguration
					? `No sessions provider supports worktree configuration for folder '${folderUri.toString()}'`
					: `No sessions provider can resolve folder '${folderUri.toString()}'`);
			}
		}
		if (!sessionTypeId) {
			throw new Error(`No session types available for provider '${provider.id}'`);
		}
		return { provider, sessionTypeId, workspace };
	}

	createNewSession(folderUri: URI, options?: ICreateNewSessionOptions): ISession {
		return this._createNewSession(this._defaultSlot, folderUri, options);
	}

	private _createNewSession(slot: NewSessionDraftSlot, folderUri: URI, options: ICreateNewSessionOptions | undefined): ISession {
		this._assertLiveSlot(slot);
		const { provider, sessionTypeId } = this._resolveProviderForNewSession(folderUri, options);
		const session = provider.createNewSession(folderUri, sessionTypeId, this._providerCreateSessionOptions(provider, sessionTypeId, options));
		this._setSlotDraft(slot, session);
		return session;
	}

	createAutomationSession(folderUri: URI, options?: ICreateNewSessionOptions): ISession {
		const { provider, sessionTypeId } = this._resolveProviderForNewSession(folderUri, options);
		if (provider.automations?.catalogueState.get() !== 'ready') {
			throw new Error(localize('automationProviderUnavailable', "The selected provider does not currently provide Automation configuration."));
		}
		const previousAutomationSession = this._automationSession.get();
		const session = provider.createNewSession(folderUri, sessionTypeId, { ...this._providerCreateSessionOptions(provider, sessionTypeId, options), isAutomationDraft: true });
		if (previousAutomationSession && previousAutomationSession.sessionId !== session.sessionId) {
			this._getProvider(previousAutomationSession)?.deleteNewSession(previousAutomationSession.sessionId);
		}
		this._automationSession.set(session, undefined);
		return session;
	}

	/**
	 * Resolve the provider and session type to use for a quick chat, keyed on
	 * {@link ISessionsProvider.supportsQuickChats} instead of `resolveWorkspace`.
	 * Honors an explicit `options.sessionTypeId` (validated against the chosen
	 * provider) and otherwise defaults to the last-used type, then the first
	 * advertised one. Throws when no capable provider/type can be resolved.
	 */
	private _resolveProviderForQuickChat(options?: ICreateNewSessionOptions): { provider: ISessionsProvider; sessionTypeId: string } {
		if (options?.workspaceConfig || options?.folders) {
			throw new Error('A quick chat has no folders: it cannot be created in a workspace or in folders.');
		}
		const providers = this.sessionsProvidersService.getProviders();
		let provider: ISessionsProvider | undefined;

		if (options?.providerId) {
			provider = providers.find(p => p.id === options.providerId);
			if (!provider) {
				throw new Error(`Sessions provider '${options.providerId}' not found`);
			}
			if (!provider.supportsQuickChats) {
				throw new Error(`Sessions provider '${options.providerId}' does not support quick chats`);
			}
			if (options.sessionTypeId && !provider.sessionTypes.some(t => t.id === options.sessionTypeId)) {
				throw new Error(`Sessions provider '${options.providerId}' does not advertise session type '${options.sessionTypeId}'`);
			}
		} else {
			// Iterate providers (in `order`) and pick the first that supports
			// quick chats. When a specific session type was requested, also
			// require the provider to advertise it.
			for (const candidate of providers) {
				if (!candidate.supportsQuickChats) {
					continue;
				}
				if (options?.sessionTypeId && !candidate.sessionTypes.some(t => t.id === options.sessionTypeId)) {
					continue;
				}
				provider = candidate;
				break;
			}
			if (!provider) {
				throw new Error('No sessions provider supports quick chats');
			}
		}
		const sessionTypeId = options?.sessionTypeId ?? this._defaultQuickChatSessionType(provider);
		if (!sessionTypeId) {
			throw new Error(`No session types available for provider '${provider.id}'`);
		}
		return { provider, sessionTypeId };
	}

	/** Default quick-chat session type: the last-used one if still advertised, else the first. */
	private _defaultQuickChatSessionType(provider: ISessionsProvider): string | undefined {
		const lastUsed = this.storageService.get(LAST_USED_QUICK_CHAT_SESSION_TYPE_STORAGE_KEY, StorageScope.PROFILE);
		if (lastUsed && provider.sessionTypes.some(t => t.id === lastUsed)) {
			return lastUsed;
		}
		return provider.sessionTypes[0]?.id;
	}

	createQuickChat(options?: ICreateNewSessionOptions): ISession {
		return this._createQuickChat(this._defaultSlot, options);
	}

	private _createQuickChat(slot: NewSessionDraftSlot, options: ICreateNewSessionOptions | undefined): ISession {
		this._assertLiveSlot(slot);
		const { provider, sessionTypeId } = this._resolveProviderForQuickChat(options);
		const session = provider.createQuickChat(sessionTypeId, this._providerCreateSessionOptions(provider, sessionTypeId, options));
		this.storageService.store(LAST_USED_QUICK_CHAT_SESSION_TYPE_STORAGE_KEY, sessionTypeId, StorageScope.PROFILE, StorageTarget.USER);
		this._setSlotDraft(slot, session);
		return session;
	}

	createAutomationQuickChat(options?: ICreateNewSessionOptions): ISession {
		const { provider, sessionTypeId } = this._resolveProviderForQuickChat(options);
		if (provider.automations?.catalogueState.get() !== 'ready') {
			throw new Error(localize('automationProviderUnavailable', "The selected provider does not currently provide Automation configuration."));
		}
		const previousAutomationSession = this._automationSession.get();
		const session = provider.createQuickChat(sessionTypeId, { ...this._providerCreateSessionOptions(provider, sessionTypeId, options), isAutomationDraft: true });
		if (previousAutomationSession && previousAutomationSession.sessionId !== session.sessionId) {
			this._getProvider(previousAutomationSession)?.deleteNewSession(previousAutomationSession.sessionId);
		}
		this._automationSession.set(session, undefined);
		return session;
	}

	private _providerCreateSessionOptions(provider: ISessionsProvider, sessionTypeId: string, options: ICreateNewSessionOptions | undefined): ISessionsProviderCreateSessionOptions {
		const sessionTemplate = options?.sessionTemplate ?? options?.automationConfiguration?.sessionTemplate;
		if (sessionTemplate && provider.supportsAutomationSessionConfiguration !== true) {
			throw new Error(`Sessions provider '${provider.id}' does not support Automation session templates.`);
		}
		if (options?.draftConfiguration && !provider.getDraftSessionConfiguration) {
			throw new Error(`Sessions provider '${provider.id}' does not support saved draft configuration.`);
		}
		if (options?.modelConfiguration && !options.modelId) {
			throw new Error('Session model configuration requires a model identifier.');
		}
		if (options?.modelConfiguration && provider.supportsModelConfigurationForCreation !== true) {
			throw new Error(`Sessions provider '${provider.id}' does not support model configuration during session creation.`);
		}
		if (options?.permissionId && provider.supportsPermissionsForCreation !== true) {
			throw new Error(`Sessions provider '${provider.id}' does not support permission '${options.permissionId}' for session type '${sessionTypeId}'.`);
		}
		const automationConfiguration = sessionTemplate
			? { sessionTemplate }
			: options?.automationConfiguration;
		return {
			metadata: options?.metadata,
			...(options?.createdBySession ? { createdBySession: options.createdBySession } : {}),
			...(options?.workspaceConfig ? { workspaceConfig: options.workspaceConfig } : {}),
			...(options?.folders ? { folders: options.folders } : {}),
			...(options?.modelId && options.modelConfiguration ? {
				modelId: options.modelId,
				modelConfiguration: options.modelConfiguration,
			} : {}),
			...(options?.permissionId ? { permissionId: options.permissionId } : {}),
			...(options?.modeId ? { modeId: options.modeId } : {}),
			...(options?.pullRequestUrl ? { pullRequestUrl: options.pullRequestUrl } : {}),
			...(automationConfiguration ? { automationConfiguration } : {}),
			...(options?.draftConfiguration ? { draftConfiguration: options.draftConfiguration } : {}),
		};
	}

	async getAutomationSessionConfiguration(session: ISession) {
		const provider = this._getProvider(session);
		return provider?.supportsAutomationSessionConfiguration === true && provider.getAutomationSessionConfiguration
			? provider.getAutomationSessionConfiguration(session.sessionId)
			: null;
	}

	supportsAutomationSessionConfiguration(session: ISession): boolean {
		return this._getProvider(session)?.supportsAutomationSessionConfiguration === true;
	}

	usesCombinedNewSessionConfigPicker(session: ISession): boolean {
		return this._getProvider(session)?.usesCombinedNewSessionConfigPicker === true;
	}

	async createNewChatInSession(session: ISession, options?: ICreateNewChatInSessionOptions): Promise<IChat | undefined> {
		const provider = this._getProvider(session);
		if (!provider) {
			this.logService.warn(`[SessionsManagement] createNewChatInSession: provider '${session.providerId}' not found`);
			return undefined;
		}
		// `forceNew` skips reuse so callers can reset the composer right after
		// sending a chat (which may still transiently report `Untitled`).
		if (!options?.forceNew) {
			// Reuse only a draft using the requested harness; a different harness needs a chat of its own.
			const requestedHarness = options?.harness ?? session.harness;
			const existingUntitled = session.chats.get().find(c => c.status.get() === SessionStatus.Untitled && getChatHarness(session, c) === requestedHarness);
			if (existingUntitled) {
				return existingUntitled;
			}
		}
		const created = await provider.createNewChat(session.sessionId, undefined, options);
		return created;
	}

	async applyNestedChatWorkspace(session: ISession, chat: IChat, workspace: INestedChatWorkspace, prompt: string): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider) {
			throw NestedChatWorkspaceError.notSupported();
		}
		return provider.applyNestedChatWorkspace(session.sessionId, chat.resource, workspace, prompt);
	}

	async forkChatInSession(session: ISession, sourceChat: URI, turnId: string, options?: IForkChatOptions): Promise<IChat> {
		const provider = this._getProvider(session);
		if (!provider) {
			throw new Error(`Provider '${session.providerId}' not found for session '${session.sessionId}'`);
		}
		if (!session.capabilities.get().supportsMultipleChats) {
			throw new Error(`Session '${session.sessionId}' does not support forking into a chat`);
		}
		return provider.forkChat(session.sessionId, sourceChat, turnId, options);
	}

	async createSideChatInSession(session: ISession, sourceChat: URI, turnId: string, selection?: ISideChatSelection, includeSourceContext?: boolean): Promise<IChat> {
		const provider = this._getProvider(session);
		if (!provider) {
			throw new Error(`Provider '${session.providerId}' not found for session '${session.sessionId}'`);
		}
		if (!session.capabilities.get().supportsSideChat) {
			throw new Error(`Session '${session.sessionId}' does not support side chats`);
		}
		return provider.createSideChat(session.sessionId, sourceChat, turnId, selection, includeSourceContext);
	}

	async sendNewChatRequest(session: ISession, options: ISendRequestOptions): Promise<void> {
		let provider = this._getProvider(session);
		if (!provider) {
			throw new Error(`Sessions provider '${session.providerId}' not found`);
		}

		const isNewSessionRequest = session.status.get() === SessionStatus.Untitled;
		if (isNewSessionRequest && !provider.sessionTypes.some(type => type.id === session.sessionType)) {
			throw new Error(localize('newSession.typeUnavailable', "{0} is no longer available for new sessions. Choose an available agent to try again.", provider.label));
		}
		const inFlightRequest = new MutableDisposable<IDisposable>();
		if (isNewSessionRequest) {
			inFlightRequest.value = this.trackInFlightNewSessionRequest(session, options);
		}

		if (options.background) {
			const ownership = this._acceptNewSessionRequest(session, session, true);
			let started: ISession | undefined;
			let error: unknown;
			void this._prepareAndSendNewChatRequestInBackground(provider, session, options, ownership, inFlightRequest)
				.then(startedSession => { started = startedSession; })
				.catch(e => {
					error = e;
					if (!isCancellationError(e) && !(e instanceof WorkspaceNotTrustedError)) {
						this.logService.error('[SessionsManagement] Failed to send background request:', e);
						// An independent slot's host reports its own failures (onDidEndNewSessionRequest).
						if (!ownership || ownership.owner === this._defaultSlot) {
							this.notificationService.error(isErrorWithActions(e) ? e : localize('newSession.sendFailed', "Failed to start session: {0}", toErrorMessage(e)));
						}
					}
				})
				.finally(() => {
					inFlightRequest.dispose();
					if (ownership) {
						this._endNewSessionRequest(ownership, true, started, error);
					}
				});
			return;
		}

		const requestActivity = new MutableDisposable<IDisposable>();
		let ownership: INewSessionOwnership | undefined;
		let started: ISession | undefined;
		let error: unknown;
		// While its request is prepared, the draft stays its slot's, which shows the preparation; its slot can let go of it meanwhile.
		const preparing = isNewSessionRequest ? { released: false } : undefined;
		const draft = session;
		if (preparing) {
			this._preparingNewSessionRequests.set(draft.sessionId, preparing);
		}
		try {
			let newSessionConfig: ISendRequestSentEvent['newSessionConfig'];
			try {
				requestActivity.value = provider.startNewSessionRequest?.(session.sessionId);
				newSessionConfig = provider.getNewSessionConfig ? await provider.getNewSessionConfig(session.sessionId) : undefined;
				({ provider, session } = await this._prepareNewSessionForSend(provider, session, requestActivity, true, options));
			} finally {
				this._preparingNewSessionRequests.delete(draft.sessionId);
				if (preparing?.released) {
					// Accepted as its slot let go of the draft; the ownership followed the draft's replacement.
					ownership = this._ownership.get(session.sessionId);
				}
			}
			if (session !== draft) {
				inFlightRequest.value = this.trackInFlightNewSessionRequest(session, options);
			}

			// The session is graduating into the list (being sent),
			// so the provider keeps owning it — just drop the pointer, do not delete.
			// Clearing the new session recomputes the isNewChatSession context key
			// via the view service's active-session autorun. A request whose slot let go of
			// its draft leaves the slot's draft alone.
			if (!preparing?.released) {
				ownership = this._acceptNewSessionRequest(draft, session, false);
			}

			// Foreground send: notify listeners that a send is starting. Listeners
			// (e.g., telemetry) can use this to prewarm caches whose result is
			// consumed when `onDidSendRequest` fires below. The view service
			// observes the will/did send pair to keep the newest chat active in
			// the visible slot while the send materialises.
			this._onWillSendRequest.fire(session);

			// Ask the provider to create the new chat, then send the request.
			const chat = await provider.createNewChat(session.sessionId, options.query);

			const chatResourceKey = chat.resource.toString();
			this._pendingSendChatResources.add(chatResourceKey);
			let updatedSession: ISession;
			try {
				updatedSession = await provider.sendRequest(session.sessionId, chat.resource, this._reportingDispatch(options, ownership, session));
			} finally {
				this._pendingSendChatResources.delete(chatResourceKey);
			}
			if (updatedSession.sessionId !== session.sessionId) {
				this.logService.info(`[SessionsManagement] sendRequest: active session replaced: ${session.sessionId} -> ${updatedSession.sessionId}`);
			}
			started = updatedSession;
			this._onDidStartSession.fire(updatedSession);
			this._onDidSendRequest.fire({ session: updatedSession, chat, isNewSession: true, isNewChat: true, newSessionConfig, options });
		} catch (e) {
			error = e;
			if (preparing?.released) {
				// No slot takes back a draft it let go of: like a background request, the request deletes its session.
				provider.deleteNewSession(session.sessionId);
			}
			throw e;
		} finally {
			requestActivity.dispose();
			inFlightRequest.dispose();
			if (ownership) {
				this._endNewSessionRequest(ownership, !!preparing?.released, started, error);
			}
		}
	}

	/**
	 * Accepts the request for `session` (the draft `draft` after its preparation): a slot's draft becomes a dispatched
	 * request of that slot, {@link onDidAcceptNewSessionRequest} fires, and then the slot lets go of the draft. The
	 * default slot lets go of its draft for any request, as the main composer always has.
	 */
	private _acceptNewSessionRequest(draft: ISession, session: ISession, background: boolean): INewSessionOwnership | undefined {
		const ownership = this._ownership.get(session.sessionId);
		const accepted = ownership?.state === 'draft' ? ownership : undefined;
		if (accepted) {
			accepted.state = 'dispatched';
			accepted.retry = !background && !!accepted.owner.readoptOnFailure;
			this._onDidAcceptNewSessionRequest.fire({ session, owner: accepted.owner, background });
		}
		const owner = accepted?.owner ?? this._defaultSlot;
		if (owner === this._defaultSlot) {
			// The main composer lets go of any draft it holds, as it always has. A displaced draft other than the accepted
			// one is not deleted, but it is no longer the composer's.
			const displaced = this._newSession.get();
			this._newSession.set(undefined, undefined);
			if (displaced) {
				this._deleteOwnership(displaced.sessionId, 'draft', this._defaultSlot);
			}
		} else {
			const current = owner.newSession.get();
			if (current && (current.sessionId === draft.sessionId || current.sessionId === session.sessionId)) {
				owner.newSession.set(undefined, undefined);
			}
		}
		return accepted;
	}

	/**
	 * The options to send the request accepted as `ownership` with to its provider, in `session`: they also report its
	 * dispatch, the first time the provider forwards them a response ({@link onDidDispatchNewSessionRequest}). Other requests
	 * are sent with `options` themselves.
	 */
	private _reportingDispatch(options: ISendRequestOptions, ownership: INewSessionOwnership | undefined, session: ISession): ISendRequestOptions {
		if (!ownership) {
			return options;
		}
		let dispatched = false;
		return {
			...options,
			onDidCreateResponse: (response, kind) => {
				// A queued or rejected request has no response.
				if (response && !dispatched) {
					dispatched = true;
					this._onDidDispatchNewSessionRequest.fire({ session, owner: ownership.owner });
				}
				options.onDidCreateResponse?.(response, kind);
			},
		};
	}

	/**
	 * Ends an accepted request. A failed foreground request of a live slot that holds no other draft becomes the slot's
	 * draft again when the slot accepts it ({@link ICreateNewSessionSlotOptions.readoptOnFailure}); otherwise an
	 * independent slot's uncreated session is deleted. The default slot keeps its behavior.
	 */
	private _endNewSessionRequest(ownership: INewSessionOwnership, background: boolean, started: ISession | undefined, error: unknown): void {
		const { owner } = ownership;
		if (started) {
			ownership.session = started;
		}
		const session = ownership.session;
		let readopted = false;
		const uncreated = !ownership.removed && session.status.get() === SessionStatus.Untitled;
		if (!started && ownership.retry && uncreated && this._slots.has(owner) && !owner.newSession.get() && owner.readoptOnFailure?.(session)) {
			ownership.state = 'draft';
			ownership.retry = false;
			owner.newSession.set(session, undefined);
			readopted = true;
		} else {
			for (const [sessionId, candidate] of this._ownership) {
				if (candidate === ownership) {
					this._ownership.delete(sessionId);
				}
			}
			// A background request deletes its own session when it fails.
			if (!started && !background && uncreated && owner !== this._defaultSlot && !this._isSlotDraft(session)) {
				this._getProvider(session)?.deleteNewSession(session.sessionId);
			}
		}
		this._onDidEndNewSessionRequest.fire({ session, owner, started: !!started, readopted, error });
	}

	private _isSlotDraft(session: ISession): boolean {
		for (const slot of this._slots) {
			if (slot.newSession.get()?.sessionId === session.sessionId) {
				return true;
			}
		}
		return false;
	}

	private async _prepareNewSessionForSend(
		provider: ISessionsProvider,
		session: ISession,
		requestActivity: MutableDisposable<IDisposable> | undefined,
		replaceCurrentDraft: boolean,
		{ query, attachedContext }: ISendRequestOptions,
	): Promise<{ provider: ISessionsProvider; session: ISession }> {
		if (!provider.prepareNewSession) {
			return { provider, session };
		}

		const originalSession = session;
		// The slot whose draft this is; the default slot for a session no slot holds, as before slots.
		const originalOwnership = this._ownership.get(originalSession.sessionId);
		const draftSlot = originalOwnership?.state === 'draft' ? originalOwnership.owner : this._defaultSlot;
		const preparationTokenSource = new CancellationTokenSource(this._disposeCts.token);
		const preparationListeners = new DisposableStore();
		preparationListeners.add(this.onDidReplaceNewDraftSession(({ from }) => {
			if (from.sessionId === originalSession.sessionId) {
				preparationTokenSource.cancel();
			}
		}));
		preparationListeners.add(this.onDidDiscardNewSession(discarded => {
			if (discarded.sessionId === originalSession.sessionId) {
				preparationTokenSource.cancel();
			}
		}));
		let prepared: IPreparedNewSession;
		try {
			prepared = await provider.prepareNewSession(session.sessionId, preparationTokenSource.token, query, attachedContext);
		} finally {
			preparationListeners.dispose();
			preparationTokenSource.dispose();
		}

		const preparedSession = prepared.session;
		if (preparedSession.sessionId === originalSession.sessionId) {
			return { provider, session };
		}

		const preparedProvider = this._getProvider(preparedSession);
		if (!preparedProvider) {
			await prepared.discard?.();
			throw new Error(`Sessions provider '${preparedSession.providerId}' not found after preparing the new session`);
		}
		// The request goes on for a draft its slot let go of; otherwise only while its slot still holds the draft.
		const released = this._preparingNewSessionRequests.get(originalSession.sessionId)?.released;
		if (replaceCurrentDraft && !released && draftSlot.newSession.get()?.sessionId !== originalSession.sessionId) {
			if (prepared.discard) {
				await prepared.discard();
			} else {
				preparedProvider.deleteNewSession(preparedSession.sessionId);
			}
			throw new CancellationError();
		}

		const preparedRequestActivity = requestActivity
			? preparedProvider.startNewSessionRequest?.(preparedSession.sessionId)
			: undefined;
		provider.deleteNewSession(originalSession.sessionId);
		if (requestActivity) {
			requestActivity.value = preparedRequestActivity;
		}
		// The owner follows the replacement before listeners see it.
		this._moveOwnership(originalSession, preparedSession);
		this._onDidReplaceNewDraftSession.fire({ from: originalSession, to: preparedSession });
		return { provider: preparedProvider, session: preparedSession };
	}

	/**
	 * Create a new session for the given folder and send a chat request to it,
	 * without navigating into the started session. The started session appears
	 * in the sessions list once the provider commits it, while the user's
	 * current view is left untouched. Returns the committed session,
	 * or `undefined` if the service was disposed during the send.
	 *
	 * Unlike {@link sendNewChatRequest} with `background`, this does not go
	 * through the new-session composer: it creates a fresh session purely for
	 * this request and never sets it as pending/active. Intended for callers
	 * outside the composer that want to kick off a session programmatically.
	 *
	 * If the send or any configuration setter fails, the stranded draft is
	 * disposed through its provider and the error is rethrown.
	 */
	async createAndSendNewChatRequest(folderUri: URI, options: NewSessionRequestOptions, createOptions?: ICreateNewSessionOptions, token: CancellationToken = CancellationToken.None): Promise<ISession | undefined> {
		const { provider, sessionTypeId, workspace } = this._resolveProviderForNewSession(folderUri, createOptions);
		if (workspace.requiresWorkspaceTrust) {
			for (const folder of getRequestedSessionFolders(folderUri, createOptions?.folders, createOptions?.workspaceConfig?.folders)) {
				const trustInfo = await this.workspaceTrustManagementService.getUriTrustInfo(folder);
				if (!trustInfo.trusted) {
					throw new WorkspaceNotTrustedError();
				}
			}
		}
		const session = provider.createNewSession(folderUri, sessionTypeId, this._providerCreateSessionOptions(provider, sessionTypeId, createOptions));
		this._unlistedNewSessions.set(session.resource, session);
		const requestActivity = new MutableDisposable();
		try {
			try {
				requestActivity.value = isDeferredNewSessionRequestOptions(options)
					? provider.startNewSessionRequest?.(session.sessionId, options.activity)
					: provider.startNewSessionRequest?.(session.sessionId);
				await createOptions?.onSessionCreated?.(session);
			} catch (error) {
				provider.deleteNewSession(session.sessionId);
				throw error;
			}
			const supportsWorktreeConfiguration = provider.getSessionTypes(folderUri)
				.find(sessionType => sessionType.id === sessionTypeId)?.supportsWorktreeConfiguration === true;
			return await this._configureAndSendNewSession(provider, session, options, createOptions, supportsWorktreeConfiguration, token, folderUri, requestActivity);
		} finally {
			requestActivity.dispose();
			this._unlistedNewSessions.delete(session.resource);
		}
	}

	async createAndSendQuickChatRequest(options: ISendRequestOptions, createOptions?: ICreateNewSessionOptions, token: CancellationToken = CancellationToken.None): Promise<ISession | undefined> {
		const { provider, sessionTypeId } = this._resolveProviderForQuickChat(createOptions);
		const session = provider.createQuickChat(sessionTypeId, this._providerCreateSessionOptions(provider, sessionTypeId, createOptions));
		try {
			await createOptions?.onSessionCreated?.(session);
		} catch (error) {
			provider.deleteNewSession(session.sessionId);
			throw error;
		}
		return this._configureAndSendNewSession(provider, session, options, createOptions, false, token);
	}

	private async _configureAndSendNewSession(
		provider: ISessionsProvider,
		session: ISession,
		options: NewSessionRequestOptions,
		createOptions: ICreateNewSessionOptions | undefined,
		supportsWorktreeConfiguration: boolean,
		token: CancellationToken,
		folderUri?: URI,
		requestActivity?: MutableDisposable<IDisposable>,
	): Promise<ISession | undefined> {
		const inFlightRequest = this.trackInFlightNewSessionRequest(session);
		try {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const requestOptionsPromise = (async () => {
				try {
					return isDeferredNewSessionRequestOptions(options) ? await options.resolve() : options;
				} finally {
					requestActivity?.clear();
				}
			})();
			const configurationPromise = this._configureNewSession(provider, session, createOptions, supportsWorktreeConfiguration, token, folderUri);
			const [resolvedOptions] = await raceCancellationError(Promise.all([requestOptionsPromise, configurationPromise]), token);
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const newSessionConfig = provider.getNewSessionConfig
				? await raceCancellationError(provider.getNewSessionConfig(session.sessionId), token)
				: undefined;
			return await raceCancellationError(this._sendNewChatRequestInBackground(provider, session, resolvedOptions, newSessionConfig, token), token);
		} catch (e) {
			// The send never committed, so the draft is stranded. Dispose it
			// through its provider to release the eager backend session before
			// rethrowing. Safe no-op if the provider already removed it.
			provider.deleteNewSession(session.sessionId);
			throw e;
		} finally {
			inFlightRequest.dispose();
		}
	}

	async configureNewSessionDraft(session: ISession, options: ICreateNewSessionOptions, token: CancellationToken = CancellationToken.None): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider || this._ownership.get(session.sessionId)?.state !== 'draft') {
			throw new Error('The saved draft is no longer available for configuration.');
		}
		if ((options.isolationMode && !provider.setWorktreeConfiguration && !provider.setIsolationMode) || (options.branch && !provider.setWorktreeConfiguration && !provider.setBranch)) {
			throw new Error('The provider cannot restore the saved draft workspace configuration.');
		}
		await this._configureNewSession(provider, session, options, true, token, session.workspace.get()?.folders[0]?.root);
	}

	private async _configureNewSession(
		provider: ISessionsProvider,
		session: ISession,
		createOptions: ICreateNewSessionOptions | undefined,
		supportsWorktreeConfiguration: boolean,
		token: CancellationToken,
		folderUri: URI | undefined,
	): Promise<void> {
		if (createOptions?.modelId) {
			const resolvedModelId = await this._waitForRequestedModel(provider, session, createOptions.modelId, token, folderUri);
			provider.setModel(session.sessionId, session.mainChat.get().resource, resolvedModelId, ChatModelSource.Chosen);
		}
		if (createOptions?.modeId) {
			provider.setMode?.(session.sessionId, createOptions.modeId);
		}
		if (createOptions?.permissionLevel) {
			provider.setPermissionLevel?.(session.sessionId, createOptions.permissionLevel);
		}
		if (supportsWorktreeConfiguration && (createOptions?.isolationMode || createOptions?.branch)) {
			if (provider.setWorktreeConfiguration) {
				await raceCancellationError(provider.setWorktreeConfiguration(session.sessionId, {
					isolationMode: createOptions.isolationMode,
					branch: createOptions.branch,
				}), token);
			} else {
				if (createOptions.isolationMode && provider.setIsolationMode) {
					await raceCancellationError(provider.setIsolationMode(session.sessionId, createOptions.isolationMode), token);
				}
				if (createOptions.branch && provider.setBranch) {
					await raceCancellationError(provider.setBranch(session.sessionId, createOptions.branch), token);
				}
			}
		}
	}

	private async _waitForRequestedModel(provider: ISessionsProvider, session: ISession, modelId: string, token: CancellationToken, folderUri?: URI): Promise<string> {
		const resolveCurrent = () => provider.getModelsSnapshot(session.sessionId, modelId).desiredModelResolution;
		const initial = resolveCurrent();
		if (initial.kind === 'available') {
			return initial.model.identifier;
		}
		if (initial.kind === 'notRequested') {
			return modelId;
		}
		if (initial.kind === 'unavailable') {
			throw new Error(`Model '${modelId}' is unavailable for sessions provider '${provider.id}'`);
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}

		return new Promise<string>((resolve, reject) => {
			const disposables = new DisposableStore();
			let settled = false;
			const finish = (result: string | Error) => {
				if (settled) {
					return;
				}
				settled = true;
				disposables.dispose();
				if (result instanceof Error) {
					reject(result);
				} else {
					resolve(result);
				}
			};
			const check = () => {
				const resolution = resolveCurrent();
				if (resolution.kind === 'available') {
					finish(resolution.model.identifier);
				} else if (resolution.kind === 'notRequested') {
					finish(modelId);
				} else if (resolution.kind === 'unavailable') {
					finish(new Error(`Model '${modelId}' is unavailable for sessions provider '${provider.id}'`));
				}
			};
			disposables.add(provider.onDidChangeModels(check));
			disposables.add(provider.onDidChangeSessionTypes(() => {
				const sessionTypes = folderUri ? provider.getSessionTypes(folderUri) : provider.sessionTypes;
				if (!sessionTypes.some(type => type.id === session.sessionType)) {
					finish(new Error(`Session type '${session.sessionType}' is no longer available for sessions provider '${provider.id}'`));
				}
			}));
			disposables.add(this.sessionsProvidersService.onDidChangeProviders(event => {
				if (event.removed.includes(provider)) {
					finish(new Error(`Sessions provider '${provider.id}' is no longer available`));
				}
			}));
			disposables.add(token.onCancellationRequested(() => finish(new CancellationError())));
			disposables.add(this._disposeCts.token.onCancellationRequested(() => finish(new CancellationError())));
			check();
		});
	}

	override dispose(): void {
		this._disposeCts.cancel();
		super.dispose();
	}

	private async _prepareAndSendNewChatRequestInBackground(provider: ISessionsProvider, session: ISession, options: ISendRequestOptions, ownership: INewSessionOwnership | undefined, inFlightRequest: MutableDisposable<IDisposable>): Promise<ISession | undefined> {
		let graduatingProvider = provider;
		let graduatingSession = session;
		try {
			const newSessionConfig = provider.getNewSessionConfig ? await provider.getNewSessionConfig(session.sessionId) : undefined;
			({ provider: graduatingProvider, session: graduatingSession } = await this._prepareNewSessionForSend(provider, session, undefined, false, options));
			if (graduatingSession !== session) {
				inFlightRequest.value = this.trackInFlightNewSessionRequest(graduatingSession, options);
			}
			return await this._sendNewChatRequestInBackground(graduatingProvider, graduatingSession, options, newSessionConfig, CancellationToken.None, ownership);
		} catch (error) {
			graduatingProvider.deleteNewSession(graduatingSession.sessionId);
			throw error;
		}
	}

	/**
	 * Commit a new-session request: fire {@link _onWillSendRequest}, create the
	 * new chat via the provider, send the request, and—on success—fire
	 * {@link _onDidStartSession} and {@link _onDidSendRequest}. The started
	 * session is never swapped into the visible chat slot, so it simply appears
	 * in the sessions list once the provider commits it.
	 *
	 * Owns the full will/did send lifecycle so callers do not fire the paired
	 * events themselves. Errors are propagated to the caller; this method does
	 * not clean up the stranded draft, so callers own any view handling and the
	 * error handling (e.g. disposing the stranded draft via
	 * {@link ISessionsProvider.deleteNewSession}).
	 *
	 * Providers are multi-new-session aware, so the graduating session and a
	 * concurrently reseeded composer draft coexist without conflict. The request
	 * of a slot, `ownership`, also reports its dispatch.
	 */
	private async _sendNewChatRequestInBackground(provider: ISessionsProvider, session: ISession, options: ISendRequestOptions, newSessionConfig: ISendRequestSentEvent['newSessionConfig'], token: CancellationToken = CancellationToken.None, ownership?: INewSessionOwnership): Promise<ISession | undefined> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		// Notify listeners (e.g., telemetry) that a send is starting so they can
		// prewarm caches whose result is consumed when `onDidSendRequest` fires.
		this._onWillSendRequest.fire(session);
		const chatPromise = provider.createNewChat(session.sessionId, options.query);
		const chat = token === CancellationToken.None ? await chatPromise : await raceCancellationError(chatPromise, token);

		// Suppress the `chatService.onDidSubmitRequest` mirror for this send so
		// `_onDidSendRequest` is not fired twice for providers that dispatch
		// through `chatService.sendRequest` (see the mirror in the constructor).
		const chatResourceKey = chat.resource.toString();
		this._pendingSendChatResources.add(chatResourceKey);
		const cancellationListener = token.onCancellationRequested(() => {
			void this.chatService.cancelCurrentRequestForSession(chat.resource, 'sessionsManagement').catch(error => {
				this.logService.warn('[SessionsManagement] Failed to cancel headless request:', error);
			});
		});
		let updatedSession: ISession;
		try {
			updatedSession = await provider.sendRequest(session.sessionId, chat.resource, this._reportingDispatch(options, ownership, session));
		} finally {
			cancellationListener.dispose();
			this._pendingSendChatResources.delete(chatResourceKey);
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (this._store.isDisposed) {
			return undefined;
		}
		this._onDidStartSession.fire(updatedSession);
		this._onDidSendRequest.fire({ session: updatedSession, chat, isNewSession: true, isNewChat: true, newSessionConfig, options });
		return updatedSession;
	}

	async sendRequest(session: ISession, chat: IChat, options: ISendRequestOptions): Promise<void> {
		if (!options.background) {
			this.discardNewSession();
		}

		const provider = this._getProvider(session);
		if (!provider) {
			throw new Error(`Sessions provider '${session.providerId}' not found`);
		}

		if (options.background) {
			// Fire-and-forget so the composer can reset immediately. Unlike the
			// foreground path this skips `_onWillSendRequest` so the view's
			// send-follow does not navigate the visible slot into the sent chat.
			this._sendRequestInBackground(provider, session, chat, options).catch(e => {
				this.logService.error('[SessionsManagement] Failed to send background request:', e);
			});
			return;
		}

		// Notify listeners that a send is starting. Listeners (e.g., telemetry)
		// can use this to prewarm caches whose result is consumed when
		// `onDidSendRequest` fires below. The view service observes the will/did
		// send pair to keep the sent chat active in the visible slot.
		this._onWillSendRequest.fire(session);

		const chatResourceKey = chat.resource.toString();
		this._pendingSendChatResources.add(chatResourceKey);
		let updatedSession: ISession;
		try {
			updatedSession = await provider.sendRequest(session.sessionId, chat.resource, options);
		} finally {
			this._pendingSendChatResources.delete(chatResourceKey);
		}
		if (updatedSession.sessionId !== session.sessionId) {
			this.logService.info(`[SessionsManagement] sendRequest: active session replaced: ${session.sessionId} -> ${updatedSession.sessionId}`);
		}

		this._onDidSendRequest.fire({ session: updatedSession, chat, isNewSession: false, isNewChat: true, options });
	}

	async sendRequestInBackground(session: ISession, chat: IChat, options: ISendRequestOptions): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider) {
			throw new Error(`Sessions provider '${session.providerId}' not found`);
		}
		await this._sendRequestInBackground(provider, session, chat, { ...options, background: true, requireConnected: true });
	}

	/**
	 * Send a request for an existing chat in the background: commit the send via
	 * the provider and—on success—fire {@link _onDidSendRequest}. Unlike the
	 * foreground {@link sendRequest} path this does not fire
	 * {@link _onWillSendRequest}, so the view's send-follow never navigates the
	 * visible slot into the sent chat. Errors are propagated to the caller.
	 */
	private async _sendRequestInBackground(provider: ISessionsProvider, session: ISession, chat: IChat, options: ISendRequestOptions): Promise<void> {
		const chatResourceKey = chat.resource.toString();
		this._pendingSendChatResources.add(chatResourceKey);
		let updatedSession: ISession;
		try {
			updatedSession = await provider.sendRequest(session.sessionId, chat.resource, options);
		} finally {
			this._pendingSendChatResources.delete(chatResourceKey);
		}
		if (this._store.isDisposed) {
			return;
		}
		this._onDidSendRequest.fire({ session: updatedSession, chat, isNewSession: false, isNewChat: true, options });
	}

	// -- Session Actions --

	private _getProvider(session: ISession): ISessionsProvider | undefined {
		return this.sessionsProvidersService.getProvider(session.providerId, session.sessionId);
	}

	async cancelCurrentRequest(session: ISession): Promise<void> {
		await this._cancelChatRequest(session.mainChat.get());
	}

	private async _cancelChatRequest(chat: IChat): Promise<void> {
		const resource = chat.resource;
		// A restored, unloaded session has no pending request tracked in this window, so load its model first to re-establish cancellation tracking.
		const modelRef = await this.chatService.acquireOrLoadSession(resource, ChatAgentLocation.Chat, CancellationToken.None, 'sessionsManagement:cancel');
		if (!modelRef) {
			throw new Error(localize('sessions.cancelCurrentRequest.loadFailed', "Failed to load chat session for cancellation."));
		}
		try {
			await this.chatService.cancelCurrentRequestForSession(resource, 'sessionsManagement');
		} finally {
			modelRef.dispose();
		}
	}

	async archiveSession(session: ISession): Promise<void> {
		await this._cancelSessionRequests(session);
		await this._getProvider(session)?.archiveSession(session.sessionId);
		this._onDidArchiveSession.fire(session);
	}

	async archiveSessions(sessions: readonly ISession[]): Promise<readonly PromiseSettledResult<void>[]> {
		const store = new DisposableStore();
		const limiter = store.add(new Limiter<void>(4));
		try {
			const results = await Promise.allSettled(sessions.map(session => limiter.queue(() => this._cancelSessionRequests(session))));
			const byProvider = new Map<ISessionsProvider, { session: ISession; index: number }[]>();
			for (const [index, session] of sessions.entries()) {
				if (results[index].status === 'rejected') {
					continue;
				}
				const provider = this._getProvider(session);
				if (!provider) {
					results[index] = { status: 'rejected', reason: new Error(localize('sessions.archiveProviderUnavailable', "The session provider is unavailable.")) };
					continue;
				}
				const entries = byProvider.get(provider) ?? [];
				entries.push({ session, index });
				byProvider.set(provider, entries);
			}
			const batches = [...byProvider];
			const batchResults = await Promise.allSettled(batches.map(([provider, entries]) => provider.archiveSessions
				? provider.archiveSessions(entries.map(({ session }) => session.sessionId))
				: Promise.allSettled(entries.map(({ session }) => limiter.queue(() => provider.archiveSession(session.sessionId))))));
			for (const [batchIndex, [, entries]] of batches.entries()) {
				const batch = batchResults[batchIndex];
				for (const [entryIndex, { index }] of entries.entries()) {
					results[index] = batch.status === 'fulfilled' ? batch.value[entryIndex] : batch;
				}
			}
			for (const [index, session] of sessions.entries()) {
				if (results[index].status === 'fulfilled') {
					this._onDidArchiveSession.fire(session);
				}
			}
			return results;
		} finally {
			store.dispose();
		}
	}

	private async _cancelSessionRequests(session: ISession): Promise<void> {
		const activeChats = session.chats.get().filter(chat => isActiveSessionStatus(chat.status.get()));
		if (activeChats.length === 0 && isActiveSessionStatus(session.status.get())) {
			await this._cancelChatRequest(session.mainChat.get());
		}
		for (const chat of activeChats) {
			await this._cancelChatRequest(chat);
		}
	}

	getSessionWorktreeDiskUsage(session: ISession, token?: CancellationToken): Promise<number | undefined> {
		return this._getProvider(session)?.getSessionWorktreeDiskUsage?.(session.sessionId, token) ?? Promise.resolve(undefined);
	}

	sessionWorktreeExists(session: ISession, token?: CancellationToken): Promise<boolean | undefined> {
		return this._getProvider(session)?.sessionWorktreeExists?.(session.sessionId, token) ?? Promise.resolve(undefined);
	}

	canCleanupWorktree(owner: ISession | IManagedSessionWorktree): boolean {
		if (hasKey(owner, { sessionId: true })) {
			return this._getProvider(owner)?.supportsWorktreeCleanup === true;
		}
		return this.sessionsProvidersService.getProvider(owner.providerId)?.supportsManagedWorktreeCleanup === true;
	}

	canForceWorktreeCleanup(owner: ISession | IManagedSessionWorktree): boolean {
		const provider = hasKey(owner, { sessionId: true }) ? this._getProvider(owner) : this.sessionsProvidersService.getProvider(owner.providerId);
		return provider?.supportsForceWorktreeCleanup === true;
	}

	async prepareSessionWorktreeCleanup(session: ISession): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider?.prepareSessionWorktreeCleanup) {
			throw new Error(localize('worktreeCleanupPreparationUnavailable', "This session provider does not support preparing worktree cleanup."));
		}
		await provider.prepareSessionWorktreeCleanup(session.sessionId);
	}

	async sessionWorktreeCleanup(session: ISession, retry: boolean, force?: boolean) {
		const provider = this._getProvider(session);
		if (retry && !provider?.sessionWorktreeCleanup) {
			throw new Error(localize('sessions.worktreeCleanupUnavailable', "Retrying worktree cleanup is unavailable for this session."));
		}
		return provider?.sessionWorktreeCleanup?.(session.sessionId, retry, force);
	}

	async listManagedWorktrees(knownWorktrees: readonly IManagedSessionWorktree[] = []): Promise<IManagedSessionWorktree[]> {
		const inventories = await Promise.all(this.sessionsProvidersService.getProviders({ includeSessionBackends: true }).map(async provider => {
			try {
				return (await provider.listManagedWorktrees?.(knownWorktrees.filter(worktree => worktree.providerId === provider.id).map(worktree => URI.parse(worktree.repository))) ?? []).map(worktree => ({ ...worktree, providerId: provider.id }));
			} catch (error) {
				this.logService.warn(`[SessionsManagement] Failed to list managed worktrees for provider '${provider.id}'`, error);
				return [];
			}
		}));
		return inventories.flat();
	}

	async managedWorktreeExists(worktree: IManagedSessionWorktree): Promise<boolean | undefined> {
		return this.sessionsProvidersService.getProvider(worktree.providerId)?.managedWorktreeExists?.(worktree);
	}

	async cleanupManagedWorktree(worktree: IManagedSessionWorktree, force?: boolean): Promise<void> {
		const provider = this.sessionsProvidersService.getProvider(worktree.providerId);
		if (!provider?.cleanupManagedWorktree) {
			throw new Error(localize('sessions.managedWorktreeCleanupUnavailable', "Connect to this worktree's host to clean it up."));
		}
		await provider.cleanupManagedWorktree(worktree, force);
	}

	async unarchiveSession(session: ISession): Promise<void> {
		await this._getProvider(session)?.unarchiveSession(session.sessionId);
		this._onDidUnarchiveSession.fire(session);
	}

	async archiveChat(session: ISession, chat: IChat): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider?.archiveChat) {
			throw new Error(`Provider does not support archiving chats for session: ${session.sessionId}`);
		}
		await provider.archiveChat(session.sessionId, chat.resource);
	}

	async unarchiveChat(session: ISession, chat: IChat): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider?.unarchiveChat) {
			throw new Error(`Provider does not support restoring chats for session: ${session.sessionId}`);
		}
		await provider.unarchiveChat(session.sessionId, chat.resource);
	}

	async setSessionReadState(session: ISession, isRead: boolean): Promise<void> {
		if (isRead) {
			this._explicitlyMarkedUnreadChats.delete(session.resource);
		}
		await this._getProvider(session)?.setSessionReadState(session.sessionId, isRead);
	}

	markChatRead(session: ISession, chat: IChat, options?: IMarkSessionReadOptions): Promise<boolean | void> {
		const markers = this._explicitlyMarkedUnreadChats.get(session.resource);
		if (options?.preserveExplicitUnread
			&& markers?.has(chat.resource)
			&& markers.get(chat.resource) === this._getChatReadMarker(chat)) {
			return Promise.resolve();
		}
		return this._setChatReadState(session, chat, true);
	}

	async markChatUnread(session: ISession, chat: IChat): Promise<boolean | void> {
		const provider = this._getProvider(session);
		if (!provider || (!provider.setChatReadState && !this.uriIdentityService.extUri.isEqual(chat.resource, session.mainChat.get().resource))) {
			return false;
		}
		const markers = this._explicitlyMarkedUnreadChats.get(session.resource) ?? new ResourceMap<number | undefined>();
		const hadExplicitUnread = markers.has(chat.resource);
		const previousMarker = markers.get(chat.resource);
		markers.set(chat.resource, this._getChatReadMarker(chat));
		this._explicitlyMarkedUnreadChats.set(session.resource, markers);
		try {
			return await this._setChatReadState(session, chat, false, provider);
		} catch (error) {
			if (hadExplicitUnread) {
				markers.set(chat.resource, previousMarker);
			} else {
				markers.delete(chat.resource);
				if (markers.size === 0) {
					this._explicitlyMarkedUnreadChats.delete(session.resource);
				}
			}
			throw error;
		}
	}

	async markChatsRead(session: ISession, chats: readonly IChat[]): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider || chats.length === 0) {
			return;
		}
		for (const chat of chats) {
			this._clearChatUnreadMarker(session, chat.resource);
		}
		if (provider.setChatReadStates) {
			await provider.setChatReadStates(session.sessionId, chats.map(chat => chat.resource), true);
			return;
		}
		if (!provider.setChatReadState) {
			return;
		}
		const setChatReadState = (chat: IChat) => provider.setChatReadState?.(session.sessionId, chat.resource, true) ?? Promise.resolve(false);
		await Promise.all(chats.map(setChatReadState));
	}

	markRead(session: ISession, options?: IMarkSessionReadOptions): Promise<boolean | void> {
		return this.markChatRead(session, session.mainChat.get(), options);
	}

	private _getChatReadMarker(chat: IChat): number | undefined {
		return (chat.lastTurnEnd.get() ?? chat.updatedAt.get())?.getTime();
	}

	async markUnread(session: ISession): Promise<void> {
		await this.markChatUnread(session, session.mainChat.get());
	}

	private _setChatReadState(session: ISession, chat: IChat, isRead: boolean, provider = this._getProvider(session)): Promise<boolean | void> {
		if (isRead) {
			this._clearChatUnreadMarker(session, chat.resource);
		}
		if (!provider) {
			return Promise.resolve(false);
		}
		if (provider.setChatReadState) {
			return provider.setChatReadState(session.sessionId, chat.resource, isRead);
		}
		return this.uriIdentityService.extUri.isEqual(chat.resource, session.mainChat.get().resource)
			? provider.setSessionReadState(session.sessionId, isRead)
			: Promise.resolve(false);
	}

	private _clearChatUnreadMarker(session: ISession, chat: URI): void {
		const markers = this._explicitlyMarkedUnreadChats.get(session.resource);
		markers?.delete(chat);
		if (markers?.size === 0) {
			this._explicitlyMarkedUnreadChats.delete(session.resource);
		}
	}

	async markAllRead(sessions: readonly ISession[]): Promise<void> {
		// Hand each provider its sessions in one call so it can publish a single
		// change instead of one per session, which listeners answer with a full refresh.
		const byProvider = new Map<ISessionsProvider, string[]>();
		for (const session of sessions) {
			this._explicitlyMarkedUnreadChats.delete(session.resource);
			const provider = this._getProvider(session);
			if (!provider) {
				continue;
			}
			const sessionIds = byProvider.get(provider);
			if (sessionIds) {
				sessionIds.push(session.sessionId);
			} else {
				byProvider.set(provider, [session.sessionId]);
			}
		}
		await Promise.all(Array.from(byProvider, ([provider, sessionIds]) => provider.setSessionsReadState
			? provider.setSessionsReadState(sessionIds, true)
			: Promise.all(sessionIds.map(sessionId => provider.setSessionReadState(sessionId, true)))));
	}

	async deleteSession(session: ISession): Promise<void> {
		await this._getProvider(session)?.deleteSession(session.sessionId);
		this._explicitlyMarkedUnreadChats.delete(session.resource);
		this._onDidDeleteSession.fire(session);
	}

	async deleteSessions(sessions: readonly ISession[]): Promise<void> {
		const byProvider = new Map<ISessionsProvider, ISession[]>();
		for (const session of sessions) {
			const provider = this._getProvider(session);
			if (!provider) {
				continue;
			}
			const group = byProvider.get(provider);
			if (group) {
				group.push(session);
			} else {
				byProvider.set(provider, [session]);
			}
		}

		let firstError: unknown;
		for (const [provider, providerSessions] of byProvider) {
			try {
				await provider.deleteSessions(providerSessions.map(session => session.sessionId));
				for (const session of providerSessions) {
					this._explicitlyMarkedUnreadChats.delete(session.resource);
					this._onDidDeleteSession.fire(session);
				}
			} catch (error) {
				firstError ??= error;
			}
		}

		if (firstError !== undefined) {
			throw firstError;
		}
	}

	async deleteChat(session: ISession, chatUri: URI, options?: IDeleteChatOptions): Promise<boolean> {
		if (options?.skipConfirmation && !this._isUnsentChat(session, chatUri)) {
			// Deleting without confirmation is only for drafts with nothing to lose.
			this.logService.warn(`[SessionsManagement] deleteChat: refusing to delete chat '${chatUri.toString()}' without confirmation: it has been sent`);
			return false;
		}
		const deletedChat = Object.freeze({ session, sessionResource: session.resource, chatResource: chatUri });
		const deleted = await this._getProvider(session)?.deleteChat(session.sessionId, chatUri, options) ?? false;
		if (deleted) {
			this._clearChatUnreadMarker(session, chatUri);
			this._onDidDeleteChat.fire(deletedChat);
		}
		return deleted;
	}

	/** Whether `chatUri` is an `Untitled` chat of `session` without any request. */
	private _isUnsentChat(session: ISession, chatUri: URI): boolean {
		const chat = session.chats.get().find(candidate => this.uriIdentityService.extUri.isEqual(candidate.resource, chatUri));
		return chat?.status.get() === SessionStatus.Untitled && !this.chatService.getSession(chatUri)?.hasRequests;
	}

	async renameChat(session: ISession, chatUri: URI, title: string): Promise<void> {
		await this._getProvider(session)?.renameChat(session.sessionId, chatUri, title);
		this._onDidRenameChat.fire(session);
	}

	async addChatFolder(session: ISession, chatUri: URI, folder: URI): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider?.addChatFolder || !session.capabilities.get().supportsChatFolders) {
			throw new Error(`Session ${session.sessionId} does not support adding folders to a chat.`);
		}
		// The chat's agent gets access to the folder, which the session's trusted folders do not vouch for
		if (session.workspace.get()?.requiresWorkspaceTrust !== false && !(await this.workspaceTrustManagementService.getUriTrustInfo(folder)).trusted) {
			throw new WorkspaceNotTrustedError();
		}
		await provider.addChatFolder(session.sessionId, chatUri, folder);
	}

	async detachSessionsFromWorkspace(workspaceFiles: readonly URI[]): Promise<void> {
		if (workspaceFiles.length === 0) {
			return;
		}
		const results = await Promise.allSettled(this.sessionsProvidersService.getProviders({ includeSessionBackends: true }).map(provider => provider.detachSessionsFromWorkspace?.(workspaceFiles)));
		const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
		if (failures.length) {
			throw failures.length === 1 ? failures[0].reason : new AggregateError(failures.map(failure => failure.reason), 'Detaching sessions from their workspace failed.');
		}
	}

	async removeChatFolder(session: ISession, chatUri: URI, folder: URI): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider?.removeChatFolder || !session.capabilities.get().supportsChatFolders) {
			throw new Error(`Session ${session.sessionId} does not support removing folders from a chat.`);
		}
		const extUri = this.uriIdentityService.extUri;
		const chat = session.chats.get().find(candidate => extUri.isEqual(candidate.resource, chatUri));
		const defaultFolder = (chat?.workspace.get() ?? session.workspace.get())?.folders[0];
		if (defaultFolder && (extUri.isEqual(defaultFolder.root, folder) || extUri.isEqual(defaultFolder.workingDirectory, folder))) {
			throw new Error(`The default folder of chat ${chatUri.toString()} cannot be removed.`);
		}
		await provider.removeChatFolder(session.sessionId, chatUri, folder);
	}

	async renameSession(session: ISession, title: string): Promise<void> {
		await this._getProvider(session)?.renameSession(session.sessionId, title);
		this._onDidRenameSession.fire(session);
	}

	canMoveChat(session: ISession, chat: IChat): boolean {
		return chat.status.get() !== SessionStatus.Untitled && this._getProvider(session)?.canMoveChat(session.sessionId, chat.resource) === true;
	}

	async moveChat(session: ISession, chat: IChat, destination: ISessionChatMoveTarget): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider || (destination.kind === 'session' && destination.session.providerId !== session.providerId)) {
			throw new SessionMoveRefusedError(localize('sessions.moveChat.unsupported', "This chat can't be moved there."));
		}
		await provider.moveChat(session.sessionId, chat.resource, destination.kind === 'session'
			? { kind: 'session', sessionId: destination.session.sessionId, after: destination.after?.resource }
			: { kind: 'newSession' });
	}

	canMoveSessionUnder(session: ISession): boolean {
		return this._getProvider(session)?.canMoveSessionUnder(session.sessionId) === true;
	}

	async moveSessionUnder(session: ISession, destination: ISession, after: IChat | undefined): Promise<void> {
		const provider = this._getProvider(session);
		if (!provider || destination.providerId !== session.providerId || destination.sessionId === session.sessionId) {
			throw new SessionMoveRefusedError(localize('sessions.moveSession.unsupported', "This session can't be moved there."));
		}
		await provider.moveSessionUnder(session.sessionId, destination.sessionId, after?.resource);
	}

	async listCanvases(session: ISession, chat: IChat): Promise<SessionCanvasDefinitionSnapshot> {
		const provider = this._getProvider(session);
		if (!session.capabilities.get().supportsCanvases || !provider?.listCanvases) {
			return [];
		}
		return provider.listCanvases(session.sessionId, chat.resource);
	}

	async openCanvas(session: ISession, chat: IChat, canvas: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>, instanceId: string, options?: ICanvasOpenOptions): Promise<void> {
		const provider = this._getProvider(session);
		if (!session.capabilities.get().supportsCanvases || !provider?.openCanvas) {
			throw new Error(localize('sessions.openCanvas.unsupported', "Opening canvases is not supported for this session."));
		}
		await provider.openCanvas(session.sessionId, chat.resource, canvas, instanceId, options);
	}

	createCanvasDraft(): ICanvasSessionDraft {
		const provider = this.sessionsProvidersService.getProviders().find(candidate => candidate.supportsQuickChats && candidate.createCanvasDraft);
		if (!provider?.createCanvasDraft) {
			throw new Error(localize('sessions.createCanvasDraft.unsupported', "Starting a session with a canvas is not supported."));
		}
		const draft = provider.createCanvasDraft();
		return {
			sessionId: draft.sessionId,
			canvases: draft.canvases,
			open: async canvas => {
				const instanceId = getCanvasDefinitionInstanceId(canvas);
				const session = await draft.open(canvas, instanceId);
				return this._awaitPublishedCanvas(session, instanceId);
			},
			dispose: () => draft.dispose(),
		};
	}

	/**
	 * Resolves to the canvas `instanceId` once the main chat of `session`, which is not shown yet, publishes it, or to
	 * `undefined` when this service is disposed first.
	 */
	private async _awaitPublishedCanvas(session: ISession, instanceId: string): Promise<IReference<ICanvasReference> | undefined> {
		const disposed = this._disposeCts.token;
		if (disposed.isCancellationRequested) {
			return undefined;
		}
		const chat = session.mainChat.get();
		// A chat publishes its canvases only while it is observed, and this session is not shown yet. The canvases stay
		// observed until the caller releases the reference, so that the caller can still read them, for example to pin one.
		const observation = new DisposableStore();
		const observeCanvases = chat.observeCanvases?.();
		if (observeCanvases) {
			observation.add(observeCanvases);
		}
		if (chat.canvases) {
			observation.add(recomputeInitiallyAndOnChange(chat.canvases));
		}
		const timedOut = observableValue(this, false);
		const timer = disposableTimeout(() => timedOut.set(true, undefined), CANVAS_PUBLICATION_TIMEOUT_MS);
		try {
			const { canvas: opened } = await waitForState(
				derived(reader => ({ canvas: chat.canvases?.read(reader)?.find(candidate => candidate.instanceId === instanceId), timedOut: timedOut.read(reader) })),
				(state): state is { canvas: ISessionCanvas; timedOut: boolean } => state.canvas !== undefined,
				state => state.timedOut && new Error(localize('sessions.canvasDraft.notPublished', "The canvas closed before it finished opening.")),
				disposed,
			);
			if (disposed.isCancellationRequested) {
				observation.dispose();
				return undefined;
			}
			return {
				object: { providerId: session.providerId, session: session.resource, chat: chat.resource, canvas: opened.resource },
				dispose: () => observation.dispose(),
			};
		} catch (error) {
			observation.dispose();
			if (disposed.isCancellationRequested) {
				return undefined;
			}
			throw error;
		} finally {
			timer.dispose();
		}
	}

	async closeCanvas(session: ISession, chat: IChat, canvas: ISessionCanvas): Promise<void> {
		const provider = this._getProvider(session);
		if (!session.capabilities.get().supportsCanvases || !provider?.closeCanvas) {
			throw new Error(localize('sessions.closeCanvas.unsupported', "Closing canvases is not supported for this session."));
		}
		await provider.closeCanvas(session.sessionId, chat.resource, canvas);
		this._onDidCloseCanvas.fire({ session, chatResource: chat.resource, canvasResource: canvas.resource });
	}

	observeCanvas(session: ISession, chatResource: URI, canvasResource: URI): IReference<IObservable<ISessionCanvas | undefined>> | undefined {
		const provider = this._getProvider(session);
		if (!session.capabilities.get().supportsCanvases || !provider?.observeCanvas) {
			return undefined;
		}
		return provider.observeCanvas(session.sessionId, chatResource, canvasResource);
	}

	observeChatCanvases(session: ISession, chatResource: URI): IReference<IObservable<readonly ISessionCanvas[] | undefined>> | undefined {
		const provider = this._getProvider(session);
		if (!session.capabilities.get().supportsCanvases || !provider?.observeChatCanvases) {
			return undefined;
		}
		return provider.observeChatCanvases(session.sessionId, chatResource);
	}

	async removeSessionArtifact(session: ISession, artifactId: string): Promise<void> {
		const provider = this._getProvider(session);
		if (!session.capabilities.get().supportsRemoveArtifacts || !provider?.removeSessionArtifact) {
			throw new Error(localize('sessions.removeSessionArtifact.unsupported', "Removing artifacts is not supported for this session."));
		}
		await provider.removeSessionArtifact(session.sessionId, artifactId);
	}

	async importSession(session: ISession): Promise<void> {
		const provider = this._getProvider(session);
		if (!session.isExternal?.get()) {
			return;
		}
		if (!session.capabilities.get().supportsImport || !provider?.importSession) {
			throw new Error(localize('sessions.importSession.unsupported', "Importing is not supported for this session."));
		}
		await provider.importSession(session.sessionId);
	}

	async acquireArtifactIntegration(session: ISession, artifactId: string): Promise<IReference<IArtifactModel> | undefined> {
		return this._getProvider(session)?.acquireArtifactIntegration?.(session.sessionId, artifactId);
	}
}

function isDeferredNewSessionRequestOptions(options: NewSessionRequestOptions): options is IDeferredNewSessionRequestOptions {
	return (options as IDeferredNewSessionRequestOptions).kind === 'deferred';
}
