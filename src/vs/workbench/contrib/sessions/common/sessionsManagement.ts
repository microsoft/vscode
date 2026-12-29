/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import type { IAgentHostManagedWorktree, IAgentHostWorktreeCleanupStatus } from '../../../../platform/agentHost/common/agentHostWorktreeCleanup.js';

import { DisposableStore, IDisposable, IReference } from '../../../../base/common/lifecycle.js';
import { IChatSessionItemArchiveState } from '../../chat/common/chatSessionsService.js';
import { IArtifactModel } from '../../../../platform/artifactIntegrations/common/artifactIntegration.js';
import { IObservable, IReader } from '../../../../base/common/observable.js';
import { IExtUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IAutomationSessionTemplate } from '../../chat/common/automations/automation.js';
import { IChat, ISession, ISessionCanvas, ISessionCanvasDefinition, ISessionCreationReference, ISessionWorkspaceConfig, ISessionType, ISessionWorkspace, ISideChatSelection, isSessionCreated, type SessionCanvasDefinitionSnapshot } from '../../../services/sessions/common/session.js';
import type { ICanvasOpenOptions, ICanvasReference } from '../../../common/canvasReference.js';
import { IAutomationSessionConfiguration, IChatMovedEvent, IDeleteChatOptions, type IFolderBranchInfo, type IForkChatOptions, type INestedChatWorkspace, ISessionChangesetOperationInvokedEvent, ISessionConfigurationSnapshot, ISessionCreationTarget, type ISessionReplacedEvent, ISendRequestOptions as ISessionsProviderSendRequestOptions, type SessionResourceResolveReason, ICreateNewChatOptions, ISessionDraftConfiguration } from './sessionsProvider.js';

export interface IManagedSessionWorktree extends IAgentHostManagedWorktree {
	readonly providerId: string;
}

/** Raised when unattended session creation targets a workspace that requires trust. */
export class WorkspaceNotTrustedError extends Error {
	constructor() {
		super('Workspace not trusted');
		this.name = 'WorkspaceNotTrustedError';
	}
}

/**
 * Options for sending a request through the sessions management service.
 *
 * Extends the provider-level {@link ISessionsProviderSendRequestOptions} with
 * management-only concerns that the provider is not aware of.
 */
export interface ISendRequestOptions extends ISessionsProviderSendRequestOptions {
	/**
	 * Start the session without navigating into it: the composer stays put and
	 * the started session/chat shows up in the sessions list. Honored by
	 * {@link ISessionsManagementService.sendNewChatRequest} (new sessions) and
	 * {@link ISessionsManagementService.sendRequest} (a new chat within an
	 * existing session).
	 */
	readonly background?: boolean;
}

/** Where {@link ISessionsManagementService.moveChat} moves a chat: after `after` (first when `undefined`) in `session`, or into a new session. */
export type ISessionChatMoveTarget =
	| { readonly kind: 'session'; readonly session: ISession; readonly after: IChat | undefined }
	| { readonly kind: 'newSession' };

export interface IDeferredNewSessionRequestOptions {
	readonly kind: 'deferred';
	readonly activity: string;
	resolve(): Promise<ISendRequestOptions>;
}

/** Request options, optionally prepared alongside provisional session configuration. */
export type NewSessionRequestOptions = ISendRequestOptions | IDeferredNewSessionRequestOptions;

/**
 * A (provider, session-type) pair returned by
 * {@link ISessionsManagementService.getSessionTypesForFolder} so the UI can
 * group session types by provider when more than one provider can serve the
 * same folder.
 */
export interface IProviderSessionType {
	readonly providerId: string;
	readonly sessionType: ISessionType;
}

/** Options selecting the target provider and session type for {@link ISessionsManagementService.resolveFolderBranches}. */
export interface IResolveFolderBranchesOptions {
	readonly providerId?: string;
	readonly sessionTypeId?: string;
}

/**
 * Options for {@link ISessionsManagementService.createNewSession}.
 */
export interface ICreateNewSessionOptions {
	/**
	 * Force creation through a specific provider. When omitted, the service
	 * iterates registered providers and picks the first one whose
	 * {@link ISessionsProvider.resolveWorkspace} succeeds for the folder URI
	 * (and, when `sessionTypeId` is given, whose `getSessionTypes` includes it).
	 */
	readonly providerId?: string;
	/**
	 * The session type to use. When omitted, defaults to the first type the
	 * chosen provider advertises for the folder URI.
	 */
	readonly sessionTypeId?: string;
	/** Initial provider metadata to associate with the session. */
	readonly metadata?: Record<string, unknown>;
	/** Session that created this session, when it should be presented as a child. */
	readonly createdBySession?: ISessionCreationReference;
	/**
	 * The workspace configuration (a `.code-workspace` file) to create the session in. Without {@link folders}, its default folder must be the folder the
	 * session is created for. See {@link ISessionsProviderCreateSessionOptions.workspaceConfig}.
	 */
	readonly workspaceConfig?: ISessionWorkspaceConfig;
	/**
	 * The folders the session works in, the default folder first, which must be the folder the session is created for.
	 * See {@link ISessionsProviderCreateSessionOptions.folders}.
	 */
	readonly folders?: readonly URI[];
	/**
	 * Optional model identifier to apply to the new session via
	 * {@link ISessionsProvider.setModel}. If the provider throws, the
	 * stranded draft is disposed and the error propagates.
	 */
	readonly modelId?: string;
	/**
	 * Optional model-specific primitive values to scope to this session.
	 * Requires {@link modelId} and provider support.
	 */
	readonly modelConfiguration?: Readonly<Record<string, string | number | boolean | null>>;
	/** Provider-owned permission option applied before the first request. */
	readonly permissionId?: string;
	/**
	 * Optional chat mode identifier (typically a value from `ChatModeKind`)
	 * to apply via {@link ISessionsProvider.setMode}. Skipped if the
	 * provider does not implement the setter.
	 */
	readonly modeId?: string;
	/**
	 * Optional permission level (typically a value from
	 * `ChatPermissionLevel`) to apply via
	 * {@link ISessionsProvider.setPermissionLevel}. Skipped if the provider
	 * does not implement the setter.
	 */
	readonly permissionLevel?: string;
	/** Provider-owned session values restored into an Automation draft. */
	readonly sessionTemplate?: IAutomationSessionTemplate;
	/** Complete provider-owned Automation draft state. */
	readonly automationConfiguration?: IAutomationSessionConfiguration;
	/** Ordinary saved-draft choices, restored by providers implementing getDraftSessionConfiguration. */
	readonly draftConfiguration?: ISessionDraftConfiguration;
	/**
	 * Optional worktree isolation mode (`worktree` or `workspace`) to apply
	 * via {@link ISessionsProvider.setIsolationMode}. Skipped if the
	 * provider does not implement the setter.
	 */
	readonly isolationMode?: string;
	/**
	 * Optional git branch to apply via {@link ISessionsProvider.setBranch}.
	 * Skipped if the provider does not implement the setter.
	 */
	readonly branch?: string;
	/**
	 * Optional URL of a pull request in the workspace's repository. The session
	 * is created from it, so it is associated with the pull request from the
	 * start; the agent host checks the pull request out into an isolated
	 * worktree, so it supersedes {@link isolationMode} and {@link branch}.
	 */
	readonly pullRequestUrl?: string;
	/**
	 * Invoked after the provider creates the provisional session, before its
	 * configuration and first request are applied. Asynchronous preparation is awaited.
	 */
	readonly onSessionCreated?: (session: ISession) => void | Promise<void>;
}

/**
 * Options for {@link ISessionsManagementService.createNewChatInSession}.
 */
export interface ICreateNewChatInSessionOptions extends ICreateNewChatOptions {
	/**
	 * Always create a fresh chat instead of reusing an existing untitled one.
	 * Used to reset the composer right after a background send, where the
	 * just-sent chat may still transiently report `Untitled`.
	 */
	readonly forceNew?: boolean;
}

/**
 * The chat of `session` that `resource` names: one of its chats or its main chat, also by a former resource of the session
 * (`previousIdentities`), which names its main chat, or with a fragment its chat of that fragment. Reads the session's chats
 * through `reader`, so that a caller follows them.
 */
export function getSessionChatOfResource(session: ISession, resource: URI, extUri: IExtUri, reader?: IReader): IChat | undefined {
	const chats = session.chats.read(reader);
	const chat = chats.find(candidate => extUri.isEqual(candidate.resource, resource));
	if (chat) {
		return chat;
	}
	const mainChat = session.mainChat.read(reader);
	if (extUri.isEqual(mainChat.resource, resource)) {
		return mainChat;
	}
	if (session.previousIdentities?.some(previous => extUri.isEqual(previous.resource, resource.with({ fragment: '' })))) {
		return resource.fragment ? chats.find(candidate => candidate.resource.fragment === resource.fragment) : mainChat;
	}
	return undefined;
}

/** A change of one session: see {@link ISessionsManagementService.onDidChangeSession}. */
export interface ISessionChange {
	readonly session: ISession;
	readonly kind: 'added' | 'removed' | 'changed';
}

/**
 * Event fired when sessions change within a provider.
 */
export interface ISessionsChangeEvent {
	readonly added: readonly ISession[];
	readonly removed: readonly ISession[];
	readonly changed: readonly ISession[];
}

/**
 * Payload for {@link ISessionsManagementService.onDidSendRequest}.
 */
export interface ISendRequestSentEvent {
	readonly session: ISession;
	readonly chat: IChat;
	readonly isNewSession: boolean;
	readonly isNewChat: boolean;
	/** Provider configuration captured before preparation can replace the draft. Values may be sensitive and must not be logged wholesale. */
	readonly newSessionConfig?: ISessionConfigurationSnapshot;
	/**
	 * The exact options object the send was started with, so callers can
	 * correlate a fire-and-forget (background) send with its completion.
	 */
	readonly options: ISendRequestOptions;
}

/**
 * Payload for {@link ISessionsManagementService.onDidToggleSessionStickiness}.
 */
export interface IToggleSessionStickinessEvent {
	readonly session: ISession;
	/** The session's stickiness state after the toggle. */
	readonly sticky: boolean;
}

export interface IChatDeletedEvent {
	readonly session: ISession;
	readonly sessionResource: URI;
	readonly chatResource: URI;
}

/**
 * Sessions split into recently opened and other (never opened) groups, used to
 * populate the sessions picker.
 */
export interface IRecentlyOpenedSessions {
	/** Sessions opened in this workspace, most recently opened first. */
	readonly recent: ISession[];
	/** Sessions never opened in this workspace, most recently updated first. */
	readonly other: ISession[];
}

/** Controls automatic read transitions for an active main chat. */
export interface IMarkSessionReadOptions {
	/** Preserve a user-requested unread state until the active chat advances. */
	readonly preserveExplicitUnread?: boolean;
}

/**
 * Holds one new-session draft. The draft of the main window's composer is held by
 * {@link ISessionsManagementService.defaultNewSessionSlot}; a composer elsewhere holds its own in an independent slot
 * ({@link ISessionsManagementService.createNewSessionSlot}), so its drafts and sends never replace or clear another
 * composer's draft.
 */
export interface INewSessionDraftSlot {
	readonly id: string;
	/** The draft this slot holds, or `undefined` when there is none. */
	readonly newSession: IObservable<ISession | undefined>;
	/**
	 * Creates a draft for the folder and makes it this slot's draft, replacing (and deleting) the previous one. A previous
	 * draft whose first request is being prepared is not deleted: the slot lets go of it, and its request goes on.
	 */
	createNewSession(folderUri: URI, options?: ICreateNewSessionOptions): ISession;
	/** Creates a workspace-less draft and makes it this slot's draft, replacing the previous one as {@link createNewSession} does. */
	createQuickChat(options?: ICreateNewSessionOptions): ISession;
	/**
	 * Discards this slot's draft; when `session` is given, only if it is that draft. A draft whose first request is being
	 * prepared is not deleted: the slot lets go of it, and its request goes on.
	 */
	discardNewSession(session?: ISession): void;
}

/** Options for {@link ISessionsManagementService.createNewSessionSlot}. */
export interface ICreateNewSessionSlotOptions {
	/**
	 * Asked when a foreground request of the slot ends without starting its session, while the slot is live and holds
	 * no other draft: returning `true` makes the uncreated session the slot's draft again, so the user can retry it.
	 * Otherwise the session is deleted. Without it, failed requests are never re-adopted.
	 */
	readonly readoptOnFailure?: (session: ISession) => boolean;
}

/** Fired by {@link ISessionsManagementService.onDidAcceptNewSessionRequest}. */
export interface INewSessionRequestAcceptedEvent {
	/** The accepted draft; for a foreground request, after its preparation replaced it. */
	readonly session: ISession;
	readonly owner: INewSessionDraftSlot;
	readonly background: boolean;
}

/** Fired by {@link ISessionsManagementService.onDidDispatchNewSessionRequest}. */
export interface INewSessionRequestDispatchedEvent {
	/** The session the request was sent in, after its preparation replaced the accepted draft. */
	readonly session: ISession;
	readonly owner: INewSessionDraftSlot;
}

/** Fired by {@link ISessionsManagementService.onDidEndNewSessionRequest}. */
export interface INewSessionRequestEndedEvent {
	/** The request's session, with its final id. */
	readonly session: ISession;
	readonly owner: INewSessionDraftSlot;
	readonly started: boolean;
	/** Whether the session became its owner's draft again ({@link ICreateNewSessionSlotOptions.readoptOnFailure}). */
	readonly readopted: boolean;
	/** Why the request failed, when it failed. */
	readonly error?: unknown;
}

export interface ISessionsManagementService {
	configureNewSessionDraft(session: ISession, options: ICreateNewSessionOptions, token?: CancellationToken): Promise<void>;
	readonly archivedSessionItems: IObservable<IChatSessionItemArchiveState>;
	acquireArchivedSessionItems(): IDisposable;
	readonly _serviceBrand: undefined;

	// -- Sessions --

	/**
	 * The sessions the providers list, within their listing scope: without those a provider's listing scope hides, such as
	 * the sessions of other folders in an editor window. `includeHidden` includes those sessions for cross-workspace maintenance.
	 */
	getSessions(options?: { readonly includeHidden?: boolean }): ISession[];


	/**
	 * Get new sessions whose first request is still being prepared or sent.
	 */
	getInFlightNewSessionRequests(): readonly ISession[];

	/** The submitted input while a new session is being prepared, without committing chat history. */
	getInFlightNewSessionRequest(resource: URI): Pick<ISendRequestOptions, 'query' | 'attachedContext'> | undefined;

	/**
	 * Get a session by its resource URI, also a session outside a provider's listing scope.
	 */
	getSession(resource: URI): ISession | undefined;

	/**
	 * Resolves a session resource to the one that should actually be opened.
	 * Open paths address sessions by URI, so a superseded resource (a legacy
	 * Copilot CLI session with an agent-host twin) is redirected here rather
	 * than only being hidden from the list. Returns `resource` unchanged when
	 * no provider claims it.
	 */
	resolveSessionResource(resource: URI, reason?: SessionResourceResolveReason | 'automationHistory'): Promise<URI>;

	/**
	 * Get the session and chat that own the given chat resource URI, also of a session outside a provider's listing scope.
	 * Reads the chats of the sessions through `reader`, so that a caller follows a chat into the session whose chats load
	 * with it.
	 */
	getSessionForChatResource(resource: URI, reader?: IReader): { session: ISession; chat: IChat } | undefined;

	/**
	 * Returns an opaque provider-owned target for reading a chat through the
	 * provider's session-context tool.
	 */
	getSessionContextReference(resource: URI): string | undefined;

	/**
	 * Get all session types from all registered providers, deduplicated by
	 * {@link ISessionType.id} (first provider wins). Use
	 * {@link getAllProviderSessionTypes} when provider identity matters.
	 */
	getAllSessionTypes(): ISessionType[];

	/**
	 * Get every (provider × session type) pair from all registered providers,
	 * without collapsing types that share an id. Two providers can offer the
	 * same id while differing in properties that matter — e.g. only one of them
	 * being usable without GitHub.
	 */
	getAllProviderSessionTypes(): IProviderSessionType[];

	/**
	 * Get all session types that can serve the given workspace URI, across all
	 * registered providers. Returns one entry per (provider × supported type),
	 * so the UI can group types by provider when more than one provider can
	 * serve the same workspace.
	 */
	getSessionTypesForFolder(folderUri: URI): IProviderSessionType[];

	/**
	 * Get all session types offered for quick chats, across every provider that
	 * sets {@link ISessionsProvider.supportsQuickChats}. Returns one entry per
	 * (provider × advertised type) so the UI can let the user pick a type when
	 * creating a quick chat.
	 */
	getQuickChatSessionTypes(): IProviderSessionType[];

	/** Whether the requested workspace session target is currently advertised. */
	isNewSessionTargetAvailable(folderUri: URI, options?: ICreateNewSessionOptions): boolean;

	/** Resolves the provider-owned creation context for an existing session. */
	getNewSessionTarget(providerId: string, sessionResource: URI): ISessionCreationTarget | undefined;

	/** Whether the requested quick-chat target is currently advertised. */
	isQuickChatTargetAvailable(options?: ICreateNewSessionOptions): boolean;

	/**
	 * Resolve a workspace URI to a workspace. When `preferredProviderId` is
	 * given, that provider is tried first (matching the provider-selection
	 * rules {@link createNewSession} applies for the same options) so the
	 * resolution reflects the provider that would actually be used to create
	 * a session; otherwise iterates registered providers and returns the
	 * first whose {@link ISessionsProvider.resolveWorkspace} succeeds.
	 * Returns `undefined` when no provider can resolve the URI.
	 */
	resolveWorkspace(workspaceUri: URI, preferredProviderId?: string): { providerId: string; workspace: ISessionWorkspace } | undefined;

	/**
	 * The label of the remote agent environment hosting `workspace`, for
	 * identifying it in trust prompts. `undefined` when the workspace is not
	 * hosted on a remote agent environment.
	 */
	getRemoteHostLabel(workspace: ISessionWorkspace, providerId: string): string | undefined;

	/** Whether a matching registered provider implements {@link ISessionsProvider.resolveFolderBranches} for `folderUri`. */
	canResolveFolderBranches?(folderUri: URI, options?: IResolveFolderBranchesOptions): boolean;

	/**
	 * Resolves Git repository availability, current/default branch, and local branches for `folderUri`
	 * through the matching provider, or `undefined` when no matching provider implements it.
	 */
	resolveFolderBranches?(folderUri: URI, options?: IResolveFolderBranchesOptions, token?: CancellationToken): Promise<IFolderBranchInfo | undefined>;

	/**
	 * Fires when available session types change (providers added/removed).
	 */
	readonly onDidChangeSessionTypes: Event<void>;

	/**
	 * Fires when sessions change across any provider, as they list them: see {@link getSessions}.
	 */
	readonly onDidChangeSessions: Event<ISessionsChangeEvent>;

	/**
	 * Fires with the sessions that are added, removed or change together, such as as a provider registers, each once, also
	 * a session outside a provider's listing scope, which {@link getSession} and {@link getSessionForChatResource} still
	 * find: for following a session, such as the one a chat editor shows, wherever it is listed. A session leaving or
	 * entering a listing scope is no change of it. As a provider registers, its sessions are added.
	 */
	readonly onDidChangeSession: Event<readonly ISessionChange[]>;
	/**
	 * Fires when a brand-new session is started by this window via
	 * {@link sendNewChatRequest}.
	 */
	readonly onDidStartSession: Event<ISession>;

	/**
	 * Fires immediately before a chat request is sent from this window via
	 * {@link sendNewChatRequest} or {@link sendRequest}. Listeners can use this
	 * to prewarm caches whose result is consumed by {@link onDidSendRequest}.
	 */
	readonly onWillSendRequest: Event<ISession>;

	/**
	 * Fires after a chat request was successfully sent from this window via
	 * {@link sendNewChatRequest} or {@link sendRequest}.
	 */
	readonly onDidSendRequest: Event<ISendRequestSentEvent>;

	/** Fires after a session was successfully archived via {@link archiveSession} or {@link archiveSessions}. */
	readonly onDidArchiveSession: Event<ISession>;
	/** Fires after a session was successfully unarchived via {@link unarchiveSession}. */
	readonly onDidUnarchiveSession: Event<ISession>;
	/** Fires after a session was successfully deleted via {@link deleteSession}. */
	readonly onDidDeleteSession: Event<ISession>;
	/** Fires after a chat was successfully deleted via {@link deleteChat}. */
	readonly onDidDeleteChat: Event<IChatDeletedEvent>;
	/** Fires after a chat was successfully renamed via {@link renameChat}. */
	readonly onDidRenameChat: Event<ISession>;
	/** Fires after a session was successfully renamed via {@link renameSession}. */
	readonly onDidRenameSession: Event<ISession>;
	/** Fires after a provider replaced a session (e.g. a draft graduating into a committed session). */
	readonly onDidReplaceSession: Event<ISessionReplacedEvent>;
	/** Fires when a provider moved a chat to another of its sessions (see `ISessionsProvider.onDidMoveChat`). */
	readonly onDidMoveChat: Event<IChatMovedEvent>;
	/** Fires when the user invokes a changeset operation of a session from any provider. */
	readonly onDidInvokeChangesetOperation: Event<ISessionChangesetOperationInvokedEvent>;
	/**
	 * Fires when the in-progress new session is discarded via
	 * {@link discardNewSession}: either the composer draft is abandoned without
	 * sending, or {@link sendRequest} sends into an existing session in the foreground (which
	 * discards any pending draft first). Sending the draft itself via
	 * {@link sendNewChatRequest} clears it without firing this event, as does discarding a
	 * draft whose first request is being prepared, which its request keeps.
	 */
	readonly onDidDiscardNewSession: Event<ISession>;
	/**
	 * Fires when an in-progress draft is replaced before sending,
	 * either by {@link createNewSession} or new-session preparation.
	 * Draft graduation uses {@link onDidReplaceSession} instead. A draft
	 * whose first request is being prepared is not replaced by another draft:
	 * its request keeps it.
	 */
	readonly onDidReplaceNewDraftSession: Event<{ readonly from: ISession; readonly to: ISession }>;

	// -- New Session --

	/**
	 * Observable for the in-progress new session (composed but not yet sent),
	 * or `undefined` when there is none. Owned by the model; consumers read it
	 * reactively (e.g. the view restores it into the composer slot).
	 */
	readonly newSession: IObservable<ISession | undefined>;

	/** The slot of {@link newSession}: {@link createNewSession}, {@link createQuickChat} and {@link discardNewSession}. */
	readonly defaultNewSessionSlot: INewSessionDraftSlot;

	/**
	 * Creates an independent new-session draft slot. Disposing it discards its draft, not requests it already sent,
	 * also one whose preparation is under way.
	 * Its drafts' replacements and discards fire {@link onDidReplaceNewDraftSession} and {@link onDidDiscardNewSession}
	 * as those of {@link newSession} do.
	 */
	createNewSessionSlot(options?: ICreateNewSessionSlotOptions): INewSessionDraftSlot & IDisposable;

	/**
	 * The slot that owns a session: a draft of the slot (also while {@link onDidDiscardNewSession} fires for it), or a
	 * request accepted from it until {@link onDidEndNewSessionRequest} fires. Follows the session's replacements.
	 */
	getNewSessionOwner(sessionId: string): INewSessionDraftSlot | undefined;

	/**
	 * Fires synchronously when {@link sendNewChatRequest} accepts a slot's draft, before the slot lets go of it: for a
	 * background request when it is dispatched, for a foreground request after its preparation, or as a background
	 * request when the slot lets go of the draft while its preparation is under way.
	 */
	readonly onDidAcceptNewSessionRequest: Event<INewSessionRequestAcceptedEvent>;

	/**
	 * Fires at most once for each request {@link onDidAcceptNewSessionRequest} fired for, before it ends: when its message
	 * was sent, that is, when its provider forwarded the request's {@link ISendRequestOptions.onDidCreateResponse} with a
	 * response. That can be well before the request ends, such as while the session's agent starts its tools. A provider
	 * that does not forward it does not report it: its requests only end.
	 */
	readonly onDidDispatchNewSessionRequest: Event<INewSessionRequestDispatchedEvent>;

	/**
	 * Fires once for each request {@link onDidAcceptNewSessionRequest} fired for, when it started its session, failed or
	 * was cancelled. A failure of a request from an independent slot is reported here, not as a notification.
	 */
	readonly onDidEndNewSessionRequest: Event<INewSessionRequestEndedEvent>;

	/**
	 * Observable for the Automation dialog's in-progress session draft. This is
	 * independent from {@link newSession} so the dialog cannot replace the
	 * regular New Chat composer draft.
	 */
	readonly automationSession: IObservable<ISession | undefined>;

	/**
	 * Create and track an Automation dialog session draft for the given folder.
	 */
	createAutomationSession(folderUri: URI, options?: ICreateNewSessionOptions): ISession;

	/**
	 * Create and track a workspace-less Automation dialog session draft.
	 */
	createAutomationQuickChat(options?: ICreateNewSessionOptions): ISession;

	/**
	 * Discard the matching Automation dialog session draft.
	 */
	discardAutomationSession(session?: ISession): void;

	/**
	 * Capture the provider-owned values currently selected on an Automation draft.
	 * `null` means the provider does not support capture; `undefined` means the draft was replaced.
	 */
	getAutomationSessionConfiguration(session: ISession): Promise<IAutomationSessionConfiguration | null | undefined>;

	/** Whether the session's provider can restore and capture Automation configuration. */
	supportsAutomationSessionConfiguration(session: ISession): boolean;

	/** Whether the session's provider combines Mode and Model controls on phone layouts. */
	usesCombinedNewSessionConfigPicker(session: ISession): boolean;

	/**
	 * Create a new session for the given folder.
	 *
	 * When `options.providerId` is omitted, iterates registered providers and
	 * picks the first one whose {@link ISessionsProvider.resolveWorkspace}
	 * succeeds for `folderUri` (and, when `options.sessionTypeId` is given,
	 * whose `getSessionTypes` includes it). When `options.sessionTypeId` is
	 * omitted, defaults to the chosen provider's first advertised type for
	 * the folder.
	 *
	 * Tracks the created session as the new session and returns it. Does not
	 * make it active/visible — the `ISessionsService` shows it.
	 */
	createNewSession(folderUri: URI, options?: ICreateNewSessionOptions): ISession;

	/**
	 * Create a new **quick chat**: a workspace-less session not scoped to any
	 * folder (`ISession.workspace` resolves to `undefined`).
	 *
	 * When `options.providerId` is omitted, picks the first registered provider
	 * (by `order`) that sets {@link ISessionsProvider.supportsQuickChats}. When
	 * `options.sessionTypeId` is omitted, defaults to the chosen provider's
	 * first advertised quick-chat session type.
	 *
	 * Tracks the created session as the new session and returns it. Does not
	 * make it active/visible — the `ISessionsService` shows it.
	 */
	createQuickChat(options?: ICreateNewSessionOptions): ISession;

	/**
	 * Create (or reuse an existing untitled) chat in the given session via its
	 * provider so it can be shown as the new-chat-in-session view. Pass
	 * {@link ICreateNewChatInSessionOptions.forceNew} to always create a fresh
	 * chat. Returns the chat, or `undefined` when the provider could not be
	 * resolved.
	 */
	createNewChatInSession(session: ISession, options?: ICreateNewChatInSessionOptions): Promise<IChat | undefined>;

	/**
	 * Gives `chat`, an untitled chat of `session` that has not sent a request, the chosen workspace via the session's
	 * provider (see {@link ISessionsProvider.applyNestedChatWorkspace}); `prompt` names a new worktree. Rejects with a
	 * {@link NestedChatWorkspaceError} when the workspace cannot be applied, including when the provider is unknown.
	 */
	applyNestedChatWorkspace(session: ISession, chat: IChat, workspace: INestedChatWorkspace, prompt: string): Promise<void>;

	/**
	 * Fork an existing chat into a new chat within the same session, seeded
	 * with the source chat's history up to and including the given turn. Used
	 * for the fork gesture on sessions that support forking.
	 *
	 * @param session The session containing the source chat.
	 * @param sourceChat The resource URI of the chat to fork from.
	 * @param turnId The ID of the last turn (request) to include in the fork.
	 * @param options Optional fork settings.
	 */
	forkChatInSession(session: ISession, sourceChat: URI, turnId: string, options?: IForkChatOptions): Promise<IChat>;

	/**
	 * Creates a side chat inheriting the source model/agent and, by default, conversation context.
	 * Set `includeSourceContext` to false for a fresh chat; throws if side chats are unsupported.
	 */
	createSideChatInSession(session: ISession, sourceChat: URI, turnId: string, selection?: ISideChatSelection, includeSourceContext?: boolean): Promise<IChat>;

	/**
	 * Discard the in-progress new session, disposing it through its provider to
	 * release the eagerly-acquired backend session.
	 *
	 * - When `session` is omitted, discards the current new session
	 *   unconditionally.
	 * - When `session` is provided, discards only if it is the current new
	 *   session (so closing an unrelated session never drops the draft).
	 *
	 * A draft whose first request is being prepared is not disposed: the
	 * composer only lets go of it, and its request goes on.
	 *
	 * No-op when there is no matching new session.
	 */
	discardNewSession(session?: ISession): void;

	/**
	 * Send a request, creating a new chat in the session.
	 *
	 * When {@link ISendRequestOptions.background} is set, the new-session view
	 * is kept in place (the composer does not navigate into the started
	 * session); the started session still appears in the sessions list.
	 */
	sendNewChatRequest(session: ISession, options: ISendRequestOptions): Promise<void>;

	/**
	 * Create a new session for the given folder and send a chat request to it,
	 * without navigating into the started session.
	 *
	 * A request-options factory starts after the provisional session is created,
	 * runs concurrently with its configuration, and is awaited before sending.
	 *
	 * The started session appears in the sessions list once the provider
	 * commits it, while the user's current view is left untouched. Intended for
	 * callers outside the new-session composer that want to kick off a session
	 * programmatically. Returns the committed session, or `undefined` if the
	 * service was disposed during the send. Rejects (after disposing the
	 * stranded draft) if the send fails.
	 */
	createAndSendNewChatRequest(folderUri: URI, options: NewSessionRequestOptions, createOptions?: ICreateNewSessionOptions, token?: CancellationToken): Promise<ISession | undefined>;

	/**
	 * Create a workspace-less quick chat and send a request without navigating
	 * into it. The quick chat appears in the sessions list after commit.
	 */
	createAndSendQuickChatRequest(options: ISendRequestOptions, createOptions?: ICreateNewSessionOptions, token?: CancellationToken): Promise<ISession | undefined>;

	/**
	 * Send a request for an existing chat within a session.
	 *
	 * When {@link ISendRequestOptions.background} is set, the send runs
	 * fire-and-forget and the view is not navigated into the sent chat, so the
	 * caller can keep composing (e.g. start a parallel conversation).
	 */
	sendRequest(session: ISession, chat: IChat, options: ISendRequestOptions): Promise<void>;

	/** Sends without navigating or discarding composer drafts, awaiting provider submission and propagating errors. */
	sendRequestInBackground(session: ISession, chat: IChat, options: ISendRequestOptions): Promise<void>;

	// -- Session Actions --

	/** Cancel the current request in a session's main chat. */
	cancelCurrentRequest(session: ISession): Promise<void>;

	/** Archive a session. */
	archiveSession(session: ISession): Promise<void>;

	/** Archives every session and returns its settled outcome in input order, after all operations finish. */
	archiveSessions(sessions: readonly ISession[]): Promise<readonly PromiseSettledResult<void>[]>;

	/** Permanently imports an external session through its provider without sending a message. */
	importSession(session: ISession): Promise<void>;

	/** Returns the current on-disk size, zero for confirmed absent storage, or undefined when measurement is unavailable. */
	getSessionWorktreeDiskUsage?(session: ISession, token?: CancellationToken): Promise<number | undefined>;

	/** Cheaply checks the owning host's worktrees. False confirms all roots are absent; undefined means unavailable. */
	sessionWorktreeExists?(session: ISession, token?: CancellationToken): Promise<boolean | undefined>;

	/** Reports cleanup status, optionally retrying removal without restoring or deleting session history. */
	canCleanupWorktree?(owner: ISession | IManagedSessionWorktree): boolean;
	canForceWorktreeCleanup?(owner: ISession | IManagedSessionWorktree): boolean;
	sessionWorktreeCleanup?(session: ISession, retry: boolean, force?: boolean): Promise<IAgentHostWorktreeCleanupStatus | undefined>;
	prepareSessionWorktreeCleanup(session: ISession): Promise<void>;
	listManagedWorktrees?(knownWorktrees?: readonly IManagedSessionWorktree[]): Promise<IManagedSessionWorktree[]>;
	cleanupManagedWorktree?(worktree: IManagedSessionWorktree, force?: boolean): Promise<void>;
	managedWorktreeExists?(worktree: IManagedSessionWorktree): Promise<boolean | undefined>;

	/** Unarchive a session. */
	unarchiveSession(session: ISession): Promise<void>;

	/** Archive a chat independently of its owning session. */
	archiveChat(session: ISession, chat: IChat): Promise<void>;

	/** Unarchive a chat independently of its owning session. */
	unarchiveChat(session: ISession, chat: IChat): Promise<void>;

	/**
	 * Mark a session as read or unread through its provider, which owns and
	 * persists the read state and reflects it on {@link ISession.isRead}.
	 */
	setSessionReadState(session: ISession, isRead: boolean): Promise<void>;

	/** Mark a chat as read through its provider when it supports independent chat read state. */
	markChatRead(session: ISession, chat: IChat, options?: IMarkSessionReadOptions): Promise<boolean | void>;

	/** Mark a chat as unread through its provider when it supports independent chat read state. */
	markChatUnread(session: ISession, chat: IChat): Promise<boolean | void>;

	/** Mark multiple chats as read through one provider operation when supported. */
	markChatsRead(session: ISession, chats: readonly IChat[]): Promise<void>;

	/** Mark the session's main chat as read through its provider. */
	markRead(session: ISession, options?: IMarkSessionReadOptions): Promise<boolean | void>;

	/** Mark the session's main chat as unread through its provider. */
	markUnread(session: ISession): Promise<void>;

	/** Mark all of the given sessions as read through their providers. */
	markAllRead(sessions: readonly ISession[]): Promise<void>;

	/** Delete a session. */
	deleteSession(session: ISession): Promise<void>;

	/**
	 * Delete multiple sessions at once.
	 *
	 * Groups the sessions by provider and deletes each group through its
	 * provider's batch {@link ISessionsProvider.deleteSessions}. Fires
	 * {@link onDidDeleteSession} once per deleted session.
	 */
	deleteSessions(sessions: readonly ISession[]): Promise<void>;

	/** Delete a single chat from a session by its URI, returning whether it was deleted. */
	deleteChat(session: ISession, chatUri: URI, options?: IDeleteChatOptions): Promise<boolean>;

	/** Rename a chat within a session. */
	renameChat(session: ISession, chatUri: URI, title: string): Promise<void>;

	/**
	 * Adds a folder for a chat to work in. Rejects with {@link WorkspaceNotTrustedError} when the session's workspace
	 * requires trust and the folder is not trusted. See {@link ISessionsProvider.addChatFolder}.
	 */
	addChatFolder(session: ISession, chatUri: URI, folder: URI): Promise<void>;

	/** Removes a folder a chat works in; rejects for the chat's default folder. See {@link ISessionsProvider.removeChatFolder}. */
	removeChatFolder(session: ISession, chatUri: URI, folder: URI): Promise<void>;

	/**
	 * Detaches the sessions of every provider that were created in one of the workspace configurations (`.code-workspace`
	 * files), for example when the configurations are deleted, so the sessions are listed by their folders. Rejects
	 * when a provider fails to; the others still detach theirs. See {@link ISessionsProvider.detachSessionsFromWorkspace}.
	 */
	detachSessionsFromWorkspace(workspaceFiles: readonly URI[]): Promise<void>;

	/** Rename a session, independently of its chats. */
	renameSession(session: ISession, title: string): Promise<void>;

	/** Whether the chat of `session` can be moved (see {@link moveChat}); the destination is validated when moving. */
	canMoveChat(session: ISession, chat: IChat): boolean;

	/**
	 * Move the chat of `session` after `after` in `destination` (its own session to reorder it, or another session of
	 * the same provider), or into a new session. Rejects with a user-facing message when the move is refused.
	 */
	moveChat(session: ISession, chat: IChat, destination: ISessionChatMoveTarget): Promise<void>;

	/** Whether `session` can move under another session of its provider (see {@link moveSessionUnder}). */
	canMoveSessionUnder(session: ISession): boolean;

	/**
	 * Move `session` under `destination`, its chat placed after `after` (first when `undefined`); `session` ends.
	 * Rejects with a user-facing message when the move is refused.
	 */
	moveSessionUnder(session: ISession, destination: ISession, after: IChat | undefined): Promise<void>;

	/** Remove a recorded artifact through its owning provider. */
	removeSessionArtifact(session: ISession, artifactId: string): Promise<void>;
	acquireArtifactIntegration(session: ISession, artifactId: string): Promise<IReference<IArtifactModel> | undefined>;

	/** List canvas types registered in one live chat. `undefined` is unsettled and must be followed by a canvas change when authoritative. */
	listCanvases(session: ISession, chat: IChat): Promise<SessionCanvasDefinitionSnapshot>;

	/** Open or focus one stable instance of a registered canvas type. */
	openCanvas(session: ISession, chat: IChat, canvas: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>, instanceId: string, options?: ICanvasOpenOptions): Promise<void>;

	/**
	 * Create an unlisted quick chat, on the first provider that supports it, that can start a session with a canvas
	 * instead of a message. It never replaces the New Session composer's draft. See {@link ICanvasSessionDraft}.
	 */
	createCanvasDraft(): ICanvasSessionDraft;

	/** Close one live canvas of a chat through its owning provider, notifying the extension that provides it. */
	closeCanvas(session: ISession, chat: IChat, canvas: ISessionCanvas): Promise<void>;

	/** Fires after {@link closeCanvas} closed a canvas. */
	readonly onDidCloseCanvas: Event<ISessionCanvasClosedEvent>;

	/**
	 * Observe one live canvas of a chat through its owning provider, whether or not its
	 * session is active. Holding the reference keeps the canvas live, which may keep its
	 * session resident. `undefined` when the provider cannot observe canvases.
	 */
	observeCanvas(session: ISession, chatResource: URI, canvasResource: URI): IReference<IObservable<ISessionCanvas | undefined>> | undefined;

	/**
	 * Observe the live canvases of a chat through its owning provider, whether or not its
	 * session is active. Holding the reference may keep the session resident. `undefined`
	 * when the provider cannot observe the chat's canvases.
	 */
	observeChatCanvases(session: ISession, chatResource: URI): IReference<IObservable<readonly ISessionCanvas[] | undefined>> | undefined;
}

/**
 * Payload for {@link ISessionsManagementService.onDidCloseCanvas}.
 */
export interface ISessionCanvasClosedEvent {
	readonly session: ISession;
	readonly chatResource: URI;
	readonly canvasResource: URI;
}

/**
 * An unlisted quick chat whose first content will be a canvas. It lists the canvases it can open without being started.
 * Disposing it before a canvas opens, or a canvas that does not open, leaves nothing behind.
 */
export interface ICanvasSessionDraft extends IDisposable {
	/**
	 * The ID of the draft's session, so that list state can apply to the session before it is listed. The session that
	 * opening a canvas starts replaces it under another ID; see {@link ISessionsManagementService.onDidReplaceSession}.
	 */
	readonly sessionId: string;
	/** The canvas types the draft can open; `undefined` when its extensions did not settle in time. */
	readonly canvases: Promise<SessionCanvasDefinitionSnapshot>;
	/**
	 * Opens a new canvas of `canvas`'s type, which starts the draft as a session titled after the canvas. Resolves once
	 * the session's chat publishes the canvas, or to `undefined` when the service was disposed meanwhile.
	 *
	 * The session is not shown, so its chat publishes its canvases only while they are observed: the reference keeps them
	 * observed until it is disposed, so that the caller can act on the canvas, for example pin it, first.
	 */
	open(canvas: ISessionCanvasDefinition): Promise<IReference<ICanvasReference> | undefined>;
}

export const ISessionsManagementService = createDecorator<ISessionsManagementService>('sessionsManagementService');

/** Returns an available creation target to inherit, including the provider's alternate workspace when supplied. */
export function inheritableSessionTarget(
	sessionsManagementService: ISessionsManagementService,
	session: (Pick<ISession, 'providerId' | 'sessionType'> & { readonly resource?: URI }) | undefined,
	folderUri: URI | undefined,
): Partial<ISessionCreationTarget> {
	if (!session || !folderUri) {
		return {};
	}
	const creationTarget = session.resource && sessionsManagementService.getNewSessionTarget(session.providerId, session.resource);
	if (creationTarget && sessionsManagementService.isNewSessionTargetAvailable(creationTarget.folderUri, creationTarget)) {
		return creationTarget;
	}
	const target = { providerId: session.providerId, sessionTypeId: session.sessionType };
	return sessionsManagementService.isNewSessionTargetAvailable(folderUri, target) ? target : {};
}

/**
 * Calls `onEnd` once when the new-session request of `session` from `owner` ends, following the session's replacements
 * from before its acceptance on. Register it before sending, and keep it alive for the request rather than for the UI
 * that sent it, which can be gone by then. It disposes itself after the end.
 */
export function trackNewSessionRequestEnd(sessionsManagementService: ISessionsManagementService, owner: INewSessionDraftSlot, session: ISession, onEnd: (event: INewSessionRequestEndedEvent) => void): IDisposable {
	let sessionId = session.sessionId;
	const follow = ({ from, to }: { readonly from: ISession; readonly to: ISession }) => {
		if (from.sessionId === sessionId) {
			sessionId = to.sessionId;
		}
	};
	const store = new DisposableStore();
	store.add(sessionsManagementService.onDidReplaceNewDraftSession(follow));
	store.add(sessionsManagementService.onDidReplaceSession(follow));
	store.add(sessionsManagementService.onDidEndNewSessionRequest(event => {
		if (event.owner === owner && event.session.sessionId === sessionId) {
			store.dispose();
			onEnd(event);
		}
	}));
	return store;
}

/**
 * Calls `onSent` once with the session of the new-session request of `session` from `owner` as soon as its message was sent
 * and the session can be opened: its provider reported the request's dispatch ({@link
 * ISessionsManagementService.onDidDispatchNewSessionRequest}), and lists the session, no longer as a draft. That can be well
 * before the request ends, such as while the session's agent starts its tools. A session that is listed before its message
 * is sent, such as a placeholder of a session that is still being provisioned, waits for the dispatch; a request whose
 * provider does not report it never calls it. Register it before sending, and dispose it when the request ends; it follows
 * the session's replacements, and disposes itself after the call.
 */
export function trackNewSessionRequestSent(sessionsManagementService: ISessionsManagementService, owner: INewSessionDraftSlot, session: ISession, onSent: (session: ISession) => void): IDisposable {
	let current = session;
	let dispatched = false;
	const follow = ({ from, to }: { readonly from: ISession; readonly to: ISession }) => {
		if (from.sessionId === current.sessionId) {
			current = to;
		}
	};
	const store = new DisposableStore();
	const callIfOpenable = () => {
		const known = sessionsManagementService.getSession(current.resource);
		if (known && isSessionCreated(known)) {
			store.dispose();
			onSent(known);
		}
	};
	store.add(sessionsManagementService.onDidReplaceNewDraftSession(follow));
	store.add(sessionsManagementService.onDidReplaceSession(follow));
	store.add(sessionsManagementService.onDidDispatchNewSessionRequest(event => {
		if (!dispatched && event.owner === owner && event.session.sessionId === current.sessionId) {
			dispatched = true;
			callIfOpenable();
		}
	}));
	store.add(sessionsManagementService.onDidChangeSession(changes => {
		// An empty change asks to read every session again.
		if (!dispatched || changes.length && !changes.some(change => change.kind !== 'removed' && change.session.sessionId === current.sessionId)) {
			return;
		}
		callIfOpenable();
	}));
	return store;
}

//#endregion
