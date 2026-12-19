/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../../base/common/async.js';
import { createAgentChatContext, inheritedChatFolders, isChatWorkspaceless } from '../../agentChatContext.js';
import { withMessageRequestHiddenFromTranscript, withMessageSystemInitiatedLabel } from '../../../common/meta/agentMessageMeta.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Emitter, type Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { equals } from '../../../../../base/common/objects.js';
import { basename, extUriBiasedIgnorePathCase, isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { createDecorator } from '../../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../../log/common/log.js';
import { AgentSession, AgentWorkingDirectoryChangedError, type IAgentChatContext, type IAgent, type IAgentSessionProjectInfo } from '../../../common/agent.js';
import { IAgentHostGitStateService } from '../../../common/agentHostGitStateService.js';
import { AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostGlobalAutoApproveEnabledConfigKey, platformRootSchema, platformSessionSchema } from '../../../common/agentHostSchema.js';
import { isLocalFolderUri } from '../../../common/agentHostWorkingDirectories.js';
import { toAgentWorkspaceContinuationMessageMeta } from '../../../common/meta/agentWorkspaceContinuationMeta.js';
import { ISessionDatabase, ISessionDataService } from '../../../common/sessionDataService.js';
import { SessionConfigKey } from '../../../common/sessionConfigKeys.js';
import { getReportedSessionApprovalLevel } from '../../../common/sessionConfigProperties.js';
import { AgentSystemNotificationKind, AgentSystemNotificationWorkspaceKind, serializeAgentWorkspaceTransition, type IAgentSystemNotificationMeta, type IAgentWorkspaceTransitionRecord, toAgentSystemNotificationMeta } from '../../../common/meta/agentSystemNotificationMeta.js';
import { ActionType } from '../../../common/state/sessionActions.js';
import { AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY, AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY, AH_META_WORKSPACELESS_DB_KEY, ChatInteractivity, isAhpChatChannel, ChatOriginKind, isSubagentSession, MessageKind, parseSubagentSessionUri, readSessionExternal, readSessionWorkspaceless, ResponsePartKind, SessionLifecycle, SessionStatus, withSessionHasWorkspaceTransitions, withSessionIsolatedChatWorktrees, withSessionWorkspaceless, type ISessionWithDefaultChat, type SessionConfigState, type URI as ProtocolURI } from '../../../common/state/sessionState.js';
import { AgentHostStateManager, ChatRemovalReason, IAgentHostStateManager } from '../../agentHostStateManager.js';
import { IAgentHostClientConnectionService } from '../../agentHostClientConnectionService.js';
import { IAgentConfigurationService } from '../../agentConfigurationService.js';
import { IAgentHostProviderService } from '../../agentHostProviderService.js';
import { IAgentHostAuthenticationService } from '../../agentHostAuthenticationService.js';
import { IAgentHostTurnService, type IDeferredAgentHostTurn } from '../../agentHostTurnService.js';
import type { IAgentHostCredentialSource } from '../../../common/agentHostCredentials.js';
import { IAgentHostServerToolService } from '../../shared/agentServerToolHost.js';
import { IAgentHostWorktreeIsolation, type IIsolationConfigContribution } from '../../shared/worktreeIsolation.js';
import type { IAgentServiceSessionServerToolAccessor } from '../../shared/sessionServerTools.js';
import { IAgentHostChatOwnershipService } from '../../agentHostChatOwnershipService.js';
import { isSessionScopedStateKey } from '../../agentHostSessionStateMirror.js';
import { IAgentHostSessionStateStore, SessionStateMirrorFlush, sessionStatePatch } from '../../../common/agentHostSessionStateStore.js';

const CHAT_ISOLATION_DIRECTORY_KEY = 'agentHost.chatIsolationDirectory';
const CHAT_ISOLATION_QUARANTINED_KEY = 'agentHost.chatIsolationQuarantined';

export interface IChatIsolationHost {
	readonly prepareChatWorkingDirectory: IAgentServiceSessionServerToolAccessor['prepareChatWorkingDirectory'];
	/** Moves `chat` to `directory`, keeping `additionalDirectories` (its other folders) after it when given. */
	setChatWorkingDirectory(session: URI, chat: URI, directory: URI, replaceSessionWorkspace: boolean, expectedSessionDirectories?: readonly string[], additionalDirectories?: readonly URI[]): Promise<void>;
	runWithChatCatalogLock<T>(session: URI, operation: () => Promise<T>): Promise<T>;
	/** Moves an additional folder of `chat` into a worktree of its own and returns the folder to work in. */
	isolateChatFolder?(session: URI, chat: URI, folder: URI, credentials: IAgentHostCredentialSource | undefined): Promise<URI>;
	/** Whether a move of folders of `chat` on their own is already scheduled, which a move of the chat must not race. */
	hasPendingFolderIsolation?(chat: URI): boolean;
	/**
	 * Records the pull request checked out in the folder `chat` moved to as its artifact, associates it with that folder
	 * when the folder's GitHub repository is the pull request's, and, given `baseBranch`, compares the chat's Branch
	 * Changes against it.
	 */
	linkChatPullRequest?(session: URI, chat: URI, pullRequestUrl: string, credentials: IAgentHostCredentialSource | undefined, baseBranch: string | undefined): Promise<void>;
}

/** How {@link ISessionWorkspaceConversionService.requestChatIsolation} moves a chat. */
export interface IChatIsolationRequestOptions {
	/** The chat's primary folder the user confirmed moving; the request fails when it is no longer its primary folder. */
	readonly primary?: URI;
	/** Other folders of the chat to move into worktrees of their own once the chat moved. */
	readonly isolateFolders?: readonly URI[];
	/** The source of the turn that asked, which sponsors the worktrees and the continuation. */
	readonly credentials?: IAgentHostCredentialSource;
}

/** How {@link ISessionWorkspaceConversionService.requestSessionWorkspaceUpdate} changes a chat's workspace. */
export interface ISessionWorkspaceUpdateOptions {
	/**
	 * The pull request the chat moves to: a new worktree checks it out, or the requested folder already has it checked
	 * out. It is linked to the chat once the chat moved.
	 */
	readonly pullRequestUrl?: string;
	/**
	 * Prepares the requested folder for the chat, such as by checking out a branch, once the user trusts it and before the
	 * chat moves into it. The preparation is restored when the change then fails before the chat moved.
	 */
	readonly prepareFolder?: () => Promise<IPreparedSessionWorkspaceFolder>;
}

/** What {@link ISessionWorkspaceUpdateOptions.prepareFolder} changed in the requested folder. */
export interface IPreparedSessionWorkspaceFolder {
	/** The branch the chat's Branch Changes compare against once it moved into the folder. */
	readonly baseBranch?: string;
	/** Undoes the preparation. */
	restore(): Promise<void>;
}

/** Where an isolated chat works, its session, and, once resolved with git, the repository the worktree is of. */
interface IIsolationDirectory {
	session: string;
	readonly directory: string;
	repository: URI | undefined;
}

interface IPendingSessionWorkspaceConversion {
	readonly credentials?: IAgentHostCredentialSource;
	readonly chat: URI;
	/** The chat's owning session, recorded when the conversion was requested. */
	readonly owner: string;
	readonly turnId: string;
	readonly chatOnly?: boolean;
	readonly replaceSessionWorkspace?: boolean;
	readonly workspaceFolder: URI;
	readonly previousWorkingDirectory?: URI;
	readonly previousWorkingDirectories?: readonly URI[];
	/** The other folders of a chat of several folders whose primary folder moves; it keeps them. */
	readonly keptFolders?: readonly URI[];
	/** Folders among {@link keptFolders} to move into worktrees of their own once the chat moved. */
	readonly isolateFolders?: readonly URI[];
	/** What became of each of {@link isolateFolders}, for the continuation. */
	isolatedFolderOutcomes?: string[];
	readonly isolation: boolean;
	/** The pull request the new worktree checks out, or that is checked out in the requested folder. */
	readonly pullRequestUrl?: string;
	/** See {@link ISessionWorkspaceUpdateOptions.prepareFolder}. */
	readonly prepareFolder?: () => Promise<IPreparedSessionWorkspaceFolder>;
	/** The {@link IPreparedSessionWorkspaceFolder.baseBranch} of the requested folder's preparation, once it ran. */
	preparedBaseBranch?: string;
	readonly initiatingClientId: string;
	readonly prompt: string | undefined;
	readonly showTransition: boolean;
	/** The host-owned continuation turn of a deferred conversion, once it has started. */
	continuationTurnId?: string;
	phase: 'requested' | 'converting';
	resolvedWorkingDirectory?: URI;
	transition?: IAgentWorkspaceTransitionRecord;
	transitionPersisted?: boolean;
}

interface IResolvedWorkspace {
	readonly workingDirectory: URI;
	readonly configValues: Record<string, unknown>;
	readonly isolationConfig: IIsolationConfigContribution | undefined;
	readonly isolated: boolean;
	readonly project: IAgentSessionProjectInfo | undefined;
	readonly branchName?: string;
}

/** Upper bound for restoring sibling chats before a multi-chat workspace change; the chat cannot be cancelled while it waits. */
const SIBLING_RESTORE_TIMEOUT_MS = 30_000;

/** Whether a user chat records a primary folder other than the session's own. */
function hasChatWithOwnFolder(chats: readonly { readonly origin?: { readonly kind: ChatOriginKind }; readonly workingDirectories?: readonly string[] }[], sessionFolder: string | undefined): boolean {
	return chats.some(chat => chat.origin?.kind !== ChatOriginKind.Tool && chat.workingDirectories?.[0] !== undefined && chat.workingDirectories[0] !== sessionFolder);
}

/** Whether the session has exactly one chat the user works in; transient subagent chats never count as siblings. */
export function hasSingleUserChat(chats: readonly { readonly origin?: { readonly kind: ChatOriginKind } }[]): boolean {
	return chats.filter(chat => chat.origin?.kind !== ChatOriginKind.Tool).length === 1;
}

class UnsafeProviderWorkingDirectoryError extends Error {
}

export const ISessionWorkspaceConversionService = createDecorator<ISessionWorkspaceConversionService>('sessionWorkspaceConversionService');

/** Coordinates requested workspace changes after the requesting turn has finished. */
export interface ISessionWorkspaceConversionService {
	readonly _serviceBrand: undefined;
	/** Provider support for tool registration, independent of session creation and execution readiness. */
	supportsChatIsolation(session: URI): boolean;
	canIsolateChat(chat: URI): boolean;
	/** Moves the chat to a new worktree of its primary folder, keeping its other folders (see {@link IChatIsolationRequestOptions}). */
	requestChatIsolation(chat: URI, turnId: string, initiatingClientId?: string, options?: IChatIsolationRequestOptions): void;
	restoreChatIsolation(session: ProtocolURI, chat: ProtocolURI, storageResource: ProtocolURI): Promise<void>;
	/**
	 * Returns false when the chat already uses the requested folder without needing a workspace change. See
	 * {@link ISessionWorkspaceUpdateOptions} for a change to a checkout of a pull request.
	 */
	requestSessionWorkspaceUpdate(chat: URI, turnId: string, workspaceFolder: URI, isolation: boolean, initiatingClientId?: string, credentials?: IAgentHostCredentialSource, options?: ISessionWorkspaceUpdateOptions): boolean;
	isPending(chat: ProtocolURI, sessionWide?: boolean): boolean;
	/**
	 * Fires the chat a pending or quarantined workspace change was recorded or cleared for: its own, or its session's
	 * default chat for a session-wide one. {@link isPending} may answer differently for that chat's session after it.
	 */
	readonly onDidChangePending: Event<ProtocolURI>;
	/** Whether the turn is host-owned and needed to finish an in-flight conversion, so a client must not cancel it. */
	isConversionTurn(chat: ProtocolURI, turnId: string): boolean;
	cancel(chat: ProtocolURI, turnId: string | undefined): void;
	updateSessionWorkspace(chat: ProtocolURI, turnId: string | undefined): Promise<void>;
}

/** Changes session workspaces in place while preserving session and chat identities. */
export class SessionWorkspaceConversionService extends Disposable implements ISessionWorkspaceConversionService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangePending = this._register(new Emitter<ProtocolURI>());
	readonly onDidChangePending: Event<ProtocolURI> = this._onDidChangePending.event;

	private readonly _pending = new Map<string, IPendingSessionWorkspaceConversion>();
	private readonly _quarantined = new Set<string>();
	private readonly _quarantinedChats = new Set<string>();
	private readonly _restoringChats = new Map<string, symbol>();
	private readonly _isolatedChats = new Set<string>();
	/**
	 * Where each isolated chat works, the worktree the host created for it, its session, and, once resolved with git, the
	 * repository the worktree is of: listed in its session's summary only while that is its session's project.
	 */
	private readonly _isolationDirectories = new Map<string, IIsolationDirectory>();
	/** Owning session of every chat tracked above, recorded when tracking starts. */
	private readonly _trackedChatOwners = new Map<string, string>();
	/** Each session's default chat, captured at registration so session removal can still clear its state. */
	private readonly _defaultChats = new Map<string, string>();

	constructor(
		private readonly _chatIsolationHost: IChatIsolationHost | undefined,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IAgentHostWorktreeIsolation private readonly _worktreeIsolation: IAgentHostWorktreeIsolation,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IAgentHostClientConnectionService private readonly _clientConnections: IAgentHostClientConnectionService,
		@IAgentHostTurnService private readonly _turnService: IAgentHostTurnService,
		@IAgentHostServerToolService private readonly _serverToolHost: IAgentHostServerToolService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostGitStateService private readonly _gitStateService: IAgentHostGitStateService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
	) {
		super();
		this._register(this._stateManager.onDidEmitEnvelope(envelope => {
			// A moved chat keeps its isolation state.
			if (envelope.action.type === ActionType.SessionChatRemoved && this._stateManager.chatRemovalReason(envelope.channel, envelope.action.chat) === ChatRemovalReason.Deleted) {
				this._clearChatIsolationState(envelope.action.chat);
			}
			if (envelope.action.type === ActionType.SessionReady) {
				const session = isAhpChatChannel(envelope.channel) ? this._chatOwnership.getChatOwner(envelope.channel) : envelope.channel;
				if (session !== undefined && this._stateManager.getSessionState(session)?.chats.some(chat => this.canIsolateChat(URI.parse(chat.resource)))) {
					this._serverToolHost.advertise(session);
				}
			}
			// The worktrees of its isolated chats that a session lists follow its folders, also as those become known after a restore
			if (envelope.action.type === ActionType.SessionReady && !isAhpChatChannel(envelope.channel) && this._hasIsolatedChats(envelope.channel)) {
				this._publishIsolatedChatWorktrees(envelope.channel);
			}
		}));
		this._register(this._stateManager.onDidChangeSessionWorkingDirectories(({ session }) => {
			if (this._hasIsolatedChats(session)) {
				this._publishIsolatedChatWorktrees(session);
			}
		}));
		// Its project decides which worktrees a session lists, so they follow it as it becomes known or changes
		this._register(this._stateManager.onDidChangeSessionSummary(({ session, changes }) => {
			if (changes.project !== undefined && this._hasIsolatedChats(session)) {
				this._publishIsolatedChatWorktrees(session);
			}
		}));
		this._register(this._chatOwnership.onDidRegisterChat(({ session, chat }) => {
			if (this._chatOwnership.isDefaultChat(session, chat)) {
				this._defaultChats.set(session, chat);
			}
			// An isolated chat restored before it was registered, such as its session's default chat: its session lists it now
			if (this._isolationDirectories.has(chat)) {
				this._publishIsolatedChatWorktrees(session);
			}
		}));
		// Isolation state follows a moved chat to its new owner instead of being cleared with the previous one.
		this._register(this._chatOwnership.onDidChangeChatOwner(({ chat, previous, current }) => {
			if (this._defaultChats.get(previous) === chat) {
				this._defaultChats.delete(previous);
			}
			if (this._trackedChatOwners.has(chat)) {
				this._trackedChatOwners.set(chat, current);
			}
			// The worktree of an isolated chat moves with it: the session it left no longer lists it, the session it joined does
			const isolation = this._isolationDirectories.get(chat);
			if (isolation) {
				isolation.session = current;
				this._publishIsolatedChatWorktrees(previous);
				this._publishIsolatedChatWorktrees(current);
			}
		}));
		this._register(this._stateManager.onDidRemoveSession(session => {
			const chat = this._defaultChat(session);
			this._defaultChats.delete(session);
			// A chat that moved to another session keeps its state with its new owner.
			const owner = chat === undefined ? undefined : this._chatOwnership.getChatOwner(chat);
			if (chat !== undefined && (owner === undefined || owner === session)) {
				this._clearChatIsolationState(chat);
			}
			for (const [key, owner] of [...this._trackedChatOwners]) {
				if (owner === session) {
					this._clearChatIsolationState(key);
				}
			}
		}));
	}

	private _defaultChat(session: ProtocolURI): ProtocolURI | undefined {
		return this._defaultChats.get(session) ?? this._chatOwnership.getDefaultChat(session);
	}

	/** Records the owner of a chat when it starts being tracked, so session removal can clear it later. */
	private _trackChat(chat: ProtocolURI): void {
		const owner = isAhpChatChannel(chat) ? this._chatOwnership.getChatOwner(chat) : chat;
		if (owner !== undefined) {
			this._trackedChatOwners.set(chat, owner);
		}
	}

	private _clearChatIsolationState(chat: ProtocolURI): void {
		this._trackedChatOwners.delete(chat);
		const changed = [this._pending.delete(chat), this._quarantined.delete(chat), this._quarantinedChats.delete(chat)].some(Boolean);
		this._restoringChats.delete(chat);
		this._isolatedChats.delete(chat);
		this._setIsolationDirectory(chat, undefined);
		if (changed) {
			this._onDidChangePending.fire(chat);
		}
	}

	/**
	 * Records where the isolated `chat` of `session` works, or that it is no isolated chat (`undefined`), and lists the
	 * worktrees of its session's isolated chats in the session's summary. The repository the worktree is of is resolved with
	 * git: the worktree is not listed before that is known, nor where it is not the session's project.
	 */
	private _setIsolationDirectory(chat: ProtocolURI, isolation: { readonly session: string; readonly directory: string } | undefined): void {
		const previous = this._isolationDirectories.get(chat);
		const entry: IIsolationDirectory | undefined = isolation && { ...isolation, repository: undefined };
		if (entry) {
			this._isolationDirectories.set(chat, entry);
		} else {
			this._isolationDirectories.delete(chat);
		}
		for (const session of new Set([previous && this._isolationOwner(chat, previous.session), entry && this._isolationOwner(chat, entry.session)])) {
			if (session !== undefined) {
				this._publishIsolatedChatWorktrees(session);
			}
		}
		if (entry) {
			void this._worktreeIsolation.resolveExternalWorktreeProject(URI.parse(entry.directory)).then(resolved => {
				if (this._isolationDirectories.get(chat) === entry && resolved) {
					entry.repository = resolved.project.uri;
					this._publishIsolatedChatWorktrees(this._isolationOwner(chat, entry.session));
				}
			}, error => this._logService.warn(`[SessionWorkspaceConversionService] Could not resolve the repository of ${entry.directory}: ${toErrorMessage(error)}`));
		}
	}

	/** The session an isolated chat is of now, as its owner records it once registered; else as its isolation was recorded with. */
	private _isolationOwner(chat: ProtocolURI, recorded: string): string {
		return this._chatOwnership.getChatOwner(chat) ?? recorded;
	}

	private _hasIsolatedChats(session: string): boolean {
		return [...this._isolationDirectories].some(([chat, entry]) => this._isolationOwner(chat, entry.session) === session);
	}

	/**
	 * Lists in the summary of `session` the worktrees of its isolated chats that it still works in, other than its first
	 * folder: as they change, and as its state and folders become known, such as after its chats' isolation was restored.
	 */
	private _publishIsolatedChatWorktrees(session: string): void {
		const state = this._stateManager.getSessionState(session);
		if (!state) {
			return;
		}
		const sessionDirectories = this._stateManager.getSessionSummary(session)?.workingDirectories ?? [];
		const projectUri = state.project?.uri;
		const project = projectUri !== undefined ? URI.parse(projectUri.toString()) : undefined;
		// Only a worktree of the session's own project, such as not one that a chat of it isolated in another repository
		const isolated = [...this._isolationDirectories]
			.filter(([chat, entry]) => this._isolationOwner(chat, entry.session) === session
				&& !!project && !!entry.repository && extUriBiasedIgnorePathCase.isEqual(entry.repository, project))
			.map(([, entry]) => URI.parse(entry.directory));
		// As the session names them, so that the summary lists each in the form its folders have
		const worktrees = sessionDirectories.slice(1).filter(directory => isolated.some(candidate => extUriBiasedIgnorePathCase.isEqual(candidate, URI.parse(directory))));
		const meta = withSessionIsolatedChatWorktrees(state._meta, [...new Set(worktrees)]);
		if (!equals(meta, state._meta)) {
			this._stateManager.setSessionMeta(session, meta);
		}
	}

	supportsChatIsolation(session: URI): boolean {
		const provider = this._providerService.getProviderForSession(session);
		return !!this._chatIsolationHost && !isSubagentSession(session.toString())
			&& this._worktreeIsolation.supported && provider?.agentHostCapabilities.workspaceConversion === true
			&& !!provider.setChatWorkingDirectory;
	}

	/**
	 * Whether the chat can move into a new worktree. A chat already in a worktree can still move to a worktree of
	 * a different {@link workspaceFolder}, but a chat with its own isolated worktree only when it replaces the session workspace.
	 */
	canIsolateChat(chat: URI, workspaceFolder?: URI): boolean {
		const owner = this._chatOwnership.getChatOwner(chat.toString());
		const state = owner !== undefined ? this._stateManager.getSessionState(owner) : undefined;
		const directories = state?.chats.find(candidate => candidate.resource === chat.toString())?.workingDirectories
			?? (owner !== undefined ? this._stateManager.getSessionSummary(owner)?.workingDirectories : undefined);
		const movesElsewhere = !!workspaceFolder && !!directories?.length && !isEqual(workspaceFolder, URI.parse(directories[0]));
		return this._canChangeChatWorkspace(chat, !workspaceFolder) && !!state && this._worktreeIsolation.supported
			&& (movesElsewhere || !this._isChatWorkspaceless(owner!, chat))
			&& (!!workspaceFolder || !!directories?.length)
			&& !(!movesElsewhere && state.config?.values[SessionConfigKey.Isolation] === 'worktree'
				&& directories?.[0] === this._stateManager.getSessionSummary(owner!)?.workingDirectories?.[0])
			&& (!this._isolatedChats.has(chat.toString()) || (movesElsewhere && hasSingleUserChat(state.chats)));
	}

	/** Whether the chat's workspace can change; `keepsOtherFolders` when it moves only its primary folder, keeping its others. */
	private _canChangeChatWorkspace(chat: URI, keepsOtherFolders = false): boolean {
		const owner = this._chatOwnership.getChatOwner(chat.toString());
		const state = owner !== undefined ? this._stateManager.getSessionState(owner) : undefined;
		const summary = state?.chats.find(candidate => candidate.resource === chat.toString());
		const sessionDirectories = owner !== undefined ? this._stateManager.getSessionSummary(owner)?.workingDirectories : undefined;
		// A workspace-less session's folders also list its nested chats' own folders; its default chat works in the first.
		const directories = summary?.workingDirectories
			?? (owner !== undefined && sessionDirectories && sessionDirectories.length > 1 && this._chatOwnership.isDefaultChat(owner, chat.toString()) && this._isChatWorkspaceless(owner, chat)
				? sessionDirectories.slice(0, 1)
				: sessionDirectories);
		const provider = owner !== undefined ? this._providerService.getProviderForChat(URI.parse(owner), chat) : undefined;
		const supportsMultipleWorkingDirectories = !!provider?.getDescriptor().capabilities?.multipleWorkingDirectories;
		const inheritsSessionWorkspace = summary?.workingDirectories === undefined
			&& owner !== undefined
			&& !this._chatOwnership.isDefaultChat(owner, chat.toString());
		return owner !== undefined && !!this._chatIsolationHost && !isSubagentSession(owner)
			&& provider?.agentHostCapabilities.workspaceConversion === true && !!provider.setChatWorkingDirectory && !!summary
			&& state?.lifecycle === SessionLifecycle.Ready
			&& summary.origin?.kind !== ChatOriginKind.Tool
			&& (summary.interactivity === undefined || summary.interactivity === ChatInteractivity.Full)
			&& ((summary.status ?? 0) & SessionStatus.IsArchived) === 0
			&& !readSessionExternal(state._meta)
			&& (state.status & SessionStatus.IsArchived) !== SessionStatus.IsArchived
			&& !!directories?.length && directories.every(directory => URI.parse(directory).scheme === Schemas.file)
			&& (directories.length === 1 || ((inheritsSessionWorkspace || keepsOtherFolders) && supportsMultipleWorkingDirectories))
			&& (hasSingleUserChat(state.chats) || supportsMultipleWorkingDirectories)
			&& !this.isPending(chat.toString());
	}

	requestChatIsolation(chat: URI, turnId: string, initiatingClientId?: string, { primary, isolateFolders = [], credentials }: IChatIsolationRequestOptions = {}): void {
		const clientRequiredMessage = localize('agentHost.chatIsolationRequiresTurn', "Changing a chat's workspace with this tool requires an active turn initiated by a connected client.");
		if (this._stateManager.getActiveTurnId(chat.toString()) !== turnId) {
			throw new Error(clientRequiredMessage);
		}
		initiatingClientId = this._resolveInitiatingClientId(chat, initiatingClientId, clientRequiredMessage);
		if (!this.canIsolateChat(chat)) {
			throw new Error(localize('agentHost.chatIsolationRequirements', "This chat's workspace cannot be changed to a new worktree. Its primary folder must be a local folder, and it must not already use a worktree or be changing workspace."));
		}
		const owner = this._chatOwnership.requireChatOwner(chat.toString());
		const state = this._stateManager.getSessionState(owner)!;
		const summary = state.chats.find(candidate => candidate.resource === chat.toString())!;
		// As canIsolateChat reads them
		const folders = (summary.workingDirectories ?? this._stateManager.getSessionSummary(owner)?.workingDirectories)!.map(folder => URI.parse(folder));
		const keptFolders = folders.slice(1);
		// The folders changed while the tool looked them up
		if (primary && !isEqual(folders[0], primary)) {
			throw new Error(localize('agentHost.chatIsolationPrimaryChanged', "This chat's main folder changed to {0}; ask again to move it.", folders[0].fsPath));
		}
		if (isolateFolders.some(folder => !keptFolders.some(candidate => isEqual(candidate, folder)))) {
			throw new Error(localize('agentHost.chatIsolationFolders', "Only other folders of this chat can move into worktrees with it."));
		}
		if (this._chatIsolationHost?.hasPendingFolderIsolation?.(chat)) {
			throw new Error(localize('agentHost.chatIsolationFoldersPending', "Other folders of this chat are already moving into worktrees in this turn; name all the folders to move in one request."));
		}
		this._trackChat(chat.toString());
		this._pending.set(chat.toString(), {
			chat, owner, turnId, chatOnly: true,
			// A chat of several folders keeps the others, so it never replaces the session's folders by its new one
			replaceSessionWorkspace: !keptFolders.length && hasSingleUserChat(state.chats),
			workspaceFolder: folders[0],
			...(keptFolders.length ? { previousWorkingDirectories: folders, keptFolders, isolateFolders } : {}),
			isolation: true, initiatingClientId,
			...(credentials ? { credentials } : {}),
			prompt: this._stateManager.getChatState(chat.toString())?.activeTurn?.message.text,
			showTransition: true, phase: 'requested',
		});
		this._onDidChangePending.fire(chat.toString());
	}

	/** The folders a chat works in: its own, else those it inherits from its session, as pinning would record them. */
	private _chatFolders(chat: ProtocolURI, state: ISessionWithDefaultChat): readonly string[] | undefined {
		return state.chats.find(candidate => candidate.resource === chat)?.workingDirectories
			?? (state.workingDirectories && inheritedChatFolders(this._stateManager, state.workingDirectories, readSessionWorkspaceless(state._meta)));
	}

	/** The chat's own workspace-less decision, from its recorded folders. */
	private _isChatWorkspaceless(owner: ProtocolURI, chat: URI): boolean {
		return isChatWorkspaceless(this._stateManager, chat.toString(), this._sessionStateStore.peek(URI.parse(owner)), readSessionWorkspaceless(this._stateManager.getSessionState(owner)?._meta));
	}

	/** The host-built context of a chat, with the storage the host recorded for it. */
	private _chatContext(session: URI, chat: URI): IAgentChatContext {
		return createAgentChatContext(this._stateManager, this._authenticationService, session, chat, this._chatOwnership.resolveChatStorageResource(session.toString(), chat.toString()), this._sessionStateStore.peek(session));
	}

	async restoreChatIsolation(session: ProtocolURI, chat: ProtocolURI, storageResource: ProtocolURI): Promise<void> {
		// Hydration can run before the chat is registered, so the owner and recorded storage are supplied by the caller.
		const storage = URI.parse(storageResource);
		const restore = Symbol();
		this._trackedChatOwners.set(chat, session);
		this._restoringChats.set(chat, restore);
		this._quarantinedChats.add(chat);
		this._onDidChangePending.fire(chat);
		try {
			const database = await this._sessionDataService.tryOpenDatabase(storage);
			try {
				const directory = await database?.object.getMetadata(CHAT_ISOLATION_DIRECTORY_KEY);
				const quarantined = await database?.object.getMetadata(CHAT_ISOLATION_QUARANTINED_KEY);
				if (this._restoringChats.get(chat) === restore) {
					if (directory) {
						this._isolatedChats.add(chat);
					} else {
						this._isolatedChats.delete(chat);
					}
					this._setIsolationDirectory(chat, directory ? { session, directory } : undefined);
					if (quarantined !== 'true') {
						this._quarantinedChats.delete(chat);
						this._onDidChangePending.fire(chat);
					}
				}
			} finally {
				database?.dispose();
			}
		} finally {
			if (this._restoringChats.get(chat) === restore) {
				this._restoringChats.delete(chat);
			}
		}
	}

	requestSessionWorkspaceUpdate(chat: URI, turnId: string, workspaceFolder: URI, isolation: boolean, initiatingClientId?: string, credentials?: IAgentHostCredentialSource, { pullRequestUrl, prepareFolder }: ISessionWorkspaceUpdateOptions = {}): boolean {
		initiatingClientId = this._resolveInitiatingClientId(chat, initiatingClientId);
		const { session, state, chatOnly } = this._validateSessionWorkspaceUpdate(chat, turnId, workspaceFolder, isolation);
		const chatState = this._stateManager.getChatState(chat.toString());
		const prompt = chatState?.activeTurn?.message.text;
		const key = chat.toString();
		const directories = state && this._chatFolders(key, state);
		if (chatOnly && !isolation && directories?.length === 1 && extUriBiasedIgnorePathCase.isEqual(workspaceFolder, URI.parse(directories[0]))) {
			return false;
		}
		if (session === undefined) {
			throw new Error(`Cannot change the workspace of an unregistered chat: ${key}`);
		}
		this._trackChat(key);
		this._pending.set(key, {
			chat, owner: session, turnId, workspaceFolder, isolation, initiatingClientId, prompt,
			...(credentials ? { credentials } : {}),
			...(pullRequestUrl ? { pullRequestUrl } : {}),
			...(prepareFolder ? { prepareFolder } : {}),
			showTransition: chatOnly || !!chatState?.turns.length, phase: 'requested',
			...(chatOnly ? {
				chatOnly: true, replaceSessionWorkspace: hasSingleUserChat(state!.chats),
				previousWorkingDirectory: URI.parse(directories![0]),
				previousWorkingDirectories: directories!.map(directory => URI.parse(directory)),
			} : {}),
		});
		this._onDidChangePending.fire(key);
		return true;
	}

	/**
	 * Throws when the chat's workspace cannot change from `turnId`, started by a connected client, or, given
	 * `workspaceFolder`, not to a new worktree of it: so that a tool can check before asking the user where to move it.
	 * {@link requestSessionWorkspaceUpdate} checks again.
	 */
	assertCanUpdateSessionWorkspace(chat: URI, turnId: string, initiatingClientId: string | undefined, workspaceFolder?: URI): void {
		this._resolveInitiatingClientId(chat, initiatingClientId);
		this._validateSessionWorkspaceUpdate(chat, turnId, workspaceFolder, workspaceFolder !== undefined);
	}

	/**
	 * Throws when the chat's workspace cannot change from `turnId`, or, given `workspaceFolder`, not to that folder
	 * (`isolation`: to a new worktree of it).
	 */
	private _validateSessionWorkspaceUpdate(chat: URI, turnId: string, workspaceFolder: URI | undefined, isolation: boolean) {
		const session = this._chatOwnership.getChatOwner(chat.toString());
		const state = session !== undefined ? this._stateManager.getSessionState(session) : undefined;
		// A workspace-less session converts as a whole only when its default chat, working in the session's folder rather than folders of its own, asks while all its chats share that folder; any other chat, or any chat next to one with its own folder, changes alone.
		const chatOnly = !!state && !(readSessionWorkspaceless(state._meta) && this._chatOwnership.isDefaultChat(session!, chat.toString()) && state.chats.find(candidate => candidate.resource === chat.toString())?.workingDirectories === undefined && this._isChatWorkspaceless(session!, chat) && !hasChatWithOwnFolder(state.chats, state.workingDirectories?.[0]));
		if (chatOnly) {
			if (!this._canChangeChatWorkspace(chat)) {
				throw new Error(localize('agentHost.chatWorkspaceUnavailable', "This chat's workspace cannot be changed."));
			}
			if (workspaceFolder && isolation && !this.canIsolateChat(chat, workspaceFolder)) {
				throw new Error(localize('agentHost.chatWorkspaceIsolationUnavailable', "This chat's workspace cannot be changed to a new worktree of {0}. The chat already uses a worktree of it, or worktrees are not available for it.", workspaceFolder.fsPath));
			}
			if (workspaceFolder && !isLocalFolderUri(workspaceFolder)) {
				throw new Error(localize('agentHost.chatWorkspaceInvalid', "Select an existing folder on the chat's host."));
			}
		} else {
			this._validateConversion(chat, workspaceFolder);
		}
		const activeTurnId = this._stateManager.getActiveTurnId(chat.toString());
		if (activeTurnId !== turnId) {
			throw new Error('Session workspace conversion must be requested from the active turn.');
		}
		if (this.isPending(chat.toString())) {
			throw new Error('A workspace conversion is already pending for this session.');
		}
		return { session, state, chatOnly };
	}

	/**
	 * Asks the client that started the chat's turn to trust `folder`, unless the chat's tools are auto-approved, and
	 * throws when it is not trusted. Call it before running anything in a folder the chat may move to;
	 * {@link requestSessionWorkspaceUpdate} asks again before the chat moves, which a trusted folder answers at once.
	 */
	async requireWorkspaceTrust(chat: URI, folder: URI, initiatingClientId?: string): Promise<void> {
		const session = this._chatOwnership.getChatOwner(chat.toString());
		if (session === undefined) {
			throw new Error(`Cannot require workspace trust for an unregistered chat: ${chat.toString()}`);
		}
		if (this._isWorkspaceTrustRequired(session, chat)) {
			await this._requireWorkspaceTrust(true, this._resolveInitiatingClientId(chat, initiatingClientId), folder);
		}
	}

	/** Whether moving the chat to a folder needs the user to trust it. */
	private _isWorkspaceTrustRequired(session: string, chat: URI): boolean {
		if (this._configurationService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey) === true) {
			return true;
		}
		const target = { session, chat: chat.toString() };
		const reported = getReportedSessionApprovalLevel(this._configurationService.getChatConfigState(target));
		if (reported !== undefined) {
			return reported !== 'autoApprove';
		}
		return this._configurationService.getRootValue(platformRootSchema, AgentHostGlobalAutoApproveEnabledConfigKey) !== true
			&& this._configurationService.getChatEffectiveValue(target, platformSessionSchema, SessionConfigKey.AutoApprove) !== 'autoApprove';
	}

	private _resolveInitiatingClientId(chat: URI, initiatingClientId: string | undefined, errorMessage = 'Session workspace conversion requires a turn initiated by a connected VS Code client.'): string {
		if (initiatingClientId) {
			return initiatingClientId;
		}
		const connectedClients = this._stateManager.getSessionState(chat.toString())?.activeClients
			.filter(client => this._clientConnections.isClientConnected(client.clientId)) ?? [];
		if (connectedClients.length === 1) {
			return connectedClients[0].clientId;
		}
		throw new Error(errorMessage);
	}

	isPending(chat: ProtocolURI, sessionWide = false): boolean {
		const key = this._pendingKey(chat);
		const pending = this._pending.get(key);
		return (!!pending && (!pending.chatOnly || pending.replaceSessionWorkspace || (!sessionWide && pending.chat.toString() === chat)))
			|| this._quarantined.has(key) || (!sessionWide && this._quarantinedChats.has(chat));
	}

	isConversionTurn(chat: ProtocolURI, turnId: string): boolean {
		const pending = this._pending.get(chat);
		return pending?.phase === 'converting' && pending.continuationTurnId === turnId;
	}

	private _pendingKey(chat: ProtocolURI): string {
		if (this._pending.get(chat)?.chatOnly) {
			return chat;
		}
		let session = isAhpChatChannel(chat) ? this._chatOwnership.getChatOwner(chat) ?? this._trackedChatOwners.get(chat) : chat;
		if (session === undefined) {
			return chat;
		}
		let parent;
		while ((parent = parseSubagentSessionUri(session))) {
			session = parent.parentSession.toString();
		}
		return this._defaultChat(session) ?? chat;
	}

	cancel(chat: ProtocolURI, turnId: string | undefined): void {
		const pending = this._pending.get(chat);
		if (pending && pending.turnId === turnId && pending.phase === 'requested') {
			this._pending.delete(chat);
			this._onDidChangePending.fire(chat);
		}
	}

	/** Runs the {@link IPreparedSessionWorkspaceFolder.restore} of a preparation the chat did not move into. */
	private async _restoreFolder(pending: IPendingSessionWorkspaceConversion, prepared: IPreparedSessionWorkspaceFolder | undefined): Promise<void> {
		try {
			await prepared?.restore();
		} catch (error) {
			this._logService.warn(`[SessionWorkspaceConversionService] Failed to restore ${pending.workspaceFolder.toString()} after ${pending.chat.toString()} did not move into it: ${toErrorMessage(error)}`);
		}
	}

	async updateSessionWorkspace(chat: ProtocolURI, turnId: string | undefined): Promise<void> {
		const key = this._pendingKey(chat);
		const pending = this._pending.get(key);
		if (!pending || pending.phase === 'converting' || pending.turnId !== turnId || pending.chat.toString() !== chat) {
			return;
		}

		pending.phase = 'converting';
		let continuation: IDeferredAgentHostTurn | undefined;
		try {
			continuation = this._beginContinuation(pending);
			pending.continuationTurnId = continuation.turnId;
			if (pending.showTransition) {
				pending.transition = await this._createWorkspaceTransition(pending);
			}
			pending.resolvedWorkingDirectory = pending.chatOnly
				? pending.replaceSessionWorkspace
					? await this._chatIsolationHost!.runWithChatCatalogLock(URI.parse(pending.owner), () => this._convertChat(pending, continuation!))
					: await this._convertChat(pending, continuation)
				: await this._convert(pending, continuation);
			await this._isolateFolders(pending);
			await this._linkPullRequest(pending);
			this._pending.delete(key);
			this._onDidChangePending.fire(key);
			await this._continueConversion(continuation, pending, true);
		} catch (error) {
			let conversionError = error;
			if (pending.transitionPersisted && continuation) {
				try {
					await this._discardPersistedWorkspaceTransition(pending, continuation);
				} catch (discardError) {
					conversionError = new UnsafeProviderWorkingDirectoryError(`${toErrorMessage(error)}; failed to discard the workspace transition: ${toErrorMessage(discardError)}`);
				}
			}
			this._logService.error(`[SessionWorkspaceConversionService] Failed to convert ${pending.chat.toString()}: ${toErrorMessage(conversionError)}`);
			if (conversionError instanceof UnsafeProviderWorkingDirectoryError) {
				if (this._pending.get(key) === pending) {
					this._pending.delete(key);
					(pending.chatOnly ? this._quarantinedChats : this._quarantined).add(key);
					this._onDidChangePending.fire(key);
				}
				this._failConversion(continuation, pending, conversionError);
			} else {
				if (this._pending.get(key) === pending) {
					this._pending.delete(key);
					this._onDidChangePending.fire(key);
				}
				await this._continueConversion(continuation, pending, false, conversionError);
			}
		}
	}

	/** Moves the folders the moved chat asked to isolate too, one at a time, recording each outcome for the continuation. */
	private async _isolateFolders(pending: IPendingSessionWorkspaceConversion): Promise<void> {
		if (!pending.isolateFolders?.length) {
			return;
		}
		const outcomes: string[] = [];
		for (const folder of pending.isolateFolders) {
			try {
				if (!this._chatIsolationHost?.isolateChatFolder) {
					throw new Error('Folder isolation is unavailable.');
				}
				const isolated = await this._chatIsolationHost.isolateChatFolder(URI.parse(pending.owner), pending.chat, folder, pending.credentials);
				outcomes.push(`${JSON.stringify(folder.fsPath)} is now ${JSON.stringify(isolated.fsPath)}; make every change to it there only`);
			} catch (error) {
				this._logService.warn(`[SessionWorkspaceConversionService] Failed to isolate ${folder.toString()} of ${pending.chat.toString()}: ${toErrorMessage(error)}`);
				outcomes.push(`${JSON.stringify(folder.fsPath)} could not be moved into a worktree (${toErrorMessage(error)}); do not change it, and tell the user`);
			}
		}
		pending.isolatedFolderOutcomes = outcomes;
	}

	/** Links the pull request checked out in the chat's new workspace; the move stands even when linking fails. */
	private async _linkPullRequest(pending: IPendingSessionWorkspaceConversion): Promise<void> {
		if (!pending.pullRequestUrl || !this._chatIsolationHost?.linkChatPullRequest) {
			return;
		}
		try {
			await this._chatIsolationHost.linkChatPullRequest(URI.parse(pending.owner), pending.chat, pending.pullRequestUrl, pending.credentials, pending.preparedBaseBranch);
		} catch (error) {
			this._logService.warn(`[SessionWorkspaceConversionService] Failed to link ${pending.pullRequestUrl} to ${pending.chat.toString()}: ${toErrorMessage(error)}`);
		}
	}

	private async _convertChat(pending: IPendingSessionWorkspaceConversion, continuation: IDeferredAgentHostTurn): Promise<URI> {
		const host = this._chatIsolationHost!;
		const { chat, workspaceFolder, initiatingClientId } = pending;
		const session = URI.parse(pending.owner);
		const storage = URI.parse(this._chatOwnership.resolveChatStorageResource(pending.owner, chat.toString()));
		const provider = this._providerService.getProviderForChat(session, chat)!;
		let workspaceFinalized = false;
		const assertWorkspace = (expected = pending.previousWorkingDirectories ?? [pending.previousWorkingDirectory ?? workspaceFolder]) => {
			const state = this._stateManager.getSessionState(session.toString());
			const summary = state?.chats.find(candidate => candidate.resource === chat.toString());
			const directories = state && this._chatFolders(chat.toString(), state);
			if (!summary || state?.lifecycle !== SessionLifecycle.Ready
				|| (state.status & SessionStatus.IsArchived) === SessionStatus.IsArchived
				|| ((summary.status ?? 0) & SessionStatus.IsArchived) !== 0
				|| summary.origin?.kind === ChatOriginKind.Tool
				|| (summary.interactivity !== undefined && summary.interactivity !== ChatInteractivity.Full)
				|| readSessionExternal(state._meta)
				|| (pending.isolation && !this._worktreeIsolation.supported) || !provider?.agentHostCapabilities.workspaceConversion || !provider.setChatWorkingDirectory
				|| this._providerService.getProviderForChat(session, chat) !== provider
				|| this._pending.get(chat.toString()) !== pending || this._quarantinedChats.has(chat.toString())
				|| (!workspaceFinalized && pending.isolation && state.config?.values[SessionConfigKey.Isolation] === 'worktree'
					&& isEqual(workspaceFolder, pending.previousWorkingDirectory)
					&& directories?.[0] === this._stateManager.getSessionSummary(session.toString())?.workingDirectories?.[0])
				|| (pending.replaceSessionWorkspace ? !hasSingleUserChat(state.chats) : !provider.getDescriptor().capabilities?.multipleWorkingDirectories)
				|| directories?.length !== expected.length || directories.some((directory, index) => !isEqual(URI.parse(directory), expected[index]))
				|| this._stateManager.getActiveTurnId(chat.toString()) !== continuation.turnId) {
				throw new Error(localize('agentHost.chatWorkspaceChanged', "The chat changed while preparing its new workspace."));
			}
		};
		const trustRequired = this._isWorkspaceTrustRequired(pending.owner, chat);
		assertWorkspace();
		await this._requireWorkspaceTrust(trustRequired, initiatingClientId, workspaceFolder);
		assertWorkspace();
		if (!pending.replaceSessionWorkspace) {
			// A provider can only keep a sibling in its current folder once it has restored that chat. Subagent chats never hold a folder of their own.
			const siblings = (this._stateManager.getSessionState(session.toString())?.chats ?? [])
				.filter(sibling => sibling.resource !== chat.toString() && sibling.origin?.kind !== ChatOriginKind.Tool);
			let restored: Awaited<ReturnType<AgentHostStateManager['resolveChatState']>>[] | undefined;
			try {
				restored = await raceTimeout(Promise.all(siblings.map(sibling => this._stateManager.resolveChatState(sibling.resource))), SIBLING_RESTORE_TIMEOUT_MS);
			} catch (error) {
				throw new Error(localize('agentHost.chatWorkspaceSiblingRestoreFailed', "The workspace cannot be changed because another chat in this session could not be restored: {0}", toErrorMessage(error)));
			}
			if (!restored || restored.some(state => !state)) {
				throw new Error(localize('agentHost.chatWorkspaceSiblingUnavailable', "The workspace cannot be changed because another chat in this session could not be restored."));
			}
			assertWorkspace();
		}
		const database = this._sessionDataService.openDatabase(storage);
		let providerChanged = false;
		let preparedFolder: IPreparedSessionWorkspaceFolder | undefined;
		let prepared: Awaited<ReturnType<IChatIsolationHost['prepareChatWorkingDirectory']>> | undefined;
		let workspace: IResolvedWorkspace | undefined;
		let workspaceMetadata: Readonly<Record<string, string>> | undefined;
		const release = async () => {
			try {
				await prepared?.release();
			} finally {
				await this._restoreFolder(pending, preparedFolder);
			}
		};
		try {
			preparedFolder = await pending.prepareFolder?.();
			pending.preparedBaseBranch = preparedFolder?.baseBranch;
			assertWorkspace();
			if (pending.replaceSessionWorkspace) {
				const sessionDirectory = this._stateManager.getSessionSummary(session.toString())?.workingDirectories?.[0];
				if (pending.isolation && pending.previousWorkingDirectory && sessionDirectory && isEqual(pending.previousWorkingDirectory, URI.parse(sessionDirectory))
					&& this._stateManager.getSessionState(session.toString())?.config?.values[SessionConfigKey.Isolation] === 'worktree') {
					// The session's current worktree is kept on disk; the new worktree takes over the session's worktree ownership.
					await this._worktreeIsolation.retainSessionWorktree(session, AgentSession.id(session));
					assertWorkspace();
				}
				workspace = await this._resolveWorkspace(session, chat, workspaceFolder, pending.isolation, trustRequired, initiatingClientId, pending.prompt, this._stateManager.getSessionState(session.toString())?.config?.values, pending.credentials, pending.pullRequestUrl);
				if (!pending.isolation) {
					const externalWorktree = await this._worktreeIsolation.resolveExternalWorktreeProject(workspaceFolder);
					workspace = { ...workspace, project: externalWorktree?.project ?? { uri: workspaceFolder, displayName: basename(workspaceFolder) } };
					workspaceMetadata = externalWorktree?.metadata;
				}
				prepared = {
					directory: workspace.workingDirectory,
					release: async () => {
						if (!pending.isolation) {
							return;
						}
						const error = await this._removeWorktree(session);
						if (error) {
							throw error;
						}
					},
				};
			} else {
				prepared = await host.prepareChatWorkingDirectory(session, workspaceFolder, {
					isolation: pending.isolation ? 'worktree' : 'folder', forceNewWorktree: pending.isolation, prompt: pending.prompt ?? '',
					...(pending.isolation && pending.pullRequestUrl ? { pullRequestUrl: pending.pullRequestUrl } : {}),
					...(pending.credentials ? { credentialSource: pending.credentials } : {}),
				});
				if (pending.isolation) {
					await this._requireWorkspaceTrust(trustRequired, initiatingClientId, prepared.directory, workspaceFolder);
				}
			}
			assertWorkspace();
			await database.object.setMetadata(CHAT_ISOLATION_QUARANTINED_KEY, 'true');
			assertWorkspace();
			const sessionDirectoriesBeforeProviderMove = this._stateManager.getSessionSummary(session.toString())?.workingDirectories;
			const context = { ...this._chatContext(session, chat), ...(pending.credentials ? { credentials: pending.credentials } : {}) };
			if (pending.replaceSessionWorkspace) {
				await provider.setChatWorkingDirectory!(chat, context, prepared.directory, { replaceSessionWorkspace: true });
			} else if (pending.keptFolders?.length) {
				await provider.setChatWorkingDirectory!(chat, context, prepared.directory, { additionalDirectories: pending.keptFolders });
			} else {
				await provider.setChatWorkingDirectory!(chat, context, prepared.directory);
			}
			providerChanged = true;
			assertWorkspace();
			if (!pending.isolation && pending.replaceSessionWorkspace) {
				await this._worktreeIsolation.retainSessionWorktree(session, AgentSession.id(session));
				assertWorkspace();
			}
			if (workspace?.branchName) {
				this._stateManager.setSessionMeta(session.toString(), this._gitStateService.getMaterializedWorktreeMeta(session.toString(), workspace.branchName));
			}
			await host.setChatWorkingDirectory(session, chat, prepared.directory, pending.replaceSessionWorkspace === true, sessionDirectoriesBeforeProviderMove, pending.keptFolders);
			const movedFolders = [prepared.directory, ...pending.keptFolders ?? []];
			assertWorkspace(movedFolders);
			let configValues: Record<string, unknown> | undefined;
			while (true) {
				const currentValues = this._stateManager.getSessionState(session.toString())?.config?.values;
				if (workspace) {
					configValues = { ...currentValues, [SessionConfigKey.Isolation]: workspace.configValues[SessionConfigKey.Isolation] };
					if (pending.isolation) {
						configValues[SessionConfigKey.Branch] = workspace.configValues[SessionConfigKey.Branch];
					} else {
						delete configValues[SessionConfigKey.Branch];
					}
				}
				const metadata = {
					[CHAT_ISOLATION_DIRECTORY_KEY]: pending.isolation ? prepared.directory.toString() : '',
					[CHAT_ISOLATION_QUARANTINED_KEY]: 'false',
					...(configValues ? { configValues: JSON.stringify(configValues) } : {}),
					...workspaceMetadata,
					...(pending.replaceSessionWorkspace ? { [AH_META_WORKSPACELESS_DB_KEY]: 'false' } : {}),
				};
				await this._persistConversionMetadata(session, database.object, metadata, pending.transition && { turnId: continuation.turnId, transition: pending.transition });
				if (pending.transition) {
					pending.transitionPersisted = true;
				}
				assertWorkspace(movedFolders);
				if (!workspace || equals(currentValues, this._stateManager.getSessionState(session.toString())?.config?.values)) {
					break;
				}
			}
			workspaceFinalized = true;
			if (workspace) {
				if (workspace.project) {
					this._stateManager.setSessionProject(session.toString(), { uri: workspace.project.uri.toString(), displayName: workspace.project.displayName });
				}
				this._updateIsolationConfig(session, this._stateManager.getSessionState(session.toString())?.config, configValues!, workspace.isolationConfig, pending.isolation);
				this._stateManager.setSessionMeta(session.toString(), withSessionWorkspaceless(this._stateManager.getSessionState(session.toString())?._meta, false));
			}
			if (pending.isolation) {
				this._trackChat(chat.toString());
				this._isolatedChats.add(chat.toString());
			} else {
				this._isolatedChats.delete(chat.toString());
			}
			this._setIsolationDirectory(chat.toString(), pending.isolation ? { session: session.toString(), directory: prepared.directory.toString() } : undefined);
			if (this._chatOwnership.isDefaultChat(session.toString(), chat.toString())) {
				this._stateManager.setSessionMeta(session.toString(), withSessionHasWorkspaceTransitions(this._stateManager.getSessionState(session.toString())?._meta, true));
			}
			this._serverToolHost.advertise(session.toString());
			if (pending.replaceSessionWorkspace) {
				try {
					const customizations = await provider.getChatCustomizations(chat, this._chatContext(session, chat));
					if (this._pending.get(chat.toString()) === pending) {
						this._stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionCustomizationsChanged, customizations: [...customizations] });
					}
				} catch (error) {
					this._logService.error(`[SessionWorkspaceConversionService] Failed to refresh customizations for ${session.toString()}: ${toErrorMessage(error)}`);
				}
			}
			assertWorkspace(movedFolders);
			return prepared.directory;
		} catch (error) {
			if (this._pending.get(chat.toString()) !== pending) {
				if (!providerChanged) {
					await release();
				}
				throw error;
			}
			if (providerChanged || error instanceof AgentWorkingDirectoryChangedError) {
				try {
					await database.object.setMetadata(CHAT_ISOLATION_QUARANTINED_KEY, 'true');
				} catch (persistenceError) {
					throw new UnsafeProviderWorkingDirectoryError(localize('agentHost.chatWorkspaceFinalizeAndQuarantineFailed', "The workspace change could not be finalized: {0}; failed to persist quarantine: {1}", toErrorMessage(error), toErrorMessage(persistenceError)));
				}
				throw new UnsafeProviderWorkingDirectoryError(localize('agentHost.chatWorkspaceFinalizeFailed', "The workspace change could not be finalized: {0}", toErrorMessage(error)));
			}
			try {
				await database.object.deleteMetadata([CHAT_ISOLATION_QUARANTINED_KEY]);
			} catch (persistenceError) {
				throw new UnsafeProviderWorkingDirectoryError(localize('agentHost.chatWorkspaceAndQuarantineFailed', "Changing the chat's workspace failed: {0}; failed to clear quarantine: {1}", toErrorMessage(error), toErrorMessage(persistenceError)));
			}
			await release();
			throw error;
		} finally {
			database.dispose();
		}
	}

	private async _convert(pending: IPendingSessionWorkspaceConversion, continuation: IDeferredAgentHostTurn): Promise<URI> {
		const { chat, workspaceFolder, isolation, initiatingClientId, prompt, transition } = pending;
		const { session, state, previousWorkingDirectory } = this._validateConversion(chat, workspaceFolder);
		const provider = this._providerService.getProviderForChat(session, chat);
		if (!provider?.agentHostCapabilities.workspaceConversion) {
			throw new Error(`Provider does not support changing the working directory: ${AgentSession.provider(session) ?? '(unknown)'}`);
		}
		const sessionKey = session.toString();
		const workspaceTrustRequired = this._isWorkspaceTrustRequired(sessionKey, chat);
		await this._requireWorkspaceTrust(workspaceTrustRequired, initiatingClientId, workspaceFolder);
		// Nothing is prepared or moved for a session that changed while the user was asked.
		if (!this._getUnchangedConversionState(session, chat, previousWorkingDirectory)) {
			throw new Error('The workspace-less session changed while waiting for workspace trust.');
		}
		const preparedFolder = await pending.prepareFolder?.();
		pending.preparedBaseBranch = preparedFolder?.baseBranch;
		let resolvedWorkspace: IResolvedWorkspace;
		try {
			resolvedWorkspace = await this._resolveWorkspace(session, chat, workspaceFolder, isolation, workspaceTrustRequired, initiatingClientId, prompt, state.config?.values, pending.credentials, pending.pullRequestUrl);
		} catch (error) {
			await this._restoreFolder(pending, preparedFolder);
			throw error;
		}
		let authoritativeWorkingDirectory = resolvedWorkspace.workingDirectory;
		let providerAlignmentError: AgentWorkingDirectoryChangedError | undefined;
		try {
			await provider.setWorkingDirectory(chat, this._chatContext(session, chat), resolvedWorkspace.workingDirectory);
		} catch (error) {
			if (!(error instanceof AgentWorkingDirectoryChangedError)) {
				await this._restoreFolder(pending, preparedFolder);
				const cleanupError = resolvedWorkspace.isolated ? await this._removeWorktree(session) : undefined;
				if (cleanupError) {
					throw new Error(`${toErrorMessage(error)}; failed to clean up the isolated worktree: ${toErrorMessage(cleanupError)}`);
				}
				throw error;
			}
			authoritativeWorkingDirectory = error.workingDirectory;
			providerAlignmentError = error;
		}
		if (!isEqual(authoritativeWorkingDirectory, resolvedWorkspace.workingDirectory)) {
			// The provider works elsewhere, so the chat does not move into the prepared folder.
			await this._restoreFolder(pending, preparedFolder);
			try {
				await this._requireWorkspaceTrust(workspaceTrustRequired, initiatingClientId, authoritativeWorkingDirectory);
			} catch (error) {
				const finalizationErrors = [error];
				const disposal = await this._disposeUnsafeProviderChat(provider, chat, session);
				finalizationErrors.push(...disposal.errors);
				if (resolvedWorkspace.isolated) {
					const cleanupError = await this._removeWorktree(session);
					if (cleanupError) {
						finalizationErrors.push(cleanupError);
					}
				}
				throw new UnsafeProviderWorkingDirectoryError(`The provider changed to an untrusted working directory and was disposed: ${finalizationErrors.map(error => toErrorMessage(error)).join('; ')}`);
			}
		}

		const convertedState = this._getUnchangedConversionState(session, chat, previousWorkingDirectory);
		if (!convertedState) {
			const disposal = await this._disposeUnsafeProviderChat(provider, chat, session);
			const finalizationErrors = [...disposal.errors];
			if (resolvedWorkspace.isolated) {
				const cleanupError = await this._removeWorktree(session);
				if (cleanupError) {
					finalizationErrors.push(cleanupError);
				}
			}
			throw new UnsafeProviderWorkingDirectoryError(`The workspace-less session state changed after the provider working directory changed, so the provider was disposed${finalizationErrors.length > 0 ? `: ${finalizationErrors.map(error => toErrorMessage(error)).join('; ')}` : ''}`);
		}
		const worktreeApplied = resolvedWorkspace.isolated && isEqual(authoritativeWorkingDirectory, resolvedWorkspace.workingDirectory);
		const worktreeCleanupError = resolvedWorkspace.isolated && !worktreeApplied ? await this._removeWorktree(session) : undefined;
		const configPatch: Record<string, unknown> = worktreeApplied
			? {
				[SessionConfigKey.Isolation]: 'worktree',
				[SessionConfigKey.Branch]: resolvedWorkspace.configValues[SessionConfigKey.Branch],
			}
			: { [SessionConfigKey.Isolation]: 'folder' };
		const configValues = convertedState.config || worktreeApplied
			? { ...convertedState.config?.values, ...configPatch }
			: undefined;
		let project = worktreeApplied ? resolvedWorkspace.project : undefined;
		let externalWorktreeMetadata: Readonly<Record<string, string>> | undefined;
		if (!worktreeApplied && this._worktreeIsolation.supported) {
			try {
				const externalWorktree = await this._worktreeIsolation.resolveExternalWorktreeProject(authoritativeWorkingDirectory);
				project = externalWorktree?.project;
				externalWorktreeMetadata = externalWorktree?.metadata;
			} catch (error) {
				this._logService.warn(`[SessionWorkspaceConversionService] Failed to resolve external worktree project for ${session.toString()}: ${toErrorMessage(error)}`);
			}
		}
		let persistenceError: unknown;
		const persistTransition = !!transition && this._stateManager.getActiveTurnId(chat.toString()) === continuation.turnId;
		const database = this._sessionDataService.openDatabase(session);
		try {
			const metadata = {
				[AH_META_WORKSPACELESS_DB_KEY]: 'false',
				...externalWorktreeMetadata,
			};
			if (configValues) {
				Object.assign(metadata, { configValues: JSON.stringify(configValues) });
			}
			await this._persistConversionMetadata(session, database.object, metadata, persistTransition && transition ? { turnId: continuation.turnId, transition } : undefined);
			if (persistTransition && transition) {
				pending.transitionPersisted = true;
			}
			// Every chat resumes in the converted workspace; tool chats resolve theirs through their parent.
			const chats = (this._stateManager.getSessionState(session.toString())?.chats ?? []).filter(candidate => candidate.origin?.kind !== ChatOriginKind.Tool);
			if (chats.length) {
				await this._sessionStateStore.write(session, sessionStatePatch({
					chats: chats.map(candidate => ({ chat: candidate.resource, isDefault: this._chatOwnership.isDefaultChat(session.toString(), candidate.resource), fields: { launchWorkingDirectories: [authoritativeWorkingDirectory.toString()] } })),
				}), SessionStateMirrorFlush.Immediate);
			}
		} catch (error) {
			persistenceError = error;
		} finally {
			database.dispose();
		}
		if (persistenceError) {
			const finalizationErrors = [persistenceError];
			const quarantineError = await this._persistQuarantine(session);
			if (quarantineError) {
				finalizationErrors.push(quarantineError);
			}
			throw new UnsafeProviderWorkingDirectoryError(`The provider working directory changed, but the converted session metadata could not be committed atomically: ${finalizationErrors.map(error => toErrorMessage(error)).join('; ')}`);
		}

		const finalState = this._getUnchangedConversionState(session, chat, previousWorkingDirectory, convertedState);
		if (!finalState) {
			const disposal = await this._disposeUnsafeProviderChat(provider, chat, session);
			const finalizationErrors = [...disposal.errors];
			if (resolvedWorkspace.isolated) {
				const cleanupError = await this._removeWorktree(session);
				if (cleanupError) {
					finalizationErrors.push(cleanupError);
				}
			}
			throw new UnsafeProviderWorkingDirectoryError(`The workspace-less session state changed while converted metadata was being persisted, so the provider was disposed and the session was quarantined${finalizationErrors.length > 0 ? `: ${finalizationErrors.map(error => toErrorMessage(error)).join('; ')}` : ''}`);
		}

		if (project) {
			this._stateManager.setSessionProject(session.toString(), {
				uri: project.uri.toString(),
				displayName: project.displayName,
			});
		}
		const workspaceMeta = worktreeApplied && resolvedWorkspace.branchName
			? this._gitStateService.getMaterializedWorktreeMeta(session.toString(), resolvedWorkspace.branchName)
			: finalState._meta;
		this._stateManager.setSessionMeta(
			session.toString(),
			withSessionHasWorkspaceTransitions(withSessionWorkspaceless(workspaceMeta, false), persistTransition),
		);
		this._stateManager.dispatchServerAction(session.toString(), {
			type: ActionType.SessionWorkingDirectoryReplaced,
			directory: previousWorkingDirectory,
			replacement: authoritativeWorkingDirectory.toString(),
		});
		this._updateIsolationConfig(session, finalState.config, configValues ?? configPatch, resolvedWorkspace.isolationConfig, worktreeApplied);
		this._serverToolHost.advertise(session.toString());
		try {
			const customizations = await provider.getChatCustomizations(chat, this._chatContext(session, chat));
			this._stateManager.dispatchServerAction(session.toString(), {
				type: ActionType.SessionCustomizationsChanged,
				customizations: [...customizations],
			});
		} catch (error) {
			this._logService.error(`[SessionWorkspaceConversionService] Failed to refresh customizations for ${session.toString()}: ${toErrorMessage(error)}`);
		}
		const finalizationErrors: unknown[] = [];
		if (providerAlignmentError) {
			finalizationErrors.push(providerAlignmentError);
		}
		if (worktreeCleanupError) {
			finalizationErrors.push(worktreeCleanupError);
		}
		if (finalizationErrors.length > 0) {
			throw new Error(`The workspace changed to '${authoritativeWorkingDirectory.fsPath}', but conversion did not complete cleanly: ${finalizationErrors.map(error => toErrorMessage(error)).join('; ')}`);
		}
		return authoritativeWorkingDirectory;
	}

	private async _requireWorkspaceTrust(required: boolean, clientId: string, workspace: URI, trustedParent?: URI): Promise<void> {
		if (!required) {
			return;
		}
		const trusted = await this._clientConnections.requestWorkspaceTrust(clientId, {
			workspace: workspace.toString(),
			...(trustedParent ? { trustedParent: trustedParent.toString() } : {}),
		});
		if (!trusted) {
			throw new Error(`Workspace trust was not granted for '${workspace.fsPath}'`);
		}
	}

	private async _persistQuarantine(session: URI): Promise<unknown | undefined> {
		try {
			await this._sessionStateStore.writeMetadata(session, session, { [AH_META_WORKSPACE_CONVERSION_QUARANTINED_DB_KEY]: 'true' }, SessionStateMirrorFlush.Immediate);
			return undefined;
		} catch (error) {
			return error;
		}
	}

	/**
	 * Persists conversion metadata. Session-level (store-owned) values and folder entries always go through the session state
	 * store, addressed by the SESSION resource, never to a chat's database. The remaining (per-chat) values
	 * are written to `database`, atomically with the transition when there is one (a failure there must
	 * leave nothing behind); the session-level values are applied to the store afterwards.
	 */
	private async _persistConversionMetadata(session: URI, database: ISessionDatabase, metadata: Readonly<Record<string, string>>, transition: { readonly turnId: string; readonly transition: IAgentWorkspaceTransitionRecord } | undefined): Promise<void> {
		const sessionLevel: Record<string, string> = {};
		const chatLevel: Record<string, string> = {};
		for (const [key, value] of Object.entries(metadata)) {
			// Session-scoped folder keys such as the base branch included: readers take them from central state.
			(isSessionScopedStateKey(key) ? sessionLevel : chatLevel)[key] = value;
		}
		if (transition) {
			await database.setWorkspaceConversion(transition.turnId, serializeAgentWorkspaceTransition(transition.transition), chatLevel);
		}
		if (Object.keys(sessionLevel).length > 0) {
			await this._sessionStateStore.writeMetadata(session, session, sessionLevel, SessionStateMirrorFlush.Immediate);
		}
		if (!transition && Object.keys(chatLevel).length > 0) {
			await database.setMetadataValues(chatLevel);
		}
	}

	private async _disposeUnsafeProviderChat(provider: IAgent, chat: URI, session: URI): Promise<{ readonly errors: readonly unknown[] }> {
		const errors: unknown[] = [];
		const quarantineError = await this._persistQuarantine(session);
		if (quarantineError) {
			errors.push(quarantineError);
		}
		try {
			await provider.chats.releaseChat(chat, this._chatContext(session, chat));
		} catch (error) {
			errors.push(error);
		}
		try {
			await provider.chats.disposeChat(chat, this._chatContext(session, chat));
		} catch (error) {
			errors.push(error);
		}
		return { errors };
	}

	private async _resolveWorkspace(
		session: URI,
		chat: URI,
		workspaceFolder: URI,
		isolation: boolean,
		workspaceTrustRequired: boolean,
		initiatingClientId: string,
		prompt: string | undefined,
		currentConfig: Record<string, unknown> | undefined,
		credentials?: IAgentHostCredentialSource,
		pullRequestUrl?: string,
	): Promise<IResolvedWorkspace> {
		if (!isolation) {
			const configValues: Record<string, unknown> = { ...currentConfig, [SessionConfigKey.Isolation]: 'folder' };
			delete configValues[SessionConfigKey.Branch];
			return {
				workingDirectory: workspaceFolder,
				configValues,
				isolationConfig: undefined,
				isolated: false,
				project: undefined,
			};
		}
		if (!this._worktreeIsolation.supported) {
			throw new Error('Isolated worktrees are not supported by this Agent Host.');
		}

		const requestedConfig: Record<string, unknown> = { ...currentConfig, [SessionConfigKey.Isolation]: 'worktree' };
		delete requestedConfig[SessionConfigKey.Branch];
		// The session's own pull request, if it was created from one, is not what this worktree checks out.
		delete requestedConfig[SessionConfigKey.PullRequestUrl];
		if (pullRequestUrl) {
			requestedConfig[SessionConfigKey.PullRequestUrl] = pullRequestUrl;
		}
		const isolationConfig = await this._worktreeIsolation.resolveIsolationConfig({
			workingDirectory: workspaceFolder,
			config: requestedConfig,
		});
		if (!isolationConfig || isolationConfig.isolationValue !== 'worktree' || !isolationConfig.branchValue) {
			throw new Error('An isolated worktree requires a local Git repository with at least one commit.');
		}
		const configValues = {
			...requestedConfig,
			[SessionConfigKey.Branch]: isolationConfig.branchValue,
		};
		const workingDirectory = await this._worktreeIsolation.resolveForWorkspaceConversion({
			sessionUri: session,
			sessionId: AgentSession.id(session),
			workingDirectory: workspaceFolder,
			config: configValues,
			prompt,
			...(credentials ? { credentialSource: credentials } : {}),
			onWillCreate: async metadata => {
				if (!isEqual(metadata.repositoryRoot, workspaceFolder)) {
					await this._requireWorkspaceTrust(workspaceTrustRequired, initiatingClientId, metadata.repositoryRoot);
				}
				await this._requireWorkspaceTrust(workspaceTrustRequired, initiatingClientId, metadata.worktreePath, metadata.repositoryRoot);
			},
		});
		if (!workingDirectory || isEqual(workingDirectory, workspaceFolder)) {
			throw new Error('The isolated worktree could not be created.');
		}
		this._worktreeIsolation.takePendingAnnouncement(AgentSession.id(session));
		const worktreeInfo = this._worktreeIsolation.sessionWorktreeInfo(AgentSession.id(session));
		if (!worktreeInfo) {
			const cleanupError = await this._removeWorktree(session);
			throw new Error(cleanupError
				? `The isolated worktree project could not be resolved, and cleanup failed: ${toErrorMessage(cleanupError)}`
				: 'The isolated worktree project could not be resolved.');
		}
		return { workingDirectory, configValues, isolationConfig, isolated: true, project: worktreeInfo.project, branchName: worktreeInfo.branchName };
	}

	private async _removeWorktree(session: URI): Promise<unknown | undefined> {
		const sessionId = AgentSession.id(session);
		try {
			const worktree = await this._worktreeIsolation.prepareSessionDeletion(session, sessionId);
			await this._worktreeIsolation.discardSessionWorktree(session, sessionId, worktree, {
				preserveWorkingDirectory: !readSessionWorkspaceless(this._stateManager.getSessionState(session.toString())?._meta),
			});
			return undefined;
		} catch (error) {
			return error;
		}
	}

	private _updateIsolationConfig(
		session: URI,
		currentConfig: SessionConfigState | undefined,
		configPatch: Record<string, unknown>,
		isolationConfig: IIsolationConfigContribution | undefined,
		worktreeApplied: boolean,
	): void {
		if (worktreeApplied && isolationConfig) {
			const properties = {
				...currentConfig?.schema.properties,
				[SessionConfigKey.Isolation]: isolationConfig.isolationProperty.protocol,
				...(isolationConfig.branchProperty ? { [SessionConfigKey.Branch]: isolationConfig.branchProperty.protocol } : {}),
				...(isolationConfig.worktreeBranchPrefixProperty ? { [SessionConfigKey.WorktreeBranchPrefix]: isolationConfig.worktreeBranchPrefixProperty.protocol } : {}),
				...(isolationConfig.worktreeIncludeFilesProperty ? { [SessionConfigKey.WorktreeIncludeFiles]: isolationConfig.worktreeIncludeFilesProperty.protocol } : {}),
				...(isolationConfig.worktreeSymlinkFoldersProperty ? { [SessionConfigKey.WorktreeSymlinkFolders]: isolationConfig.worktreeSymlinkFoldersProperty.protocol } : {}),
			};
			this._stateManager.setSessionConfig(session.toString(), {
				schema: { type: 'object', properties },
				values: { ...currentConfig?.values },
			});
		}
		if (this._stateManager.getSessionState(session.toString())?.config) {
			this._stateManager.dispatchServerAction(session.toString(), {
				type: ActionType.SessionConfigChanged,
				config: configPatch,
				replace: true,
			});
		}
	}

	private _getUnchangedConversionState(session: URI, chat: URI, previousWorkingDirectory: ProtocolURI, expectedState?: ISessionWithDefaultChat): ISessionWithDefaultChat | undefined {
		const state = this._stateManager.getSessionState(session.toString());
		if (!state
			|| this._pending.get(chat.toString())?.phase !== 'converting'
			|| !readSessionWorkspaceless(state._meta)
			|| (state.status & SessionStatus.IsArchived) === SessionStatus.IsArchived
			|| state.defaultChat !== chat.toString()
			|| state.workingDirectories?.length !== 1
			|| state.workingDirectories[0] !== previousWorkingDirectory
			|| (expectedState && (!equals(state._meta, expectedState._meta) || !equals(state.config, expectedState.config) || !equals(state.project, expectedState.project)))
		) {
			return undefined;
		}
		return state;
	}

	private _validateConversion(chat: URI, workspaceFolder: URI | undefined) {
		const owner = this._chatOwnership.getChatOwner(chat.toString());
		if (owner === undefined) {
			throw new Error(`Cannot change the working directory for invalid chat resource: ${chat.toString()}`);
		}
		if (workspaceFolder && (workspaceFolder.scheme !== Schemas.file || !workspaceFolder.path.startsWith('/'))) {
			throw new Error('The workspace folder must be an absolute local path or file URI.');
		}
		const session = URI.parse(owner, true);
		const state = this._stateManager.getSessionState(session.toString());
		if (!state) {
			throw new Error(`Cannot change the working directory for unknown session: ${session.toString()}`);
		}
		if (!readSessionWorkspaceless(state._meta)) {
			throw new Error('Only a workspace-less session can be converted to a workspace session.');
		}
		if ((state.status & SessionStatus.IsArchived) === SessionStatus.IsArchived) {
			throw new Error('An archived session cannot be converted to a workspace session.');
		}
		if (!this._chatOwnership.isDefaultChat(session.toString(), chat.toString()) || state.defaultChat !== chat.toString()) {
			throw new Error('Only the owning default chat can convert the session to a workspace session.');
		}
		if (state.workingDirectories?.length !== 1) {
			throw new Error('A workspace-less session must have exactly one working directory before conversion.');
		}
		return { session, state, previousWorkingDirectory: state.workingDirectories[0] };
	}

	private _beginContinuation(pending: IPendingSessionWorkspaceConversion): IDeferredAgentHostTurn {
		const continuation = this._turnService.beginDeferredTurnMessage(pending.chat, withMessageRequestHiddenFromTranscript(withMessageSystemInitiatedLabel({
			text: pending.chatOnly && pending.isolation
				? localize('agentHost.continueIsolatedMessage', "Continue the task in the worktree.")
				: localize('agentHost.continueInWorkspaceMessage', "Continue in the requested workspace."),
			origin: { kind: MessageKind.SystemNotification },
			_meta: toAgentWorkspaceContinuationMessageMeta(),
		}, pending.chatOnly && pending.isolation
			? localize('agentHost.continueIsolatedLabel', "Continue in Worktree")
			: localize('agentHost.continueInWorkspaceLabel', "Continue in Requested Workspace")), true), pending.credentials);
		return continuation;
	}

	private async _createWorkspaceTransition(pending: IPendingSessionWorkspaceConversion): Promise<IAgentWorkspaceTransitionRecord> {
		const workspaceName = basename(pending.workspaceFolder) || pending.workspaceFolder.path;
		const isWorktree = pending.isolation || await this._isExistingWorktree(pending.workspaceFolder);
		return {
			content: pending.isolation
				? localize('agentHost.chatIsolationTransitionLabel', "Workspace changed to a new worktree of {0}", workspaceName)
				: localize('agentHost.workspaceTransitionLabel', "Workspace changed to {0}", workspaceName),
			workspaceKind: isWorktree ? AgentSystemNotificationWorkspaceKind.Worktree : AgentSystemNotificationWorkspaceKind.Folder,
			workspaceName,
		};
	}

	/** Whether the folder is an existing linked Git worktree, such as one that an agent created earlier. */
	private async _isExistingWorktree(folder: URI): Promise<boolean> {
		if (!this._worktreeIsolation.supported) {
			return false;
		}
		try {
			return !!await this._worktreeIsolation.resolveExternalWorktreeProject(folder);
		} catch (error) {
			this._logService.warn(`[SessionWorkspaceConversionService] Failed to check whether ${folder.toString()} is a worktree: ${toErrorMessage(error)}`);
			return false;
		}
	}

	private async _continueConversion(continuation: IDeferredAgentHostTurn | undefined, pending: IPendingSessionWorkspaceConversion, converted: boolean, error?: unknown): Promise<void> {
		if (!continuation) {
			this._logService.error(`[SessionWorkspaceConversionService] Cannot continue workspace conversion for ${pending.chat.toString()} because its deferred turn did not start.`);
			return;
		}
		const errorMessage = error === undefined ? undefined : toErrorMessage(error).replace(/\.+$/, '');
		const pullRequest = pending.pullRequestUrl ? ` It has pull request ${pending.pullRequestUrl} checked out.` : '';
		const text = converted
			? pending.chatOnly
				? pending.isolation
					? `Only this chat now uses the worktree at ${pending.resolvedWorkingDirectory!.fsPath}${pending.keptFolders?.length ? ` instead of ${pending.workspaceFolder.fsPath}` : ''}.${pullRequest} Other chats and their folders are unchanged. The session workspace includes this worktree.${pending.isolatedFolderOutcomes?.length ? ` ${pending.isolatedFolderOutcomes.join('. ')}.` : ''} Continue the user's original task here without requesting another worktree.`
					: `Only this chat now uses the workspace at ${pending.resolvedWorkingDirectory!.fsPath}.${pullRequest} Other chats and their folders are unchanged. Continue the user's original task here. Do not change this workspace again unless the user explicitly asks.`
				: `The current session is now attached to ${(pending.resolvedWorkingDirectory ?? pending.workspaceFolder).fsPath}${pending.isolation ? ' in an isolated worktree' : ''}.${pullRequest} Continue the user's original task in this workspace. Do not request another session or workspace conversion.`
			: `The requested workspace setup did not complete successfully: ${errorMessage}. Do not run the user's task. Tell the user that workspace setup failed and include this error.`;
		const label = converted
			? localize('agentHost.workspaceSetLabel', "Workspace Set")
			: localize('agentHost.workspaceSetupFailedLabel', "Workspace Setup Failed");
		if (converted && pending.transitionPersisted && pending.transition) {
			this._publishConversionOutcome(
				pending.chat,
				continuation,
				pending.transition.content,
				{
					kind: AgentSystemNotificationKind.WorkspaceTransition,
					workspaceKind: pending.transition.workspaceKind,
					workspaceName: pending.transition.workspaceName,
				},
			);
		} else if (!converted || pending.showTransition) {
			this._publishConversionOutcome(pending.chat, continuation, label);
		}
		try {
			if (!this._turnService.continueDeferredTurnMessage(pending.chat, continuation, withMessageSystemInitiatedLabel({
				text,
				origin: { kind: MessageKind.SystemNotification },
			}, label))) {
				await this._discardPersistedWorkspaceTransition(pending, continuation);
				this._logService.info(`[SessionWorkspaceConversionService] The deferred workspace conversion turn for ${pending.chat.toString()} ended before it could continue.`);
			}
		} catch (continuationError) {
			let failure = continuationError;
			try {
				await this._discardPersistedWorkspaceTransition(pending, continuation);
			} catch (discardError) {
				failure = new Error(`${toErrorMessage(continuationError)}; failed to discard the workspace transition: ${toErrorMessage(discardError)}`);
			}
			this._logService.error(`[SessionWorkspaceConversionService] Failed to start the conversion continuation for ${pending.chat.toString()}: ${toErrorMessage(failure)}`);
			this._failConversion(continuation, pending, failure instanceof Error ? failure : new Error(toErrorMessage(failure)), false);
		}
	}

	private async _discardPersistedWorkspaceTransition(pending: IPendingSessionWorkspaceConversion, continuation: IDeferredAgentHostTurn): Promise<void> {
		if (!pending.transitionPersisted) {
			return;
		}
		await this._discardWorkspaceTransition(pending.owner, pending.chat, continuation.turnId);
		pending.transitionPersisted = false;
	}

	private async _discardWorkspaceTransition(session: string, chat: URI, turnId: string): Promise<void> {
		const storage = URI.parse(this._chatOwnership.resolveChatStorageResource(session, chat.toString()));
		const database = this._sessionDataService.openDatabase(storage);
		try {
			await database.object.deleteTurnWorkspaceTransition(turnId);
			const hasTransitions = await database.object.getMetadata(AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY) === 'true';
			if (this._chatOwnership.isDefaultChat(session, chat.toString())) {
				const state = this._stateManager.getSessionState(session);
				this._stateManager.setSessionMeta(session, withSessionHasWorkspaceTransitions(state?._meta, hasTransitions));
			}
		} finally {
			database.dispose();
		}
	}

	private _failConversion(continuation: IDeferredAgentHostTurn | undefined, pending: IPendingSessionWorkspaceConversion, error: Error, publishOutcome = true): void {
		if (!continuation) {
			this._logService.error(`[SessionWorkspaceConversionService] Cannot report workspace conversion failure for ${pending.chat.toString()} because its deferred turn did not start.`);
			return;
		}
		if (publishOutcome) {
			this._publishConversionOutcome(pending.chat, continuation, localize('agentHost.workspaceSetupFailedLabel', "Workspace Setup Failed"));
		}
		if (!this._turnService.failDeferredTurnMessage(pending.chat, continuation, {
			errorType: 'workspaceConversionFailed',
			message: toErrorMessage(error),
		})) {
			this._logService.info(`[SessionWorkspaceConversionService] The deferred workspace conversion turn for ${pending.chat.toString()} ended before its failure could be reported.`);
		}
	}

	private _publishConversionOutcome(chat: URI, continuation: IDeferredAgentHostTurn, label: string, meta?: IAgentSystemNotificationMeta): void {
		if (this._stateManager.getActiveTurnId(chat.toString()) !== continuation.turnId) {
			return;
		}
		this._stateManager.dispatchServerAction(chat.toString(), {
			type: ActionType.ChatResponsePart,
			turnId: continuation.turnId,
			part: {
				kind: ResponsePartKind.SystemNotification,
				content: label,
				...(meta ? { _meta: toAgentSystemNotificationMeta(meta) } : {}),
			},
		});
	}

	override dispose(): void {
		this._pending.clear();
		this._quarantined.clear();
		this._quarantinedChats.clear();
		this._restoringChats.clear();
		this._isolatedChats.clear();
		this._isolationDirectories.clear();
		this._trackedChatOwners.clear();
		super.dispose();
	}
}
