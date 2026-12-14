/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../base/common/async.js';
import { hash } from '../../../../base/common/hash.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { AGENT_HOST_COMMIT_CHANGESET_OPERATION_ID, AGENT_HOST_MERGE_CHANGESET_OPERATION_ID, AGENT_HOST_SYNC_CHANGESET_OPERATION_ID, AgentHostCreatePullRequestOperationId, AgentHostPullRequestOperationId } from '../../../../platform/agentHost/common/agentHostChangesetOperationService.js';
import { getAgentHostSessionTypeForTelemetry } from '../../../../platform/agentHost/common/agentHostSessionType.js';
import { readPullRequestChatMeta, readPullRequestOperationMeta } from '../../../../platform/agentHost/common/meta/agentPullRequestOperationMeta.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService, TelemetryLevel } from '../../../../platform/telemetry/common/telemetry.js';
import { logUnconfiguredSettingExperimentTrigger } from '../../../../platform/telemetry/common/experimentTrigger.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { isChatRequestFileEntry, isImageVariableEntry } from '../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { EditorChatUsage } from '../../../../workbench/contrib/chat/common/editorChatUsage.js';
import { IChatEntitlementService } from '../../../../workbench/services/chat/common/chatEntitlementService.js';
import { getExcludes, ISearchConfiguration, ISearchService, QueryType } from '../../../../workbench/services/search/common/search.js';
import { IAgentFeedbackAddedEvent, IAgentFeedbackConvertedEvent, IAgentFeedbackReplyAddedEvent, IAgentFeedbackService, IAgentFeedbackSubmittedEvent } from '../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { AgentFeedbackKind } from '../../../../workbench/contrib/sessions/browser/agentFeedbackModel.js';
import { ISessionsTasksService } from '../../chat/browser/sessionsTasksService.js';
import { IChat, ISession, ISessionWorkspace, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';
import { ISendRequestSentEvent, ISessionsChangeEvent, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IFocusedSessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { ISendRequestOptions, ISessionChangesetOperationInvokedEvent, ISessionsProvider } from '../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { ISessionsProvidersService } from '../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { classifySessionWorkspaceTopology, getNonArchivedSessionListCount, getSessionsTelemetryProviderId, getSessionWorkspaceKind, hashSessionIdForTelemetry, SessionWorkspaceKind } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { ISessionsPartService } from '../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { IWorkbenchAssignmentService } from '../../../../workbench/services/assignment/common/assignmentService.js';
import { SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionsWindowUsageService } from '../../../services/sessions/browser/sessionsWindowUsageService.js';
import { getSessionsTelemetryCopilotSku } from './sessionsAccountTelemetry.js';
import { ISessionLifecycleSummary, SessionDoneReason, SessionsLifecycleTracker } from './sessionsLifecycleTracker.js';
import { ITypedCharactersEntry, SessionsTypedCharactersTracker } from './sessionsTypedCharactersTracker.js';

/**
 * Upper bound for the `workspaceFileCount` measurement. The count comes from a
 * file search whose matches are all materialized in the renderer, so an
 * unbounded search over a very large workspace (e.g. the user's home folder)
 * exhausts the renderer heap.
 */
const MAX_WORKSPACE_FILE_COUNT = 20_000;

/** Whether a `create-pr` invocation carries Create PR form options that request a draft. */
function isDraftPullRequestCreation(metadata: Record<string, unknown> | undefined): boolean {
	try {
		return readPullRequestOperationMeta({ _meta: metadata })?.draft === true;
	} catch {
		// The host rejects malformed options; the invocation still counts.
		return false;
	}
}

/** The `draft` choice of a Create PR form chat request, or `undefined` for any other request. */
function readPullRequestChatDraft(metadata: Record<string, unknown> | undefined): boolean | undefined {
	if (!metadata) {
		return undefined;
	}
	try {
		return readPullRequestChatMeta({ _meta: metadata })?.draft;
	} catch {
		return undefined;
	}
}

/**
 * Logs the experiment trigger of {@link SESSIONS_WORKSPACES_ENABLED_SETTING} in every arm as the Agents window starts, once
 * its experiment assignments have loaded: its sessions list, New menu and New Session composer show workspaces only where
 * the experiment, from those assignments, enables them. ExP attributes the trigger to an arm by the assignment context the
 * event carries, which the window has only once they have loaded. Users who configured the setting themselves are not
 * affected by the experiment, so it logs nothing for them.
 */
export class SessionWorkspacesExperimentTriggerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionWorkspacesExperimentTrigger';

	private readonly _refetchListener = this._register(new MutableDisposable());

	constructor(
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IWorkbenchAssignmentService private readonly _assignmentService: IWorkbenchAssignmentService,
	) {
		super();
		this._logTriggerOnceAssigned();
	}

	/** Logs the trigger if the window has its assignments, or else checks again when they are next fetched. */
	private async _logTriggerOnceAssigned(): Promise<void> {
		let experiments: string[] | undefined;
		try {
			experiments = await this._assignmentService.getCurrentExperiments();
		} catch {
			// Without assignments, no experiment applies
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		if (experiments?.length) {
			logUnconfiguredSettingExperimentTrigger(this._telemetryService, this._configurationService, SESSIONS_WORKSPACES_ENABLED_SETTING);
		} else {
			// A window without cached assignments has them once they are fetched. The assignment context reaches telemetry
			// only after the refetch event, so check again rather than log from the event.
			this._refetchListener.value = Event.once(this._assignmentService.onDidRefetchAssignments)(() => this._logTriggerOnceAssigned());
		}
	}
}

/**
 * Listens to lifecycle events from {@link ISessionsManagementService} and
 * emits telemetry for them. The per-event classifications declared below are
 * intentionally flat (not composed via intersections) so that the telemetry
 * classification scanner can resolve every event from a single literal type.
 * The internal `getXxxFields` getters simply assemble the payload that is then
 * handed to the appropriate `publicLog2<...>` call site.
 */
export class SessionsTelemetryContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsTelemetry';

	/** Pending and completed workspace file counts, keyed by the scanned workspace folders so each is scanned at most once per window. */
	private readonly _workspaceFileCounts = new Map<string, Promise<number>>();
	/** Persists per-session lifecycle counters for the `agents/sessionSummary` event. */
	private readonly _lifecycleTracker: SessionsLifecycleTracker;
	/** Counts characters the user manually types into session workspace folders from this window. */
	private readonly _typedCharactersTracker: SessionsTypedCharactersTracker;
	/** Listener per provider that waits for the provider's first batch of sessions so we can run a one-time reconciliation against tracked entries. */
	private readonly _providerReconcileListeners = this._register(new DisposableMap<string>());

	constructor(
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@ISessionsService private readonly _sessionsService: ISessionsService,
		@IFocusedSessionHostService private readonly _focusedSessionHostService: IFocusedSessionHostService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IStorageService private readonly _storageService: IStorageService,
		@ISearchService private readonly _searchService: ISearchService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ICommandService commandService: ICommandService,
		@IAgentFeedbackService agentFeedbackService: IAgentFeedbackService,
		@ISessionsPartService sessionsPartService: ISessionsPartService,
		@ISessionsProvidersService sessionsProvidersService: ISessionsProvidersService,
		@ISessionsTasksService private readonly _sessionsTasksService: ISessionsTasksService,
		@IModelService modelService: IModelService,
		@ISessionsWindowUsageService sessionsWindowUsageService: ISessionsWindowUsageService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
	) {
		super();

		this._lifecycleTracker = new SessionsLifecycleTracker(this._storageService, sessionsWindowUsageService.windowOpenCount);
		// Registered after the lifecycle tracker is created but before it is
		// registered: disposing flushes buffered typing, which needs a live
		// lifecycle tracker to attribute it to.
		this._typedCharactersTracker = this._register(new SessionsTypedCharactersTracker(
			() => this._focusedSessionHostService.focusedHost.get().session.get(),
			entries => this._recordTypedCharacters(entries),
			modelService,
		));
		this._register(this._lifecycleTracker);
		// Buffered typing would otherwise be lost when the window goes away.
		this._register(this._storageService.onWillSaveState(() => this._typedCharactersTracker.flush()));

		this._register(this._sessionsManagementService.onWillSendRequest(session => {
			// Kick off the workspace file-count fetch now so it has time to
			// resolve while the provider sends the request. The result is
			// picked up by workspace when `onDidSendRequest` fires.
			void this._getWorkspaceFileCount(session.workspace.get());
		}));
		this._register(this._sessionsManagementService.onDidSendRequest(e => {
			this._logRequestSent(e);
			this._logPullRequestChatRequest(e);
		}));
		this._register(this._sessionsManagementService.onDidArchiveSession(session => this._logSessionArchived(session)));
		this._register(this._sessionsManagementService.onDidUnarchiveSession(session => this._logSessionUnarchived(session)));
		this._register(this._sessionsManagementService.onDidDeleteSession(session => this._logSessionDeleted(session)));
		this._register(this._sessionsManagementService.onDidDeleteChat(({ session }) => this._logChatDeleted(session)));
		this._register(this._sessionsManagementService.onDidRenameChat(session => this._logChatRenamed(session)));
		this._register(this._sessionsManagementService.onDidRenameSession(session => this._logSessionRenamed(session)));
		this._register(this._sessionsService.onDidToggleSessionStickiness(e => this._logSessionStickinessToggled(e.session, e.sticky)));
		this._register(sessionsPartService.onDidToggleMaximizeSession(e => this._logSessionMaximizeToggled(e.session, e.maximized)));
		this._register(this._sessionsManagementService.onDidChangeSessions(e => this._onDidChangeSessions(e)));

		// Reconcile tracked-but-missing entries (sessions deleted while this
		// client was closed) and tracked-but-already-archived entries (sessions
		// archived elsewhere) once each provider has loaded its sessions.
		for (const provider of sessionsProvidersService.getProviders({ includeSessionBackends: true })) {
			this._trackProviderForReconciliation(provider);
		}
		this._register(sessionsProvidersService.onDidChangeProviders(e => {
			for (const provider of e.removed) {
				this._providerReconcileListeners.deleteAndDispose(provider.id);
			}
			for (const provider of e.added) {
				this._trackProviderForReconciliation(provider);
			}
		}));

		this._register(commandService.onDidExecuteCommand(e => {
			// Commands fire very frequently. Match on the command id first
			// (cheap) and only resolve the session for matched ids.
			//
			// The git and pull request commands below are contributed by the
			// Copilot CLI extension for its own (`default-copilot`) sessions,
			// which have one repository, so they run on all of its changes.
			// Agent host sessions invoke changeset operations instead, which
			// are mapped in `_logChangesetOperationInvoked`.
			let log: ((session: ISession) => void) | undefined;
			switch (e.commandId) {
				case 'github.copilot.chat.createPullRequestCopilotCLIAgentSession.createPR':
					log = session => this._logCreatePullRequest(session, 'allRepositories');
					break;
				case 'github.copilot.chat.createDraftPullRequestCopilotCLIAgentSession.createDraftPR':
					log = session => this._logCreateDraftPullRequest(session, 'allRepositories');
					break;
				// Both merge the session's worktree branch into its base branch
				// locally; neither merges a pull request.
				case 'github.copilot.chat.mergeCopilotCLIAgentSessionChanges.merge':
				case 'github.copilot.chat.mergeCopilotCLIAgentSessionChanges.mergeAndSync':
					log = session => this._logMergeChanges(session, 'allRepositories');
					break;
				case 'github.copilot.chat.checkoutPullRequestReroute':
				case 'pr.checkoutFromChat':
					log = session => this._logCheckoutPullRequest(session);
					break;
				case 'github.copilot.sessions.initializeRepository':
					log = session => this._logInitializeRepository(session);
					break;
				case 'github.copilot.sessions.commit':
					log = session => this._logCommit(session, 'allRepositories');
					break;
				case 'github.copilot.sessions.commitAndSync':
					log = session => this._logCommitAndSync(session, 'allRepositories');
					break;
				case 'github.copilot.sessions.sync':
					log = session => this._logSyncChanges(session, 'allRepositories');
					break;
				case 'agentSession.restore':
					log = session => this._logSessionRestored(session);
					break;
				case 'sessions.action.fixCIChecks':
					log = session => this._logFixCIChecks(session);
					break;
				default:
					return;
			}
			const session = this._getSessionFromCommandArgs(e.args);
			if (session) {
				log(session);
			}
		}));
		this._register(this._sessionsManagementService.onDidInvokeChangesetOperation(e => this._logChangesetOperationInvoked(e)));

		this._register(agentFeedbackService.onDidAddFeedback(e => this._logFeedbackAdded(e)));
		this._register(agentFeedbackService.onDidConvertFeedback(e => this._logFeedbackConverted(e)));
		this._register(agentFeedbackService.onDidAddReply(e => this._logFeedbackReplyAdded(e)));
		this._register(agentFeedbackService.onDidSubmitFeedback(e => this._logFeedbackSubmitted(e)));

		this._register(this._sessionsTasksService.onDidRunTask(e => this._lifecycleTracker.bumpCounter(e.session, 'taskRun')));
	}

	/**
	 * Resolves the session a session-scoped command was invoked on. The first
	 * argument is expected to be either a session resource {@link URI} or a
	 * `{ resource: URI }` shape (e.g. a `ChatSessionItem`). Returns `undefined`
	 * if the argument is not a recognized session reference.
	 */
	private _getSessionFromCommandArgs(args: readonly unknown[]): ISession | undefined {
		const first = args[0];
		let resource: URI | undefined;
		if (URI.isUri(first)) {
			resource = first;
		} else if (first && typeof first === 'object' && URI.isUri((first as { resource?: unknown }).resource)) {
			resource = (first as { resource: URI }).resource;
		}
		return resource ? this._sessionsManagementService.getSession(resource) : undefined;
	}

	/**
	 * Maps changeset operations the user invoked on an agent host session to
	 * the git and pull request action counters. Every caller (Changes button
	 * bar and toolbars, Sync Changes, the Create PR form) is observed through
	 * this single event, which fires once any confirmation was accepted, so an
	 * invocation is counted whether or not it then succeeds. Operations without
	 * a counter (`checkout`, the other pull request lifecycle operations, and
	 * resource-scoped operations such as discarding a file) are ignored.
	 */
	private _logChangesetOperationInvoked({ session, operationId, metadata, isRepositoryChangeset }: ISessionChangesetOperationInvokedEvent): void {
		const scope: ChangesScope = isRepositoryChangeset ? 'oneRepository' : 'allRepositories';
		switch (operationId) {
			case AGENT_HOST_COMMIT_CHANGESET_OPERATION_ID:
				this._logCommit(session, scope);
				break;
			// Pulls and pushes the session branch. It commits nothing, so it is
			// not `commitAndSync`; agent host sessions commit and sync separately.
			case AGENT_HOST_SYNC_CHANGESET_OPERATION_ID:
				this._logSyncChanges(session, scope);
				break;
			// "Merge Changes" merges the worktree branch into its base branch
			// locally; it does not touch a pull request.
			case AGENT_HOST_MERGE_CHANGESET_OPERATION_ID:
				this._logMergeChanges(session, scope);
				break;
			case AgentHostPullRequestOperationId.Merge:
				this._logMergePullRequest(session, scope);
				break;
			// The Create PR form sends the chosen options as metadata. Without
			// them (hosts that cannot prepare the form) a ready pull request is
			// created.
			case AgentHostCreatePullRequestOperationId.Create:
				if (isDraftPullRequestCreation(metadata)) {
					this._logCreateDraftPullRequest(session, scope);
				} else {
					this._logCreatePullRequest(session, scope);
				}
				break;
			// Fixed variants that current hosts replaced with the form's options
			// but older hosts may still advertise.
			case AgentHostCreatePullRequestOperationId.CreateAutoMerge:
			case AgentHostCreatePullRequestOperationId.CreateAutoSquash:
			case AgentHostCreatePullRequestOperationId.CreateAutoRebase:
			case AgentHostCreatePullRequestOperationId.CreateAgentMerge:
				this._logCreatePullRequest(session, scope);
				break;
			case AgentHostCreatePullRequestOperationId.CreateDraft:
			case AgentHostCreatePullRequestOperationId.CreateDraftAgentMerge:
				this._logCreateDraftPullRequest(session, scope);
				break;
		}
	}

	/**
	 * The Create PR form can also hand pull request creation to the agent
	 * ("Send Create PR Message"): it sends a chat request instead of invoking
	 * the operation, carrying the form's options as metadata. That is the same
	 * user action as submitting the form, so it is counted the same way.
	 */
	private _logPullRequestChatRequest({ session, options }: ISendRequestSentEvent): void {
		const draft = readPullRequestChatDraft(options.metadata);
		if (draft === true) {
			this._logCreateDraftPullRequest(session, 'unknown');
		} else if (draft === false) {
			this._logCreatePullRequest(session, 'unknown');
		}
	}

	// -- event handlers --------------------------------------------------------

	private _logRequestSent(e: ISendRequestSentEvent): void {
		const { session, chat, isNewSession, isNewChat, newSessionConfig, options } = e;

		if (isNewChat) {
			const wasTracked = this._lifecycleTracker.isTracked(session.sessionId);
			this._lifecycleTracker.recordNewChatRequestSent(session);
			if (!wasTracked) {
				void this._sessionsTasksService.getAllTasks(session).then(tasks => {
					const hasWorktreeCreatedTask = tasks.some(t => t.task.runOptions?.runOn === 'worktreeCreated');
					this._lifecycleTracker.recordFirstRequestTaskInfo(session, { hasWorktreeCreatedTask, configuredTasksCount: tasks.length });
				});
			}
		} else {
			this._lifecycleTracker.recordRequestSent(session);
		}

		const allSessions = this._sessionsManagementService.getSessions();
		const visibleSessionsCount = this._sessionsService.slotPanes.get().filter(pane => pane.session.get() !== undefined).length;
		const nonArchivedSessionListCount = getNonArchivedSessionListCount(allSessions);
		// Snapshot all synchronous fields now so the event reflects the state at
		// the time of the send, not when the async file-count fetch resolves.
		const workspace = session.workspace.get();
		const isolationKind = isNewSession ? newSessionConfig?.isolation : undefined;
		const requestCounters = isNewSession
			? this._lifecycleTracker.incrementAndGetUserRequestCounters(session)
			: this._lifecycleTracker.getUserRequestCounters(session);
		const sync = {
			...new EditorChatUsage(this._storageService).getTelemetry(),
			isNewSession,
			isNewChat,
			visibleSessionsCount,
			nonArchivedSessionListCount,
			...this._getRequestFields(options),
			...this._getSessionFields(session),
			...this._getChatFields(chat),
			...this._getAllSessionsFields(session, allSessions),
			...requestCounters,
		};
		void this._getWorkspaceFileCount(workspace).then(workspaceFileCount => {
			this._telemetryService.publicLog2<SessionRequestSentEvent, SessionRequestSentClassification>('agents/requestSent', {
				...sync,
				...this._getWorkspaceFields(workspace, workspaceFileCount, isolationKind),
				...this._getWorkspaceTopologyFields(workspace),
			});
		});
	}

	private _logSessionArchived(session: ISession): void {
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, SessionArchivedClassification>('agents/sessionArchived', payload);
		});
		this._fireSessionSummary(session, 'archived');
	}

	private _logSessionUnarchived(session: ISession): void {
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, SessionUnarchivedClassification>('agents/sessionUnarchived', payload);
		});
	}

	private _logSessionDeleted(session: ISession): void {
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, SessionDeletedClassification>('agents/sessionDeleted', payload);
		});
		this._fireSessionSummary(session, 'deleted');
	}

	private _logChatDeleted(session: ISession): void {
		this._lifecycleTracker.bumpCounter(session, 'chatDeleted');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, ChatDeletedClassification>('agents/chatDeleted', payload);
		});
	}

	private _logChatRenamed(session: ISession): void {
		this._lifecycleTracker.bumpCounter(session, 'chatRenamed');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, ChatRenamedClassification>('agents/chatRenamed', payload);
		});
	}

	private _logSessionRenamed(session: ISession): void {
		this._lifecycleTracker.bumpCounter(session, 'sessionRenamed');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, SessionRenamedClassification>('agents/sessionRenamed', payload);
		});
	}

	private _logSessionStickinessToggled(session: ISession, sticky: boolean): void {
		this._lifecycleTracker.bumpCounter(session, 'stickinessToggled');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionStickinessToggledEvent, SessionStickinessToggledClassification>('agents/sessionStickinessToggled', {
				...payload,
				sticky,
			});
		});
	}

	private _logSessionMaximizeToggled(session: ISession, maximized: boolean): void {
		this._lifecycleTracker.bumpCounter(session, 'maximizeToggled');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionMaximizeToggledEvent, SessionMaximizeToggledClassification>('agents/sessionMaximizeToggled', {
				...payload,
				maximized,
			});
		});
	}

	private _logCreatePullRequest(session: ISession, scope: ChangesScope): void {
		this._lifecycleTracker.bumpCounter(session, 'createPullRequest');
		void this._getChangesActionPayload(session, scope).then(payload => {
			this._telemetryService.publicLog2<ChangesActionEvent, CreatePullRequestClassification>('agents/createPullRequest', payload);
		});
	}

	private _logCreateDraftPullRequest(session: ISession, scope: ChangesScope): void {
		this._lifecycleTracker.bumpCounter(session, 'createDraftPullRequest');
		void this._getChangesActionPayload(session, scope).then(payload => {
			this._telemetryService.publicLog2<ChangesActionEvent, CreateDraftPullRequestClassification>('agents/createDraftPullRequest', payload);
		});
	}

	private _logMergePullRequest(session: ISession, scope: ChangesScope): void {
		this._lifecycleTracker.bumpCounter(session, 'mergePullRequest');
		void this._getChangesActionPayload(session, scope).then(payload => {
			this._telemetryService.publicLog2<ChangesActionEvent, MergePullRequestClassification>('agents/mergePullRequest', payload);
		});
	}

	private _logMergeChanges(session: ISession, scope: ChangesScope): void {
		this._lifecycleTracker.bumpCounter(session, 'mergeChanges');
		void this._getChangesActionPayload(session, scope).then(payload => {
			this._telemetryService.publicLog2<ChangesActionEvent, MergeChangesClassification>('agents/mergeChanges', payload);
		});
	}

	private _logCheckoutPullRequest(session: ISession): void {
		this._lifecycleTracker.bumpCounter(session, 'checkoutPullRequest');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, CheckoutPullRequestClassification>('agents/checkoutPullRequest', payload);
		});
	}

	private _logInitializeRepository(session: ISession): void {
		this._lifecycleTracker.bumpCounter(session, 'initializeRepository');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, InitializeRepositoryClassification>('agents/initializeRepository', payload);
		});
	}

	private _logCommit(session: ISession, scope: ChangesScope): void {
		this._lifecycleTracker.bumpCounter(session, 'commit');
		void this._getChangesActionPayload(session, scope).then(payload => {
			this._telemetryService.publicLog2<ChangesActionEvent, CommitClassification>('agents/commit', payload);
		});
	}

	private _logCommitAndSync(session: ISession, scope: ChangesScope): void {
		this._lifecycleTracker.bumpCounter(session, 'commitAndSync');
		void this._getChangesActionPayload(session, scope).then(payload => {
			this._telemetryService.publicLog2<ChangesActionEvent, CommitAndSyncClassification>('agents/commitAndSync', payload);
		});
	}

	private _logSyncChanges(session: ISession, scope: ChangesScope): void {
		this._lifecycleTracker.bumpCounter(session, 'syncChanges');
		void this._getChangesActionPayload(session, scope).then(payload => {
			this._telemetryService.publicLog2<ChangesActionEvent, SyncChangesClassification>('agents/syncChanges', payload);
		});
	}

	private _logSessionRestored(session: ISession): void {
		this._lifecycleTracker.bumpCounter(session, 'sessionRestored');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, SessionRestoredClassification>('agents/sessionRestored', payload);
		});
	}

	private _logFixCIChecks(session: ISession): void {
		this._lifecycleTracker.bumpCounter(session, 'fixCIChecks');
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<SessionActionEvent, FixCIChecksClassification>('agents/fixCIChecks', payload);
		});
	}

	private _logFeedbackAdded(e: IAgentFeedbackAddedEvent): void {
		const session = this._sessionsManagementService.getSession(e.sessionResource);
		if (!session) {
			return;
		}
		this._lifecycleTracker.bumpCounter(session, 'feedbackAdded');
		const hasSuggestion = !!e.feedback.suggestion;
		const hasExistingFeedbackForFile = e.hasExistingFeedbackForFile;
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<FeedbackAddedEvent, FeedbackAddedClassification>('agents/feedbackAdded', {
				...payload,
				hasSuggestion,
				hasExistingFeedbackForFile,
			});
		});
	}

	private _logFeedbackConverted(e: IAgentFeedbackConvertedEvent): void {
		const session = this._sessionsManagementService.getSession(e.sessionResource);
		if (!session) {
			return;
		}
		this._lifecycleTracker.bumpCounter(session, 'feedbackConverted');
		const feedbackKind = e.kind;
		const hasSuggestion = !!e.feedback.suggestion;
		const hasExistingFeedbackForFile = e.hasExistingFeedbackForFile;
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<FeedbackConvertedEvent, FeedbackConvertedClassification>('agents/feedbackConverted', {
				...payload,
				feedbackKind,
				hasSuggestion,
				hasExistingFeedbackForFile,
			});
		});
	}

	private _logFeedbackReplyAdded(e: IAgentFeedbackReplyAddedEvent): void {
		const session = this._sessionsManagementService.getSession(e.sessionResource);
		if (!session) {
			return;
		}
		this._lifecycleTracker.bumpCounter(session, 'feedbackReplyAdded');
		const feedbackKind = e.feedback.kind;
		const replyCount = e.replyCount;
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<FeedbackReplyAddedEvent, FeedbackReplyAddedClassification>('agents/feedbackReplyAdded', {
				...payload,
				feedbackKind,
				replyCount,
			});
		});
	}

	private _logFeedbackSubmitted(e: IAgentFeedbackSubmittedEvent): void {
		const session = this._sessionsManagementService.getSession(e.sessionResource);
		if (!session) {
			return;
		}
		this._lifecycleTracker.bumpCounter(session, 'feedbackSubmitted');
		const { totalCount, userCount, codeReviewCount, prReviewCount, replyCount } = e;
		void this._getSessionActionPayload(session).then(payload => {
			this._telemetryService.publicLog2<FeedbackSubmittedEvent, FeedbackSubmittedClassification>('agents/feedbackSubmitted', {
				...payload,
				totalCount,
				userCount,
				codeReviewCount,
				prReviewCount,
				replyCount,
			});
		});
	}

	// -- cross-client session-done detection -----------------------------------

	/**
	 * Reacts to the session list changing across all providers and emits a
	 * `agents/sessionSummary` event for tracked sessions that the user
	 * finished (archived or deleted) in a different client. Local archive /
	 * delete are handled directly by {@link _logSessionArchived} /
	 * {@link _logSessionDeleted}; the deferred timer here gives those handlers
	 * a chance to claim the tracked entry first so the `doneReason` is
	 * reported as `archived` / `deleted` rather than `archivedRemotely` /
	 * `deletedRemotely`.
	 */
	private _onDidChangeSessions(e: ISessionsChangeEvent): void {
		for (const session of e.removed) {
			if (!this._lifecycleTracker.isTracked(session.sessionId)) {
				continue;
			}
			disposableTimeout(() => {
				this._fireSessionSummary(session, 'deletedRemotely');
			}, 100, this._store);
		}
		for (const session of e.changed) {
			if (!this._lifecycleTracker.isTracked(session.sessionId)) {
				continue;
			}
			if (session.isArchived.get()) {
				disposableTimeout(() => {
					this._fireSessionSummary(session, 'archivedRemotely');
				}, 100, this._store);
			} else {
				this._lifecycleTracker.updateSessionState(session);
			}
		}
	}

	/**
	 * Schedules a one-time reconciliation of tracked entries for `provider`.
	 * Reconciliation runs as soon as the provider reports at least one live
	 * session (its "loaded" signal). If the provider already has sessions at
	 * registration time, this runs synchronously; otherwise we wait on
	 * `onDidChangeSessions` and dispose the listener after the first run.
	 */
	private _trackProviderForReconciliation(provider: ISessionsProvider): void {
		if (this._tryReconcileProvider(provider)) {
			return;
		}
		this._providerReconcileListeners.set(provider.id, provider.onDidChangeSessions(() => {
			if (this._tryReconcileProvider(provider)) {
				this._providerReconcileListeners.deleteAndDispose(provider.id);
			}
		}));
	}

	/**
	 * Reconciles tracked entries for `provider` against its current sessions.
	 * For each tracked entry: finalizes as `deletedRemotely` when missing, or
	 * `archivedRemotely` when present and archived. Returns `true` once the
	 * provider has reported at least one session (so the caller can stop
	 * listening).
	 */
	private _tryReconcileProvider(provider: ISessionsProvider): boolean {
		const sessions = provider.getSessions();
		if (sessions.length === 0) {
			return false;
		}
		const trackedForProvider = this._lifecycleTracker.getTrackedEntries().filter(e => e.providerId === provider.id);
		if (trackedForProvider.length === 0) {
			return true;
		}
		// Attribute buffered typing before any tracking entry goes away.
		this._typedCharactersTracker.flush();
		const liveById = new Map<string, ISession>();
		for (const session of sessions) {
			liveById.set(session.sessionId, session);
		}
		for (const { sessionId } of trackedForProvider) {
			const live = liveById.get(sessionId);
			if (!live) {
				const summary = this._lifecycleTracker.finalize(sessionId, 'deletedRemotely');
				if (summary) {
					this._logSessionSummary(summary);
				}
			} else if (live.isArchived.get()) {
				this._fireSessionSummary(live, 'archivedRemotely');
			}
		}
		return true;
	}

	private _fireSessionSummary(session: ISession, reason: SessionDoneReason): void {
		// Attribute buffered typing before the tracking entry goes away.
		this._typedCharactersTracker.flush();
		const summary = this._lifecycleTracker.finalize(session.sessionId, reason, session);
		if (summary) {
			this._logSessionSummary(summary);
		}
	}

	private _logSessionSummary(summary: ISessionLifecycleSummary): void {
		this._telemetryService.publicLog2<SessionSummaryEvent, SessionSummaryClassification>('agents/sessionSummary', {
			...summary,
			// eslint-disable-next-line local/code-no-telemetry-common-property -- Copilot SKU is not a renderer common property.
			copilotSku: getSessionsTelemetryCopilotSku(this._chatEntitlementService),
		});
	}

	// -- manually typed characters ---------------------------------------------

	/**
	 * Attributes a reported batch to the session each entry was typed into and
	 * returns the entries that could not be attributed yet.
	 *
	 * An absent workspace does not mean the file is unrelated: session
	 * workspaces hydrate asynchronously, so those entries are handed back to be
	 * retried rather than dropped. A quick chat is workspace-less by product
	 * intent, so its typing is discarded instead of retried.
	 */
	private _recordTypedCharacters(entries: readonly ITypedCharactersEntry[]): readonly ITypedCharactersEntry[] {
		const deferred: ITypedCharactersEntry[] = [];
		for (const entry of entries) {
			const { session, resource, characters } = entry;
			const folders = session.workspace.get()?.folders;
			if (!folders?.length) {
				if (!session.isQuickChat?.get()) {
					deferred.push(entry);
				}
				continue;
			}
			// The working directory — not the folder root — is what isolates a
			// session: for a worktree session the root is the shared repository
			// checkout, which the session itself never edits.
			if (folders.some(folder => this._uriIdentityService.extUri.isEqualOrParent(resource, folder.workingDirectory))) {
				this._lifecycleTracker.addTypedCharacters(session.sessionId, resource, characters);
			}
		}
		return deferred;
	}

	private _getSessionActionPayload(session: ISession): Promise<SessionActionEvent> {
		const workspace = session.workspace.get();
		const sessionFields = this._getSessionFields(session);
		const changesFields = this._getSessionChangesFields(session);
		return this._getWorkspaceFileCount(workspace).then(workspaceFileCount => ({
			...sessionFields,
			...this._getWorkspaceFields(workspace, workspaceFileCount),
			...changesFields,
		}));
	}

	private _getChangesActionPayload(session: ISession, scope: ChangesScope): Promise<ChangesActionEvent> {
		const workspace = session.workspace.get();
		// The repositories the provider reports (each folder's own and those in its subfolders), else the folders that are one
		const repositoryCount = workspace?.repositories?.length ?? workspace?.folders.filter(folder => folder.gitRepository && folder.gitRepository.isRepository?.get() !== false).length ?? 0;
		return this._getSessionActionPayload(session).then(payload => ({ ...payload, repositoryCount, scope }));
	}

	// -- field-group getters (reusable by other telemetry events) --------------

	private _getSessionFields(session: ISession): SessionFields {
		return {
			copilotSku: getSessionsTelemetryCopilotSku(this._chatEntitlementService),
			agentSessionId: hashSessionIdForTelemetry(session.sessionId),
			providerId: getSessionsTelemetryProviderId(session.providerId),
			providerType: getAgentHostSessionTypeForTelemetry(session.sessionType),
			chatCount: session.chats.get().length,
			isExternal: session.isExternal?.get() ?? false,
		};
	}

	private _getSessionChangesFields(session: ISession): ChangesFields {
		const summary = session.changesSummary?.get();
		if (summary) {
			return {
				sessionFilesChanged: summary.files,
				sessionLinesAdded: summary.additions,
				sessionLinesDeleted: summary.deletions,
			};
		}
		// Fall back to computing from the per-change list when the provider
		// does not report an aggregated summary.
		let sessionFilesChanged = 0;
		let sessionLinesAdded = 0;
		let sessionLinesDeleted = 0;
		for (const change of session.mainChat.get().changes.get()) {
			sessionFilesChanged++;
			sessionLinesAdded += change.insertions;
			sessionLinesDeleted += change.deletions;
		}
		return { sessionFilesChanged, sessionLinesAdded, sessionLinesDeleted };
	}

	private _getChatFields(chat: IChat): ChatFields {
		return {
			chatModeKind: chat.mode.get()?.kind ?? '',
		};
	}

	private _getWorkspaceFields(workspace: ISessionWorkspace | undefined, workspaceFileCount: number, isolationKind?: SessionIsolationKind): WorkspaceFields {
		isolationKind ??= workspace?.folders.some(folder => folder.gitRepository?.workTreeUri !== undefined) ? 'worktree' : 'folder';
		if (!workspace) {
			return {
				isolationKind,
				workspaceHash: '',
				hasGitRepository: false,
				isVirtualWorkspace: false,
				workspaceFileCount,
			};
		}
		return {
			isolationKind,
			workspaceHash: hash(workspace.uri.toString()).toString(16),
			hasGitRepository: workspace.folders.some(folder => folder.gitRepository !== undefined),
			isVirtualWorkspace: workspace.uri.scheme !== Schemas.file,
			workspaceFileCount,
		};
	}

	private _getWorkspaceTopologyFields(workspace: ISessionWorkspace | undefined): WorkspaceTopologyFields {
		const folders = workspace?.folders ?? [];
		const gitFolderCount = folders.filter(folder => folder.gitRepository !== undefined).length;
		const { isMultiRoot, folderCount, nonGitFolderCount } = classifySessionWorkspaceTopology(folders.length, gitFolderCount);
		return { isMultiRoot, folderCount, gitFolderCount, nonGitFolderCount, workspaceKind: getSessionWorkspaceKind(workspace) };
	}

	private _getWorkspaceFileCount(workspace: ISessionWorkspace | undefined): Promise<number> {
		// The count is only reported through usage telemetry, so don't scan
		// the workspace when the event would not be sent anyway.
		if (!workspace || workspace.folders.length === 0 || this._telemetryService.telemetryLevel < TelemetryLevel.USAGE) {
			return Promise.resolve(-1);
		}
		// Folders can change while the workspace URI stays the same, so key by what is scanned.
		const extUri = this._uriIdentityService.extUri;
		const workspaceKey = [workspace.uri, ...workspace.folders.map(folder => folder.root)].map(uri => extUri.getComparisonKey(uri)).join('\n');
		let count = this._workspaceFileCounts.get(workspaceKey);
		if (!count) {
			count = this._computeWorkspaceFileCount(workspace).catch(() => -1);
			this._workspaceFileCounts.set(workspaceKey, count);
		}
		return count;
	}

	private async _computeWorkspaceFileCount(workspace: ISessionWorkspace): Promise<number> {
		const excludePattern = getExcludes(this._configurationService.getValue<ISearchConfiguration>({ resource: workspace.uri }));
		let count = 0;
		// Search providers apply `maxResults` per scheme or per folder, so scan
		// one folder at a time with the remaining budget to bound the total.
		for (const folder of workspace.folders) {
			const maxResults = MAX_WORKSPACE_FILE_COUNT - count;
			const result = await this._searchService.fileSearch({
				folderQueries: [{ folder: folder.root, disregardIgnoreFiles: false }],
				type: QueryType.File,
				filePattern: '',
				excludePattern,
				maxResults,
			});
			count += Math.min(result.results.length, maxResults);
			if (count >= MAX_WORKSPACE_FILE_COUNT) {
				break;
			}
		}
		return count;
	}

	private _getRequestFields(options: ISendRequestOptions): RequestFields {
		const attachments = options.attachedContext ?? [];
		return {
			queryLength: options.query?.length ?? 0,
			totalAttachementCount: attachments.length,
			fileAttachmentCount: attachments.filter(isChatRequestFileEntry).length,
			imageAttachmentCount: attachments.filter(isImageVariableEntry).length,
			attachmentKinds: JSON.stringify(countAttachmentsByKind(attachments)),
		};
	}

	private _getAllSessionsFields(anchorSession: ISession, allSessions: readonly ISession[]): AllSessionsFields {
		const anchorWorkspaceUri = anchorSession.workspace.get()?.uri;
		const isSameWorkspace = (other: ISession): boolean => {
			if (!anchorWorkspaceUri) {
				return false;
			}
			const otherWorkspaceUri = other.workspace.get()?.uri;
			return otherWorkspaceUri !== undefined && this._uriIdentityService.extUri.isEqual(anchorWorkspaceUri, otherWorkspaceUri);
		};

		const inCurrentWorkspaceFolderOnly: ISession[] = [];
		const inCurrentWorkspace: ISession[] = [];
		const inAll: ISession[] = [];

		for (const session of allSessions) {
			// The anchor session is the subject of the event, so counting it
			// would inflate every bucket by one for the very session being
			// reported on. Compare by id because providers hand out a fresh
			// session object on update.
			if (session.sessionId === anchorSession.sessionId) {
				continue;
			}
			if (session.isArchived.get()) {
				continue;
			}
			inAll.push(session);
			if (isSameWorkspace(session)) {
				inCurrentWorkspace.push(session);
				const hasWorktree = session.workspace.get()?.folders.some(folder => folder.gitRepository?.workTreeUri !== undefined) ?? false;
				if (!hasWorktree) {
					inCurrentWorkspaceFolderOnly.push(session);
				}
			}
		}

		const folderOnly = countByStatus(inCurrentWorkspaceFolderOnly);
		const currentWorkspace = countByStatus(inCurrentWorkspace);
		const all = countByStatus(inAll);
		return {
			currentWorkspaceFolderInProgress: folderOnly.inProgress,
			currentWorkspaceFolderUnread: folderOnly.unread,
			currentWorkspaceFolderWaitingForInput: folderOnly.waitingForInput,
			currentWorkspaceFolderNotDone: folderOnly.notDone,

			currentWorkspaceInProgress: currentWorkspace.inProgress,
			currentWorkspaceUnread: currentWorkspace.unread,
			currentWorkspaceWaitingForInput: currentWorkspace.waitingForInput,
			currentWorkspaceNotDone: currentWorkspace.notDone,

			allWorkspacesInProgress: all.inProgress,
			allWorkspacesUnread: all.unread,
			allWorkspacesWaitingForInput: all.waitingForInput,
			allWorkspacesNotDone: all.notDone,
		};
	}
}

interface ISessionStatusCounts {
	readonly inProgress: number;
	readonly unread: number;
	readonly waitingForInput: number;
	readonly notDone: number;
}

function countByStatus(sessions: readonly ISession[]): ISessionStatusCounts {
	let inProgress = 0;
	let unread = 0;
	let waitingForInput = 0;
	for (const session of sessions) {
		const status = session.status.get();
		if (status === SessionStatus.InProgress) {
			inProgress++;
		}
		if (status === SessionStatus.NeedsInput) {
			waitingForInput++;
		}
		if (!session.isRead.get()) {
			unread++;
		}
	}
	// Archived sessions were filtered upstream, so every session here is "not done".
	return { inProgress, unread, waitingForInput, notDone: sessions.length };
}

function countAttachmentsByKind(attachments: readonly { readonly kind: string }[]): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const attachment of attachments) {
		counts[attachment.kind] = (counts[attachment.kind] ?? 0) + 1;
	}
	return counts;
}

type SessionIsolationKind = 'worktree' | 'folder';

// --- Internal field-group types used as return values for helper getters
// that build the payload for each event. These are NOT telemetry
// classifications; each event below declares its own flat classification so
// that the telemetry classification scanner can resolve every event from a
// single literal type. ---

type SessionFields = {
	copilotSku: string;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
};

type ChatFields = {
	chatModeKind: string;
};

type WorkspaceFields = {
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
};

type WorkspaceTopologyFields = {
	isMultiRoot: boolean;
	folderCount: number;
	gitFolderCount: number;
	nonGitFolderCount: number;
	workspaceKind: SessionWorkspaceKind;
};

type ChangesFields = {
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
};

type RequestFields = {
	queryLength: number;
	totalAttachementCount: number;
	fileAttachmentCount: number;
	imageAttachmentCount: number;
	attachmentKinds: string;
};

type AllSessionsFields = {
	currentWorkspaceFolderInProgress: number;
	currentWorkspaceFolderUnread: number;
	currentWorkspaceFolderWaitingForInput: number;
	currentWorkspaceFolderNotDone: number;

	currentWorkspaceInProgress: number;
	currentWorkspaceUnread: number;
	currentWorkspaceWaitingForInput: number;
	currentWorkspaceNotDone: number;

	allWorkspacesInProgress: number;
	allWorkspacesUnread: number;
	allWorkspacesWaitingForInput: number;
	allWorkspacesNotDone: number;
};

// --- Event: agents/requestSent ---

type SessionRequestSentEvent = {
	copilotSku: string;
	editorSessionsByProvider: string;
	editorMessages: number;
	editorMessagesWithOtherSessionInProgress: number;
	editorMessagesWithOtherSessionInProgressAcrossWindows: number;
	editorLastMessageSecondsAgo: number | undefined;
	isNewSession: boolean;
	isNewChat: boolean;
	visibleSessionsCount: number;
	nonArchivedSessionListCount: number;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
	chatModeKind: string;
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
	isMultiRoot: boolean;
	folderCount: number;
	gitFolderCount: number;
	nonGitFolderCount: number;
	workspaceKind: SessionWorkspaceKind;
	queryLength: number;
	totalAttachementCount: number;
	fileAttachmentCount: number;
	imageAttachmentCount: number;
	attachmentKinds: string;
	currentWorkspaceFolderInProgress: number;
	currentWorkspaceFolderUnread: number;
	currentWorkspaceFolderWaitingForInput: number;
	currentWorkspaceFolderNotDone: number;
	currentWorkspaceInProgress: number;
	currentWorkspaceUnread: number;
	currentWorkspaceWaitingForInput: number;
	currentWorkspaceNotDone: number;
	allWorkspacesInProgress: number;
	allWorkspacesUnread: number;
	allWorkspacesWaitingForInput: number;
	allWorkspacesNotDone: number;
	userSessionsTotal: number;
	userSessionsInWorkspace: number;
	userSessionsForProvider: number;
};

// --- Events: session-level lifecycle actions (archive / unarchive / delete /
// chat delete / chat rename). All five share the same flat payload shape; each
// has its own classification literal so the telemetry classification scanner
// can resolve every event individually. ---

type SessionActionEvent = {
	copilotSku: string;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
};

/**
 * Which changes a Changes action ran on: `allRepositories` for the session's or chat's own changeset, which spans every
 * repository that session or chat works in (a chat scoped to one folder then has just that folder's), `oneRepository`
 * for one repository's own (see `ISession.getRepositoryChangeset`), or `unknown` when the action does not say, as the
 * Create PR form sent to chat.
 */
type ChangesScope = 'allRepositories' | 'oneRepository' | 'unknown';

/** The payload of the Changes actions: commit, sync, merge, and create or merge a pull request. */
type ChangesActionEvent = SessionActionEvent & {
	repositoryCount: number;
	scope: ChangesScope;
};

// Classifications

type SessionRequestSentClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	editorSessionsByProvider: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'JSON map of cumulative editor chat starts by bounded provider category. No remote addresses or extension identifiers.' };
	editorMessages: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Cumulative user messages accepted in editor windows, including queued and steering submissions, excluding retries and Agents window messages.' };
	editorMessagesWithOtherSessionInProgress: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Editor submissions with a different session known to the submitting window in progress, counted once per message.' };
	editorMessagesWithOtherSessionInProgressAcrossWindows: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Editor submissions with a different session in progress in the submitting window or reported by another live editor window within a 200ms probe, counted once per message.' };
	editorLastMessageSecondsAgo: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Seconds since the last editor message at request submission; absent if no editor message has been recorded. Never an absolute timestamp.' };
	owner: 'benibenj';
	comment: 'Reports when the user sends a request from a session in the Agents window, including the user state at the time of send.';
	isNewSession: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'True when the request starts a brand-new session, false when it is a new or continued chat in an existing session.' };
	isNewChat: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'True when the request is the first message in a newly created chat, including the first chat in a new session; false for a follow-up message in an existing chat.' };
	visibleSessionsCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'How many sessions are currently visible in the sessions grid.' };
	nonArchivedSessionListCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of non-archived, non-automation sessions currently in the Sessions list.' };
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	chatModeKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Built-in chat mode kind (e.g., ask, agent, edit); empty when no mode is selected.' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode (worktree or folder), using the selected mode for new sessions when available and workspace state otherwise.' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	isMultiRoot: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session spans more than one workspace folder.' };
	folderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of workspace folders in the session (browser-projected metadata).' };
	gitFolderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of workspace folders backed by a git repository (browser-projected metadata).' };
	nonGitFolderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of workspace folders not backed by a git repository (browser-projected metadata).' };
	workspaceKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What the session works in: none (no folder, a quick chat), folder (one folder), folders (several folders without a workspace file), or workspaceFile (a .code-workspace file).' };
	queryLength: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of characters in the user query. Length only, no content.' };
	totalAttachementCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of attached context entries included with the request.' };
	fileAttachmentCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of file attachments included with the request.' };
	imageAttachmentCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of image attachments included with the request.' };
	attachmentKinds: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Stringified JSON object mapping each attachment kind (e.g. file, image, symbol) to its count for this request.' };
	currentWorkspaceFolderInProgress: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'In-progress sessions in the current workspace using folder isolation, excluding the session this request was sent to.' };
	currentWorkspaceFolderUnread: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Unread sessions in the current workspace using folder isolation, excluding the session this request was sent to.' };
	currentWorkspaceFolderWaitingForInput: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Sessions waiting for user input in the current workspace using folder isolation, excluding the session this request was sent to.' };
	currentWorkspaceFolderNotDone: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Sessions not marked as done in the current workspace using folder isolation, excluding the session this request was sent to.' };
	currentWorkspaceInProgress: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'In-progress sessions in the current workspace across all isolation modes, excluding the session this request was sent to.' };
	currentWorkspaceUnread: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Unread sessions in the current workspace across all isolation modes, excluding the session this request was sent to.' };
	currentWorkspaceWaitingForInput: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Sessions waiting for user input in the current workspace across all isolation modes, excluding the session this request was sent to.' };
	currentWorkspaceNotDone: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Sessions not marked as done in the current workspace across all isolation modes, excluding the session this request was sent to.' };
	allWorkspacesInProgress: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'In-progress sessions across all workspaces, excluding the session this request was sent to.' };
	allWorkspacesUnread: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Unread sessions across all workspaces, excluding the session this request was sent to.' };
	allWorkspacesWaitingForInput: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Sessions waiting for user input across all workspaces, excluding the session this request was sent to.' };
	allWorkspacesNotDone: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Sessions not marked as done across all workspaces, excluding the session this request was sent to.' };
	userSessionsTotal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Cumulative number of new sessions the user has started from the Agents window across all workspaces and providers. Incremented only when `isNewSession` is true.' };
	userSessionsInWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Cumulative number of new sessions the user has started in the current workspace. Incremented only when `isNewSession` is true.' };
	userSessionsForProvider: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Cumulative number of new sessions the user has started for this sessions provider across all workspaces. Incremented only when `isNewSession` is true.' };
};

type SessionArchivedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user archives a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type SessionUnarchivedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user unarchives a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type SessionDeletedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user deletes a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type ChatDeletedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user deletes a chat from a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type ChatRenamedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user renames a chat in a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type SessionRenamedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user renames a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type CreatePullRequestClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user starts creating a ready-for-review pull request for a session in the Agents window: submitting the Create PR form without Create as Draft (or sending it to chat as a Create PR message), the Create PR operation of hosts without the form, the auto-merge and Agent Merge Create PR variants of older hosts, or the Copilot CLI Create PR command. Counts the invocation, not whether a pull request was created.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	repositoryCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of Git repositories in the session\'s folders at the time of the action.' };
	scope: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which changes the action ran on: allRepositories (the session\'s or chat\'s own changeset, which spans every repository that session or chat works in; a chat scoped to one folder then has just that folder\'s), oneRepository (one repository\'s own, picked in the Changes view), or unknown (the Create PR form sent to chat).' };
};

type CreateDraftPullRequestClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user starts creating a draft pull request for a session in the Agents window: submitting the Create PR form with Create as Draft (or sending it to chat as a Create PR message), the Create Draft PR operations of older hosts, or the Copilot CLI Create Draft PR command. Counts the invocation, not whether a pull request was created.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	repositoryCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of Git repositories in the session\'s folders at the time of the action.' };
	scope: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which changes the action ran on: allRepositories (the session\'s or chat\'s own changeset, which spans every repository that session or chat works in; a chat scoped to one folder then has just that folder\'s), oneRepository (one repository\'s own, picked in the Changes view), or unknown (the Create PR form sent to chat).' };
};

type MergePullRequestClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user invokes Merge on the GitHub pull request of a session in the Agents window. Counts the invocation, not whether the pull request merged. Merging the session branch locally is reported as agents/mergeChanges.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	repositoryCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of Git repositories in the session\'s folders at the time of the action.' };
	scope: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which changes the action ran on: allRepositories (the session\'s or chat\'s own changeset, which spans every repository that session or chat works in; a chat scoped to one folder then has just that folder\'s), oneRepository (one repository\'s own, picked in the Changes view), or unknown (the Create PR form sent to chat).' };
};

type MergeChangesClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user invokes Merge Changes for a session in the Agents window, merging its worktree branch into the base branch locally: the agent host Merge Changes operation or the Copilot CLI Merge Changes and Merge Changes & Sync commands. Counts the invocation, not whether the merge succeeded.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	repositoryCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of Git repositories in the session\'s folders at the time of the action.' };
	scope: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which changes the action ran on: allRepositories (the session\'s or chat\'s own changeset, which spans every repository that session or chat works in; a chat scoped to one folder then has just that folder\'s), oneRepository (one repository\'s own, picked in the Changes view), or unknown (the Create PR form sent to chat).' };
};

type CheckoutPullRequestClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user runs the Checkout Pull Request command for a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type InitializeRepositoryClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user runs the Initialize Repository command for a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type CommitClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user invokes Commit for a session in the Agents window: the agent host Commit operation or the Copilot CLI Commit Changes command. Counts the invocation, not whether a commit was created.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	repositoryCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of Git repositories in the session\'s folders at the time of the action.' };
	scope: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which changes the action ran on: allRepositories (the session\'s or chat\'s own changeset, which spans every repository that session or chat works in; a chat scoped to one folder then has just that folder\'s), oneRepository (one repository\'s own, picked in the Changes view), or unknown (the Create PR form sent to chat).' };
};

type CommitAndSyncClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user runs the Copilot CLI Commit and Sync Changes command for a session in the Agents window. Agent host sessions commit and sync separately, which is reported as agents/commit and agents/syncChanges.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	repositoryCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of Git repositories in the session\'s folders at the time of the action.' };
	scope: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which changes the action ran on: allRepositories (the session\'s or chat\'s own changeset, which spans every repository that session or chat works in; a chat scoped to one folder then has just that folder\'s), oneRepository (one repository\'s own, picked in the Changes view), or unknown (the Create PR form sent to chat).' };
};

type SyncChangesClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user invokes Sync Changes for a session in the Agents window, pulling and pushing the session branch: the agent host Sync Changes operation or the Copilot CLI Sync Changes command. Counts the invocation, not whether the sync succeeded.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	repositoryCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of Git repositories in the session\'s folders at the time of the action.' };
	scope: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Which changes the action ran on: allRepositories (the session\'s or chat\'s own changeset, which spans every repository that session or chat works in; a chat scoped to one folder then has just that folder\'s), oneRepository (one repository\'s own, picked in the Changes view), or unknown (the Create PR form sent to chat).' };
};

type SessionRestoredClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user restores a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

type FixCIChecksClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user runs the Fix CI Checks command for a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
};

// --- Events: agent feedback ---

type FeedbackAddedEvent = {
	copilotSku: string;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
	hasSuggestion: boolean;
	hasExistingFeedbackForFile: boolean;
};

type FeedbackAddedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user adds a new agent feedback comment to a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	hasSuggestion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the feedback comment includes a suggested code edit.' };
	hasExistingFeedbackForFile: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session already had at least one feedback comment for the same file before this one was added.' };
};

type FeedbackConvertedEvent = {
	copilotSku: string;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
	feedbackKind: AgentFeedbackKind.AgentReview | AgentFeedbackKind.PRReview;
	hasSuggestion: boolean;
	hasExistingFeedbackForFile: boolean;
};

type FeedbackConvertedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when an external review comment (code review or PR review) is converted into agent feedback for a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	feedbackKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Origin of the converted comment: codeReview (in-product code review) or prReview (pull request review).' };
	hasSuggestion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the converted comment includes a suggested code edit.' };
	hasExistingFeedbackForFile: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session already had at least one feedback comment for the same file before the conversion.' };
};

type FeedbackReplyAddedEvent = {
	copilotSku: string;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
	feedbackKind: AgentFeedbackKind;
	replyCount: number;
};

type FeedbackReplyAddedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user adds a reply to an existing agent feedback thread in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	feedbackKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Origin of the feedback thread that received the reply (user, codeReview, prReview).' };
	replyCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of replies on the feedback thread after the new reply was appended.' };
};

type FeedbackSubmittedEvent = {
	copilotSku: string;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
	totalCount: number;
	userCount: number;
	codeReviewCount: number;
	prReviewCount: number;
	replyCount: number;
};

type FeedbackSubmittedClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user submits the accumulated agent feedback for a session in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	totalCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of feedback items being submitted.' };
	userCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of user-authored feedback items being submitted.' };
	codeReviewCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of feedback items being submitted that originated as code review comments.' };
	prReviewCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of feedback items being submitted that originated as PR review comments.' };
	replyCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of replies across all feedback items being submitted.' };
};

// --- Events: sticky toggle / maximize toggle ---

type SessionStickinessToggledEvent = {
	copilotSku: string;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
	sticky: boolean;
};

type SessionStickinessToggledClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user toggles a session\'s stickiness in the sessions grid in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	sticky: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session\'s stickiness state after the toggle: true when the session is now sticky, false when it was unstuck.' };
};

type SessionMaximizeToggledEvent = {
	copilotSku: string;
	agentSessionId: string;
	providerId: string;
	providerType: string;
	chatCount: number;
	isExternal: boolean;
	isolationKind: SessionIsolationKind;
	workspaceHash: string;
	hasGitRepository: boolean;
	isVirtualWorkspace: boolean;
	workspaceFileCount: number;
	sessionFilesChanged: number;
	sessionLinesAdded: number;
	sessionLinesDeleted: number;
	maximized: boolean;
};

type SessionMaximizeToggledClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the action occurred, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Reports when the user toggles the maximized state of a session view in the sessions grid in the Agents window.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of chats currently in the session.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder).' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether any of the workspace folders has a git repository.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote).' };
	workspaceFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files in the workspace (honoring user excludes), capped at 20000; -1 if the workspace could not be scanned.' };
	sessionFilesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of files changed in the session at the time of the action.' };
	sessionLinesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines added across all changed files in the session at the time of the action.' };
	sessionLinesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of lines deleted across all changed files in the session at the time of the action.' };
	maximized: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session view\'s maximized state after the toggle: true when the view is now maximized, false when it was restored.' };
};

// --- Event: session summary (emitted once when a session reaches a terminal state) ---

type SessionSummaryEvent = ISessionLifecycleSummary & {
	copilotSku: string;
};

type SessionSummaryClassification = {
	copilotSku: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Copilot entitlement SKU when the summary was emitted, or signedOut or unknown when no SKU is available.' };
	owner: 'benibenj';
	comment: 'Single per-session summary emitted when a tracked session is finished (archived, deleted, or observed as archived/deleted in another client). Aggregates everything that happened during the session\'s lifetime.';
	agentSessionId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'SHA-1 hash of the globally unique session identifier, used to correlate events for the same session without exposing provider or resource details.' };
	providerId: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Bounded sessions provider category: default-copilot, local-agent-host, remote-agent-host, or other.' };
	providerType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The session type identifier provided by the sessions provider.' };
	isolationKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Isolation mode used by the session (worktree or folder), captured the first time the session was observed in this client.' };
	workspaceHash: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Non-reversible hash of the workspace URI the session is tied to, used to correlate events across the same workspace without disclosing the path.' };
	hasGitRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether any of the workspace folders has a git repository, captured the first time the session was observed in this client.' };
	isVirtualWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the workspace URI uses a non-file scheme (virtual/remote), captured the first time the session was observed in this client.' };
	isExternal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session was discovered in an application other than the current host (an external session).' };
	isMultiRoot: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the session spans more than one workspace folder, as last observed in this client.' };
	folderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of workspace folders the session had, as last observed in this client (browser-projected metadata).' };
	gitFolderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of workspace folders backed by a git repository, as last observed in this client.' };
	nonGitFolderCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of workspace folders not backed by a git repository, as last observed in this client.' };
	workspaceKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'What the session worked in, as last observed in this client: none (no folder, a quick chat), folder (one folder), folders (several folders without a workspace file), workspaceFile (a .code-workspace file), or unknown for a session tracked before this field existed.' };
	doneReason: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Why the session is considered done: archived/deleted locally in this client, or archivedRemotely/deletedRemotely meaning the user finished the session in another client.' };
	firstRequestSentInThisClient: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the very first user request the tracker observed for this session was sent from this client.' };
	hasWorktreeCreatedTask: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether at least one task with runOptions.runOn = "worktreeCreated" was declared for the session at the time the first user request was sent from this client.' };
	configuredTasksCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of tasks declared for the session at the time the first user request was sent from this client.' };
	timeSinceFirstObservedMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Wall-clock milliseconds between the first time this client observed the session and the moment the summary was emitted.' };
	timeSinceFirstRequestMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Wall-clock milliseconds between the first user request this client sent for the session and the moment the summary was emitted; -1 if no request was ever sent from this client.' };
	appLaunchesSinceFirstObserved: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'How many additional times this client was launched between the first time the session was observed here and the moment the summary was emitted.' };
	requestsSent: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of user requests sent for this session from this client during its lifetime.' };
	chatCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of new chats started within the session from this client during its lifetime.' };
	feedbackAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user added a new feedback item to the session in this client.' };
	feedbackConverted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user converted feedback (e.g., from code review/PR review into a tracked item) in this client.' };
	feedbackReplyAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user added a reply to an existing feedback thread in this client.' };
	feedbackSubmitted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user submitted feedback for this session in this client.' };
	createPullRequest: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user started creating a ready-for-review pull request for this session in this client (see agents/createPullRequest); counts invocations, not created pull requests.' };
	createDraftPullRequest: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user started creating a draft pull request for this session in this client (see agents/createDraftPullRequest); counts invocations, not created pull requests.' };
	mergePullRequest: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user invoked Merge on the session\'s GitHub pull request in this client; local Merge Changes is counted in mergeChanges.' };
	checkoutPullRequest: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user ran the Checkout Pull Request action for this session in this client.' };
	initializeRepository: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user ran the Initialize Repository action for this session in this client.' };
	commit: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user invoked Commit for this session in this client (agent host Commit operation or Copilot CLI Commit Changes command).' };
	commitAndSync: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user ran the Copilot CLI Commit and Sync Changes command for this session in this client; agent host sessions count commit and syncChanges separately.' };
	syncChanges: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user invoked Sync Changes (pull and push the session branch) for this session in this client.' };
	mergeChanges: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user invoked Merge Changes for this session in this client, merging its worktree branch into the base branch locally.' };
	sessionRestored: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user ran the Restore Session action for this session in this client.' };
	stickinessToggled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user toggled the session\'s stickiness in this client.' };
	maximizeToggled: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user toggled the session view\'s maximized state in this client.' };
	chatDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user deleted a chat from the session in this client.' };
	chatRenamed: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user renamed a chat in the session in this client.' };
	sessionRenamed: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user renamed the session in this client.' };
	fixCIChecks: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user ran the Fix CI Checks action for this session in this client.' };
	taskRun: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of times the user ran a task from the session toolbar for this session in this client.' };
	typedCharacters: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of characters the user manually typed into files inside the session\'s workspace folders from the Agents window during the session\'s lifetime. Excludes agent edits, accepted suggestions, pasted text, and typing done for the same folder in a regular window.' };
	typedFileCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of distinct files inside the session\'s workspace folders that the user manually typed into from the Agents window during the session\'s lifetime. Saturates at 250.' };
	filesChanged: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of changed files in the session at the moment the summary was emitted.' };
	linesAdded: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total lines added across all changed files in the session at the moment the summary was emitted.' };
	linesDeleted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total lines deleted across all changed files in the session at the moment the summary was emitted.' };
	pullRequestCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of pull requests associated with the session as last observed in this client; 0 when the session never had one.' };
	pullRequestStatus: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'State of the session\'s most recent pull request as last observed in this client (open, closed, merged or draft); undefined when the session has no pull request or its state was never resolved.' };
	pullRequestArtifactMergedCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of recorded pull request artifacts whose latest known state was merged when the summary was emitted; excludes references and artifacts with unresolved state.' };
	pullRequestArtifactOpenCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of recorded pull request artifacts whose latest known state was open when the summary was emitted; excludes references and artifacts with unresolved state.' };
	pullRequestArtifactDraftCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of recorded pull request artifacts whose latest known state was draft when the summary was emitted; excludes references and artifacts with unresolved state.' };
	pullRequestArtifactClosedCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of recorded pull request artifacts whose latest known state was closed when the summary was emitted; excludes references and artifacts with unresolved state.' };
	issueArtifactCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of recorded issue artifacts when the summary was emitted; excludes issue references.' };
	otherArtifactCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of recorded artifacts other than pull requests and issues when the summary was emitted.' };
	artifactCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of recorded artifacts of all kinds, including pull requests and issues, when the summary was emitted.' };
	referenceCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Total number of recorded references of all kinds when the summary was emitted.' };
	userSessionsTotal: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Cumulative number of new sessions the user has started from the Agents window across all workspaces and providers at the moment the summary was emitted.' };
	userSessionsInWorkspace: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Cumulative number of new sessions the user has started in the current workspace at the moment the summary was emitted.' };
	userSessionsForProvider: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Cumulative number of new sessions the user has started for this sessions provider across all workspaces at the moment the summary was emitted.' };
};
