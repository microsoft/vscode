/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * LM editing map for untitled agent-host chat sessions.
 *
 * This service exists so session-config chip choices made before first Send
 * reach the backend `SessionState.config.values`. Do not simplify this into a
 * direct picker-only cache: the agent reads config through the backend state
 * when a provisional session materializes.
 *
 * Resource identities:
 * - chat UI resource: `agent-host-PROVIDER:/untitled-<uuid>` before first Send.
 * - backend resource: the negotiated host resource for provisional state.
 * - real chat resource: `agent-host-PROVIDER:/<uuid>` after
 *   `chatServiceImpl.acceptInput` calls `createNewChatSessionItem`.
 * - real backend resource: the retained provisional resource unless immutable inputs changed.
 *
 * Required flow:
 * 1. `AgentHostChatInputPicker` calls `getOrCreate(untitled, provider, cwd)`.
 *    This creates a backend provisional session so `SessionConfigChanged`
 *    actions have a reducer-owned `SessionState` to update.
 * 2. On first Send, `AgentHostSessionListController.newChatSessionItem`
 *    receives both `request.untitledResource` and the newly generated real
 *    resource. It must call `tryRebind` before the handler invokes the agent.
 * 3. `tryRebind` retains a matching backend after confirming its config action,
 *    then moves its mapping to the real UI resource. Changed immutable
 *    inputs or an imported conversation require a replacement backend.
 * 4. `AgentHostSessionHandler._invokeAgent` calls `get(realResource)`. When a
 *    rebound provisional exists, it takes a refcounted subscription on that
 *    backend state up front so the rest of the handler observes the preserved
 *    `state.config.values` instead of a freshly created empty session. The
 *    eager-state branch then skips `_createAndSubscribe`; the agent
 *    materializes the provisional and reads the preserved config values.
 *
 * Invariants to preserve:
 * - `_entries` is keyed by chat UI resources and stores backend resources.
 * - Rebound entries are non-owning references; only owned drafts may replace or delete their backends.
 * - `getOrCreate` is serialized per chat UI resource; chip instances may race.
 * - Rejected config or a missing backend can use the normal create path.
 *   Unconfirmed actions propagate failures instead of dropping cached config.
 * - Abandoned untitled chats must dispose their backend provisional state when
 *   `IChatService.onDidDisposeSession` reports the chat UI resource.
 * - Callers own provider and working-directory consistency. Derive them from
 *   the chat resource/session type and active workspace in the same way on
 *   create and rebind.
 */

import { Delayer, raceCancellation, raceTimeout, SequencerByKey } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../../../base/common/map.js';
import { equals } from '../../../../../../base/common/objects.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { newAgentHostSessionUri } from '../../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { AgentHostPrewarmSessionsSettingId, IAgentHostService, isLocalAgentHostProviderDisabledByPolicy } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService, IAgentHostSessionResolution } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { KNOWN_MODE_VALUES, SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { migrateLegacyAutopilotConfig } from '../../../../../../platform/agentHost/common/agentHostSchema.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import type { ResolveSessionConfigResult } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { AhpErrorCodes } from '../../../../../../platform/agentHost/common/state/protocol/errors.js';
import { ProtocolError } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { areSessionWorkingDirectoriesEqual } from '../../../../../../platform/agentHost/common/state/sessionWorkingDirectories.js';
import { MessageKind, StateComponents, withSessionMultiRootMetadata, type Message, type ModelSelection } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { localize } from '../../../../../../nls.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { ILifecycleService, WillShutdownJoinerOrder } from '../../../../../services/lifecycle/common/lifecycle.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../../../platform/agentHost/common/agent.js';
import { AgentHostSandboxConfigKey } from '../../../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { getAgentHostApprovalDefault, getChatDefaultConfiguration, resolveInitialAgentHostApprovalConfig } from '../../../common/agentHostConfigPolicy.js';
import { AgentHostSandboxSource } from '../../../../../services/agentHost/common/agentHostSandboxSource.js';
import { isUntitledChatSession } from '../../../common/model/chatUri.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { ChatMode } from '../../../common/chatModes.js';
import { ChatModeKind } from '../../../common/constants.js';
import type { IChatModel, IChatModelInputState, IInputModel } from '../../../common/model/chatModel.js';
import { IAgentHostNewSessionFolderService, computeDesiredWorkingDirectories, computeWorkingDirectories, filterHostAddressableWorkingDirectories, hasImmutablePrimaryWorkingDirectory, supportsMultipleWorkingDirectories } from './agentHostNewSessionFolderService.js';
import { IAgentCustomizationScope, IAgentHostActiveClientService } from './agentHostActiveClientService.js';
import { type IAgentHostImportConversation, IAgentHostImportConversationStore } from './agentHostImportConversationStore.js';
import { getLocalAgentHostSessionProvider } from './agentHostSessionUri.js';
import { isAgentHostTargetFolderTrusted } from './agentHostSessionConfigSubscription.js';

export const IAgentHostUntitledProvisionalSessionService =
	createDecorator<IAgentHostUntitledProvisionalSessionService>('agentHostUntitledProvisionalSessionService');

/**
 * LM contract: maintain one backend provisional session per untitled chat UI
 * resource, and bridge it to the real chat UI resource before the first agent
 * invocation. The contract is about backend `SessionState.config.values`, not
 * UI rendering state.
 */
export interface IAgentHostUntitledProvisionalSessionService {
	readonly _serviceBrand: undefined;

	/**
	 * Fires for the chat UI resource whose backend provisional mapping changed.
	 * Picker listeners must re-read {@link get} and attach to the returned
	 * backend URI, if any.
	 */
	readonly onDidChange: Event<URI>;

	/**
	 * Read the backend provisional URI currently mapped from `sessionResource`.
	 * Returns `undefined` for resources that have not been provisioned or were
	 * already disposed/rebound away.
	 */
	get(sessionResource: URI): URI | undefined;

	/** Working directories used to create the current provisional generation. */
	getProvisionalWorkingDirectories(sessionResource: URI): readonly URI[] | undefined;

	/**
	 * Initial config the editor window applies to every new Agent Host session.
	 * Returns `undefined` in the Agents window, where the sessions provider owns
	 * the initial config supplied on the request.
	 */
	getInitialSessionConfig(): Record<string, unknown> | undefined;

	/** Resolves a trusted new editor chat's initial picker configuration before its widget is shown. */
	prepareSessionConfig(sessionResource: URI, token?: CancellationToken): Promise<void>;

	/** Initial presentation only; hydrated host state and explicit draft edits take precedence. */
	getPreparedSessionConfig(sessionResource: URI): ResolveSessionConfigResult | undefined;

	/** Initial session metadata, including any metadata registered for the resource. */
	getInitialSessionMetadata(sessionResource?: URI): Record<string, unknown> | undefined;

	/** Associates creation metadata with a real chat resource until the backend session is created. */
	setSessionCreationMetadata(sessionResource: URI, metadata: Record<string, unknown>): void;

	/** Drops creation metadata after the backend session has been created or abandoned. */
	clearSessionCreationMetadata(sessionResource: URI): void;

	/**
	 * Ensure a backend provisional exists for an untitled chat UI resource.
	 * Multiple picker chips may call this concurrently; implementation must keep
	 * one create in flight per resource and return the same backend URI.
	 */
	getOrCreate(
		sessionResource: URI,
		provider: string,
		workingDirectory: URI | undefined,
	): Promise<URI | undefined>;

	/**
	 * Wait for a pending {@link getOrCreate} for `sessionResource`, then return
	 * the current mapping. Use this before reading/discarding a resource that may
	 * still be racing with picker-triggered provisional creation.
	 */
	waitForPending(sessionResource: URI): Promise<URI | undefined>;

	/**
	 * Apply a partial config change to the backend provisional for an untitled
	 * chat UI resource. Updates the workbench-owned config cache synchronously
	 * (so a subsequent {@link tryRebind} sees the latest values without a
	 * server roundtrip), creates the provisional if needed, then dispatches
	 * `SessionConfigChanged` on the backend so the agent and other clients
	 * pick up the change. Returns the backend URI on success.
	 */
	applyConfigChange(
		sessionResource: URI,
		provider: string,
		workingDirectory: URI | undefined,
		partial: Record<string, unknown>,
	): Promise<URI | undefined>;

	/**
	 * Graduates a draft onto its real UI resource, retaining a backend with matching immutable inputs.
	 * Synchronizes the workbench-owned config before invocation; no-ops without a draft or when already bound.
	 */
	tryRebind(
		oldSessionResource: URI,
		newSessionResource: URI,
		provider: string,
		token?: CancellationToken,
	): Promise<URI | undefined>;

	/**
	 * Forgets the mapping, deleting its backend only while this service still owns the draft.
	 */
	disposeSession(sessionResource: URI): Promise<void>;

	/** Relinquishes provisional ownership of a materialized session without deleting its backend. */
	releaseSession(sessionResource: URI): void;

	/**
	 * Latest workbench-resolved config (schema + values) after explicit draft edits so dependent
	 * properties update without a schema-update channel.
	 *
	 * Both the schema and the values matter: `resolveSessionConfig` runs
	 * `validateOrDefault`, which can clamp now-invalid values or inject
	 * derived defaults the consumer should prefer over `state.config.values`.
	 */
	getResolvedConfig(sessionResource: URI): ResolveSessionConfigResult | undefined;

	/**
	 * Re-resolve config on a session's owning host and cache
	 * its schema/values overlay until the connection or session identity changes.
	 */
	refreshResolvedConfig(
		sessionResource: URI,
		provider: string,
		workingDirectory: URI | undefined,
		config: Record<string, unknown> | undefined,
	): Promise<void>;
}

interface IProvisionalGeneration {
	readonly backendSession: URI;
	readonly workingDirectory: URI | undefined;
	readonly workingDirectories: readonly URI[] | undefined;
	readonly metadata: Record<string, unknown> | undefined;
}

type ProvisionalOperationResult = URI | void;

class ActiveClientBinding extends Disposable {
	constructor(
		readonly roots: readonly URI[],
		readonly scope: IAgentCustomizationScope,
		connection: IAgentHostService,
		publish: () => void,
	) {
		super();
		this._register(scope);
		this._register(autorun(reader => {
			if (!scope.isResolved.read(reader)) {
				return;
			}
			scope.activeClient(connection.clientId, connection.resourceUris).read(reader);
			publish();
		}));
	}
}

/** A composer as a draft message; an empty one still states the selection a first send would carry. */
function toComposerDraft(text: string, model: ModelSelection | undefined, agentUri: string | undefined): Message {
	return {
		text,
		origin: { kind: MessageKind.User },
		...(model ? { model } : {}),
		...(agentUri ? { agent: { uri: agentUri } } : {}),
	};
}

/**
 * Syncs an untitled draft's composer, debounced, to its backend default chat
 * as `chat/draftChanged`. The host keeps the draft's pre-warmed runtime
 * matching the composer's model and agent, and alive while the user composes.
 * An agent the host selects for the draft is applied back to the composer.
 * The first send does not clear a draft, so {@link handOff} clears it before
 * the sent chat's own draft sync would restore the sent text.
 */
class ProvisionalDraftSync extends Disposable {

	private static readonly DebounceMs = 500;

	private readonly _delayer = this._register(new Delayer<void>(ProvisionalDraftSync.DebounceMs));
	private _defaultChat: string | undefined;
	private _latest: IChatModelInputState | undefined;
	private _inputModel: IInputModel | undefined;
	/** The default chat's latest draft, and the one last applied to the composer. */
	private _hostDraft: Message | undefined;
	private _reconciledDraft: Message | undefined;
	/** Starts as the draft's launch selection, so a composer nobody touched dispatches nothing. */
	private _published: Message;
	private _dispatched = false;

	constructor(
		backendSession: URI,
		sessionResource: URI,
		launched: Message,
		private readonly _toDraft: (state: IChatModelInputState | undefined) => Message | undefined,
		private readonly _agentHostService: IAgentHostService,
		chatService: IChatService,
		private readonly _publishes = true,
	) {
		super();
		this._published = launched;
		const session = this._register(_agentHostService.getSubscription(StateComponents.Session, backendSession, 'AgentHostUntitledProvisionalSessionService')).object;
		const readDefaultChat = () => {
			const value = session.value;
			const defaultChat = value && !(value instanceof Error) ? value.defaultChat?.toString() : undefined;
			if (defaultChat && !this._defaultChat) {
				this._defaultChat = defaultChat;
				this._followDraftAgent(defaultChat);
				this._publish();
			}
		};
		this._register(session.onDidChange(readDefaultChat));
		readDefaultChat();

		const attach = (model: IChatModel) => {
			const inputModel = model.inputModel;
			if (!inputModel) {
				return;
			}
			this._inputModel = inputModel;
			this._reconcileDraftAgent();
			this._register(autorun(reader => {
				this._latest = inputModel.state.read(reader);
				this._delayer.trigger(() => this._publish()).catch(() => { /* delayer disposed */ });
			}));
		};
		const existing = chatService.getSession(sessionResource);
		if (existing) {
			attach(existing);
		} else {
			const waiting = this._register(new MutableDisposable());
			waiting.value = chatService.onDidCreateModel(model => {
				if (isEqual(model.sessionResource, sessionResource)) {
					waiting.clear();
					attach(model);
				}
			});
		}
	}

	/** Stops syncing and clears the draft it synced; the first send carries its own selection. */
	handOff(): void {
		this._delayer.cancel();
		if (this._defaultChat && this._dispatched) {
			this._agentHostService.dispatch(this._defaultChat, { type: ActionType.ChatDraftChanged });
		}
		this._dispatched = false;
		this.dispose();
	}

	/**
	 * Applies an agent selected elsewhere, such as by the host, to the composer: the first send
	 * carries the composer's selection, not the draft's. When publishing, an agent changed in
	 * this composer but not published yet wins. A draft that is already there when following
	 * starts, or that arrives before the composer, is applied once the composer is attached.
	 */
	private _followDraftAgent(defaultChat: string): void {
		const chat = this._register(this._agentHostService.getSubscription(StateComponents.Chat, URI.parse(defaultChat), 'AgentHostUntitledProvisionalSessionService.draftAgent')).object;
		this._hostDraft = chat.value instanceof Error ? undefined : chat.value?.draft;
		this._register(chat.onDidChange(state => {
			this._hostDraft = state.draft;
			this._reconcileDraftAgent();
		}));
		this._reconcileDraftAgent();
	}

	private _reconcileDraftAgent(): void {
		const draft = this._hostDraft;
		const inputModel = this._inputModel;
		if (!draft || draft === this._reconciledDraft || !inputModel) {
			return;
		}
		this._reconciledDraft = draft;
		const agentUri = draft.agent?.uri;
		const localAgentUri = this._toDraft(inputModel.state.get())?.agent?.uri;
		const { agent: publishedAgent, ...published } = this._published;
		if (agentUri === localAgentUri || (this._publishes && localAgentUri !== publishedAgent?.uri)) {
			return;
		}
		if (this._publishes) {
			this._published = agentUri ? { ...published, agent: { uri: agentUri } } : published;
		}
		inputModel.setState({ mode: { id: agentUri ? this._agentHostService.resourceUris.fromAgentHost(URI.parse(agentUri)).toString() : ChatMode.Agent.id, kind: ChatModeKind.Agent } });
	}

	private _publish(): void {
		const draft = this._toDraft(this._latest);
		if (this._store.isDisposed || !this._publishes || !this._defaultChat || !draft || equals(draft, this._published)) {
			return;
		}
		this._published = draft;
		this._dispatched = true;
		this._agentHostService.dispatch(this._defaultChat, { type: ActionType.ChatDraftChanged, draft });
	}
}

interface IEntry {
	readonly provider: string;
	readonly lifetime: DisposableStore;
	readonly cancellationToken: CancellationToken;
	readonly activeClientBinding: MutableDisposable<ActiveClientBinding>;
	ownsBackend: boolean;
	generation: IProvisionalGeneration | undefined;
	/**
	 * Workbench-owned snapshot of session-config values for this provisional.
	 * Seeded from {@link _getInitialConfig} at create time and mutated
	 * synchronously by {@link applyConfigChange} so {@link tryRebind} can read
	 * the latest values without waiting for the agent to echo them back through
	 * `state.config.values`.
	 */
	config: Record<string, unknown>;
	/**
	 * Monotonic revision of {@link config}. Async generation creation snapshots
	 * this value, discarding and recreating its candidate after a newer edit.
	 */
	configVersion: number;
	/**
	 * Working directory the provisional backend session was created with. A
	 * created session's cwd is immutable, so when the user picks a different
	 * folder the entry is recreated; this lets a folder change no-op when the
	 * cwd is unchanged. The generation is also recreated when the secondary
	 * root set computed for this primary changes.
	 */
	workingDirectory: URI | undefined;
	/** Whether this draft was created against the complete folder set of a multi-root workspace. */
	usesWorkspaceRootSet: boolean;
	/**
	 * Latest re-resolved config (schema + values) for this provisional, set
	 * by {@link applyConfigChange} after each value change. Cleared when the
	 * entry is rebound or disposed.
	 */
	resolvedConfig?: ResolveSessionConfigResult;
	/** Syncs the composer to the published generation while drafts are pre-warmed; see {@link ProvisionalDraftSync}. */
	readonly draftSync: MutableDisposable<ProvisionalDraftSync>;
	disposed: boolean;
}

interface IPreparedSessionConfig {
	readonly resolution: IAgentHostSessionResolution;
	readonly workingDirectory: URI | undefined;
	readonly config: Record<string, unknown> | undefined;
	readonly result: ResolveSessionConfigResult;
}

const SessionConfigPreparationTimeout = 1000;

/** Bounds the retired-URI tombstones kept for abandoned drafts. */
const MaxRetiredSessions = 100;

export class AgentHostUntitledProvisionalSessionService extends Disposable implements IAgentHostUntitledProvisionalSessionService {
	declare readonly _serviceBrand: undefined;

	private readonly _entries = new ResourceMap<IEntry>();
	private readonly _pending = new ResourceMap<Promise<ProvisionalOperationResult>>();
	private readonly _preparedConfigs = new ResourceMap<IPreparedSessionConfig>();
	private _preparationGeneration = 0;
	private readonly _resolvedConfigs = new ResourceMap<ResolveSessionConfigResult>();
	private readonly _resolvedConfigRequestSeq = new ResourceMap<number>();
	private readonly _resolvedConfigConnections = new ResourceMap<IAgentHostSessionResolution>();
	private _resolvedConfigRequestSequence = 0;
	private readonly _sessionCreationMetadata = new ResourceMap<Record<string, unknown>>();
	private readonly _pendingBackendDisposals = new ResourceSet();
	// Untitled URIs that were the source of a successful `tryRebind` or whose
	// chat model was disposed. The chat widget briefly reattaches to such a URI
	// before its viewModel switches to the next one; without this tombstone the
	// picker would call `getOrCreate` again and spin up an orphan provisional
	// session on the agent. A tombstone lasts only for the retired model's
	// lifetime: a new chat model for the same URI (e.g. a chat editor reloading
	// it) lifts it, and the oldest tombstones are evicted beyond
	// `MaxRetiredSessions` since a stale widget soon shows its next chat.
	private readonly _retired = new ResourceSet();
	private readonly _sequencer = new SequencerByKey<string>();
	private readonly _onDidChange = this._register(new Emitter<URI>());
	private readonly _sandboxSource: AgentHostSandboxSource;
	readonly onDidChange = this._onDidChange.event;

	constructor(
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IAgentHostConnectionsService private readonly _agentHostConnectionsService: IAgentHostConnectionsService,
		@ILogService private readonly _logService: ILogService,
		@IChatService private readonly _chatService: IChatService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IAgentHostNewSessionFolderService private readonly _newSessionFolderService: IAgentHostNewSessionFolderService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IAgentHostImportConversationStore private readonly _importConversationStore: IAgentHostImportConversationStore,
		@IAgentHostActiveClientService private readonly _activeClientService: IAgentHostActiveClientService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._sandboxSource = instantiationService.createInstance(AgentHostSandboxSource);

		// Local host only: quitting waits for it, so start tearing down drafts early (not awaited) to overlap the rest of shutdown.
		if (!_environmentService.remoteAuthority) {
			this._register(lifecycleService.onWillShutdown(e => e.join(async () => this._disposeOwnedBackendsOnShutdown(), {
				id: 'join.agentHostProvisionalSessions',
				label: localize('join.agentHostProvisionalSessions', "Discarding unsent agent session drafts"),
				order: WillShutdownJoinerOrder.Last,
			})));
		}

		// Drop provisional sessions when the chat infra disposes their
		// chat-input session resource (e.g. the user closes the widget
		// without ever sending a message). Without this, untitled chats the
		// user opens and abandons leak in-memory state-manager entries on
		// the agent host.
		this._register(_chatService.onDidDisposeSession(e => {
			for (const sessionResource of e.sessionResources) {
				// Retire abandoned drafts before notifying chips so reattachment cannot recreate their backend.
				if (isUntitledChatSession(sessionResource)) {
					this._retire(sessionResource);
				}
				if (this._entries.has(sessionResource)) {
					void this.disposeSession(sessionResource);
				}
				this._preparedConfigs.delete(sessionResource);
				this._resolvedConfigs.delete(sessionResource);
				this._resolvedConfigRequestSeq.delete(sessionResource);
				this._resolvedConfigConnections.delete(sessionResource);
				this._sessionCreationMetadata.delete(sessionResource);
			}
		}));
		// A new model for a retired URI starts a new draft lifetime, so its
		// chips may create a backend again.
		this._register(_chatService.onDidCreateModel(model => this._retired.delete(model.sessionResource)));

		this._register(this._agentHostConnectionsService.onDidChangeSessionResolution(() => {
			for (const [sessionResource, resolution] of this._resolvedConfigConnections) {
				if (this._isCurrentConfigConnection(sessionResource, resolution)) {
					continue;
				}
				this._resolvedConfigConnections.delete(sessionResource);
				this._resolvedConfigRequestSeq.delete(sessionResource);
				const entry = this._entries.get(sessionResource);
				const hadPreparedConfig = this._preparedConfigs.delete(sessionResource);
				const hadConfig = this._resolvedConfigs.delete(sessionResource) || entry?.resolvedConfig !== undefined;
				if (entry) {
					entry.resolvedConfig = undefined;
				}
				if (hadPreparedConfig || hadConfig) {
					this._onDidChange.fire(sessionResource);
				}
			}
		}));

		// A session's working directory is fixed at creation time. When the user
		// picks a different folder for a not-yet-started session that already has
		// a provisional backend session (built up by config chips), recreate that
		// provisional at the new cwd so chip schemas resolve against it. The
		// service owns this reaction so concurrent chip instances don't race.
		this._register(this._newSessionFolderService.onDidChangeFolder(sessionResource => {
			const folder = this._newSessionFolderService.getFolder(sessionResource);
			const entry = this._entries.get(sessionResource);
			if (folder && entry && !entry.disposed && entry.ownsBackend) {
				void this._changeWorkingDirectory(sessionResource, folder);
			}
		}));
		// If workspace folders change, recompute the desired directory set. If it
		// differs from what the existing provisional was created with, dispose that
		// backend session and create a replacement provisional session with the new
		// set of directories.
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(e => {
			for (const [sessionResource, entry] of this._entries) {
				if (entry.disposed || !entry.ownsBackend) {
					continue;
				}
				// Untitled drafts reselect removed primaries; rebound sessions retain their immutable primary.
				if (isUntitledChatSession(sessionResource) && this._primaryWasRemoved(entry, e)) {
					void this._changeWorkingDirectory(sessionResource, this._newSessionFolderService.resolveNewSessionPrimary(sessionResource));
					continue;
				}
				this._reconcileWorkspaceRootSet(sessionResource, entry);
			}
		}));
		// Rebind after host (re)starts to reconcile drafts against its advertised capabilities.
		const rootStateListeners = this._register(new DisposableStore());
		const bindRootState = () => {
			rootStateListeners.clear();
			rootStateListeners.add(this._agentHostService.rootState.onDidChange(() => this._reconcileUntitledDraftsForRootSet()));
			this._reconcileUntitledDraftsForRootSet();
		};
		bindRootState();
		this._register(this._agentHostService.onAgentHostStart(bindRootState));
		this._register(this._agentHostService.onAgentHostStart(() => this._retryPendingBackendDisposals()));
		const onDidChangeTrust = Event.any(this._workspaceTrustManagementService.onDidChangeTrust, this._workspaceTrustManagementService.onDidChangeTrustedFolders);
		this._register(Event.any(this._agentHostService.onAgentHostStart, onDidChangeTrust)(() => {
			this._preparationGeneration++;
			this._preparedConfigs.clear();
		}));
		this._register(onDidChangeTrust(() => {
			for (const [sessionResource, entry] of this._entries) {
				if (entry.ownsBackend && !entry.disposed && entry.generation) {
					void this._queue(sessionResource, () => this._reconcileGeneration(sessionResource, entry));
				}
			}
		}));
	}

	get(sessionResource: URI): URI | undefined {
		const entry = this._entries.get(sessionResource);
		if (!entry || entry.disposed) {
			return undefined;
		}
		return this._generationMatchingDesiredState(entry)?.backendSession;
	}

	getProvisionalWorkingDirectories(sessionResource: URI): readonly URI[] | undefined {
		const entry = this._entries.get(sessionResource);
		if (!entry || entry.disposed) {
			return undefined;
		}
		return this._generationMatchingDesiredState(entry)?.workingDirectories;
	}

	private _hostAddressableDirectories(directories: readonly URI[] | undefined, provider: string): readonly URI[] | undefined {
		return filterHostAddressableWorkingDirectories(directories, {
			defaultDirectory: this._agentHostService.initializeResult.get()?.defaultDirectory,
			resourceUris: this._agentHostService.resourceUris,
			clientConnectionKind: this._agentHostService.clientConnectionKind,
			provider,
			isSessionsWindow: this._environmentService.isSessionsWindow,
			logService: this._logService,
		});
	}

	private _computeWorkingDirectories(primary: URI | undefined, provider: string): readonly URI[] | undefined {
		const workspaceFolders = this._hostAddressableDirectories(
			this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri),
			provider,
		) ?? [];
		const effectivePrimary = (primary && this._hostAddressableDirectories([primary], provider)?.[0])
			?? workspaceFolders[0];
		return this._hostAddressableDirectories(
			computeWorkingDirectories(effectivePrimary, workspaceFolders, this._agentHostService.rootState.value, provider),
			provider,
		);
	}

	private _computeEntryWorkingDirectories(entry: IEntry): readonly URI[] | undefined {
		const workspaceFolders = this._hostAddressableDirectories(
			this._workspaceContextService.getWorkspace().folders.map(folder => folder.uri),
			entry.provider,
		) ?? [];
		const primary = (entry.workingDirectory && this._hostAddressableDirectories([entry.workingDirectory], entry.provider)?.[0])
			?? workspaceFolders[0];
		if (!primary || !entry.usesWorkspaceRootSet || !supportsMultipleWorkingDirectories(this._agentHostService.rootState.value, entry.provider)) {
			return primary ? [primary] : undefined;
		}
		const current = entry.generation?.workingDirectories ?? [primary];
		return this._hostAddressableDirectories(
			computeDesiredWorkingDirectories(
				primary,
				current,
				workspaceFolders,
			),
			entry.provider,
		);
	}

	private _updateActiveClientScope(entry: IEntry): void {
		const roots = this._computeEntryWorkingDirectories(entry) ?? [];
		if (entry.activeClientBinding.value && this._activeClientService.areScopeRootsEqual(entry.activeClientBinding.value.roots, roots)) {
			return;
		}

		const scope = this._activeClientService.acquireScope(`agent-host-${entry.provider}`, roots);
		entry.activeClientBinding.value = new ActiveClientBinding(roots, scope, this._agentHostService, () => this._publishActiveClient(entry));
	}

	/**
	 * Re-run {@link _reconcileWorkspaceRootSet} for every open not-yet-started
	 * (untitled) draft. Started/rebound sessions are skipped: their working
	 * directories are the agent's fixed process root once the session has
	 * started, so recreating the backend would tear down the live conversation.
	 */
	private _reconcileUntitledDraftsForRootSet(): void {
		for (const [sessionResource, entry] of this._entries) {
			if (entry.disposed || !entry.ownsBackend) {
				continue;
			}
			this._reconcileWorkspaceRootSet(sessionResource, entry);
		}
	}

	/**
	 * Escalate a draft to the workspace root set when its desired directory set
	 * has grown beyond its primary, refresh its active-client scope, and recreate
	 * its backend generation when the published one no longer matches the desired
	 * set. Shared by the workspace-folder and root-state (capability) change
	 * reactions. Escalation is one-way (never back to single-root); a later
	 * capability-off or folder shrink is still honored because
	 * {@link _computeEntryWorkingDirectories} recomputes the desired set live.
	 */
	private _reconcileWorkspaceRootSet(sessionResource: URI, entry: IEntry): void {
		if (!entry.ownsBackend) {
			return;
		}
		if (!entry.usesWorkspaceRootSet && (this._computeWorkingDirectories(entry.workingDirectory, entry.provider)?.length ?? 0) > 1) {
			entry.usesWorkspaceRootSet = true;
		}
		this._updateActiveClientScope(entry);
		if (entry.usesWorkspaceRootSet && !this._generationMatchingDesiredState(entry)) {
			void this._queue(sessionResource, () => this._reconcileGeneration(sessionResource, entry));
		}
	}

	getInitialSessionMetadata(sessionResource?: URI): Record<string, unknown> | undefined {
		const workspace = this._workspaceContextService.getWorkspace();
		const workspaceMetadata = this._environmentService.isSessionsWindow
			|| this._workspaceContextService.getWorkbenchState() !== WorkbenchState.WORKSPACE
			|| !URI.isUri(workspace.configuration)
			? undefined
			: withSessionMultiRootMetadata(undefined, {
				workspaceFile: workspace.configuration.toString(),
			});
		const sessionMetadata = sessionResource ? this._sessionCreationMetadata.get(sessionResource) : undefined;
		if (!sessionMetadata) {
			return workspaceMetadata;
		}
		return { ...(workspaceMetadata ?? {}), ...sessionMetadata };
	}

	setSessionCreationMetadata(sessionResource: URI, metadata: Record<string, unknown>): void {
		this._sessionCreationMetadata.set(sessionResource, metadata);
	}

	clearSessionCreationMetadata(sessionResource: URI): void {
		this._sessionCreationMetadata.delete(sessionResource);
	}

	getInitialSessionConfig(): Record<string, unknown> | undefined {
		return this._getInitialConfig();
	}

	async prepareSessionConfig(sessionResource: URI, token = CancellationToken.None): Promise<void> {
		const provider = getLocalAgentHostSessionProvider(sessionResource);
		if (token.isCancellationRequested || this._store.isDisposed || this._environmentService.isSessionsWindow || !provider || !isUntitledChatSession(sessionResource)
			|| isLocalAgentHostProviderDisabledByPolicy(provider, this._configurationService)
			|| this.get(sessionResource) || this.getResolvedConfig(sessionResource) || this.getPreparedSessionConfig(sessionResource)) {
			return;
		}
		const seq = ++this._resolvedConfigRequestSequence;
		const generation = this._preparationGeneration;
		this._resolvedConfigRequestSeq.set(sessionResource, seq);
		try {
			const resolution = this._agentHostConnectionsService.resolveSessionResource(sessionResource);
			if (!resolution) {
				throw new Error('No connected agent host is available for session configuration');
			}
			const workingDirectory = this._newSessionFolderService.resolveNewSessionPrimary(sessionResource);
			const config = this._getInitialConfig(sessionResource);
			this._resolvedConfigConnections.set(sessionResource, resolution);
			const resolveConfig = async () => {
				if (!await isAgentHostTargetFolderTrusted(workingDirectory, this._workspaceTrustManagementService)
					|| token.isCancellationRequested || this._store.isDisposed || generation !== this._preparationGeneration || this._resolvedConfigRequestSeq.get(sessionResource) !== seq
					|| !isEqual(workingDirectory, this._newSessionFolderService.resolveNewSessionPrimary(sessionResource))
					|| !this._isCurrentConfigConnection(sessionResource, resolution)
					|| isLocalAgentHostProviderDisabledByPolicy(provider, this._configurationService)) {
					return undefined;
				}
				return resolution.connection.resolveSessionConfig({ provider, workingDirectory, config });
			};
			const result = await raceTimeout(raceCancellation(resolveConfig(), token), SessionConfigPreparationTimeout, () => {
				this._logService.warn('[AgentHostProvisional] Initial session configuration timed out; continuing without prepared pickers');
			});
			if (!result || token.isCancellationRequested || generation !== this._preparationGeneration || this._resolvedConfigRequestSeq.get(sessionResource) !== seq
				|| isLocalAgentHostProviderDisabledByPolicy(provider, this._configurationService)) {
				return;
			}
			this._preparedConfigs.set(sessionResource, { resolution, workingDirectory, config, result });
			if (this.getPreparedSessionConfig(sessionResource)) {
				this._onDidChange.fire(sessionResource);
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				this._logService.warn('[AgentHostProvisional] Failed to prepare initial session configuration', error);
			}
		} finally {
			if (this._resolvedConfigRequestSeq.get(sessionResource) === seq) {
				this._resolvedConfigRequestSeq.delete(sessionResource);
				if (!this._preparedConfigs.has(sessionResource)) {
					this._resolvedConfigConnections.delete(sessionResource);
				}
			}
		}
	}

	getPreparedSessionConfig(sessionResource: URI): ResolveSessionConfigResult | undefined {
		const prepared = this._preparedConfigs.get(sessionResource);
		if (!prepared) {
			return undefined;
		}
		const entry = this._entries.get(sessionResource);
		const config = entry ? entry.config : this._getInitialConfig(sessionResource);
		const workingDirectory = entry ? entry.workingDirectory : this._newSessionFolderService.resolveNewSessionPrimary(sessionResource);
		if (!equals(prepared.config, config) || !isEqual(prepared.workingDirectory, workingDirectory)
			|| !this._isCurrentConfigConnection(sessionResource, prepared.resolution)) {
			this._preparedConfigs.delete(sessionResource);
			return undefined;
		}
		return prepared.result;
	}

	async waitForPending(sessionResource: URI): Promise<URI | undefined> {
		while (true) {
			const pending = this._pending.get(sessionResource);
			if (!pending) {
				return this.get(sessionResource);
			}
			try {
				await pending;
			} catch {
				// The operation caller owns its error; observers only re-read stable state.
				return undefined;
			}
			if (this._pending.get(sessionResource) === pending) {
				return this.get(sessionResource);
			}
		}
	}

	getOrCreate(
		sessionResource: URI,
		provider: string,
		workingDirectory: URI | undefined,
	): Promise<URI | undefined> {
		const existing = this.get(sessionResource);
		if (existing) {
			return Promise.resolve(existing);
		}
		if (this._retired.has(sessionResource)) {
			return Promise.resolve(undefined);
		}
		const inflight = this._pending.get(sessionResource);
		if (inflight) {
			// A settled disposal leaves no entry and fires no change, so retry: a
			// draft reloaded on this URI meanwhile still needs its own backend.
			return inflight.then(() => this.get(sessionResource)
				?? (this._entries.has(sessionResource) ? undefined : this.getOrCreate(sessionResource, provider, workingDirectory)));
		}

		const entry = this._ensureEntry(sessionResource, provider, workingDirectory);
		if (!entry) {
			return Promise.resolve(undefined);
		}
		return this._queue(sessionResource, async () => {
			const settled = this.get(sessionResource);
			if (settled) {
				return settled;
			}
			return this._reconcileGeneration(sessionResource, entry);
		});
	}

	private _ensureEntry(sessionResource: URI, provider: string, workingDirectory: URI | undefined): IEntry | undefined {
		const existing = this._entries.get(sessionResource);
		if (existing) {
			return existing;
		}
		if (this._retired.has(sessionResource)) {
			return undefined;
		}
		const entry = this._createEntry(provider, { ...(this._getInitialConfig(sessionResource) ?? {}) }, 0, workingDirectory);
		this._entries.set(sessionResource, entry);
		return entry;
	}

	private _createEntry(provider: string, config: Record<string, unknown>, configVersion: number, workingDirectory: URI | undefined, resolvedConfig?: ResolveSessionConfigResult): IEntry {
		const lifetime = new DisposableStore();
		const cancellation = new CancellationTokenSource();
		lifetime.add(toDisposable(() => cancellation.dispose(true)));
		const entry: IEntry = {
			provider,
			lifetime,
			cancellationToken: cancellation.token,
			activeClientBinding: lifetime.add(new MutableDisposable()),
			ownsBackend: true,
			generation: undefined,
			config,
			configVersion,
			workingDirectory,
			usesWorkspaceRootSet: (this._computeWorkingDirectories(workingDirectory, provider)?.length ?? 0) > 1,
			resolvedConfig,
			draftSync: lifetime.add(new MutableDisposable()),
			disposed: false,
		};
		this._updateActiveClientScope(entry);
		return entry;
	}

	private _publishActiveClient(entry: IEntry): void {
		if (entry.disposed || !entry.generation) {
			return;
		}
		const scope = entry.activeClientBinding.value?.scope;
		if (!scope || !scope.isResolved.get()) {
			return;
		}
		const activeClient = scope.activeClient(this._agentHostService.clientId, this._agentHostService.resourceUris).get();
		this._agentHostService.dispatch(entry.generation.backendSession.toString(), {
			type: ActionType.SessionActiveClientSet,
			activeClient,
		});
	}

	/**
	 * Serializes lifecycle work for one logical draft and records its latest tail
	 * so external callers can wait for a stable current generation.
	 */
	private _queue<T extends ProvisionalOperationResult>(sessionResource: URI, task: () => Promise<T>): Promise<T> {
		const work = this._sequencer.queue(sessionResource.toString(), task);
		this._pending.set(sessionResource, work);
		void work.finally(() => {
			if (this._pending.get(sessionResource) === work) {
				this._pending.delete(sessionResource);
			}
		}).catch(() => { });
		return work;
	}

	private _generationMatchingDesiredState(entry: IEntry): IProvisionalGeneration | undefined {
		const generation = entry.generation;
		if (!entry.ownsBackend) {
			return generation;
		}
		const desired = this._computeEntryWorkingDirectories(entry);
		return generation
			&& this._sameUri(generation.workingDirectory, entry.workingDirectory)
			&& this._sameWorkingDirectories(entry.provider, generation.workingDirectories, desired)
			? generation
			: undefined;
	}

	private _sameUri(first: URI | undefined, second: URI | undefined): boolean {
		return first === undefined || second === undefined ? first === second : isEqual(first, second);
	}

	/**
	 * Whether a draft's primary working directory was just removed from the
	 * workspace. Only folders present in `e.removed` and no longer among the
	 * current workspace folders qualify, so a standalone folder outside the
	 * workspace (never a member) is preserved, and a folder removed and re-added
	 * in the same event is not treated as gone.
	 */
	private _primaryWasRemoved(entry: IEntry, e: IWorkspaceFoldersChangeEvent): boolean {
		const primary = entry.workingDirectory;
		if (!primary || e.removed.length === 0) {
			return false;
		}
		// Provider-aware comparator so a case-distinct sibling on a case-sensitive
		// remote isn't mistaken for the removed primary (matches the folder service).
		const extUri = this._uriIdentityService.extUri;
		const stillPresent = this._workspaceContextService.getWorkspace().folders.some(folder => extUri.isEqual(folder.uri, primary));
		return !stillPresent && e.removed.some(removed => extUri.isEqual(removed.uri, primary));
	}

	/** Provider-agnostic: only an agent advertising `immutablePrimary` pins index 0. */
	private _sameWorkingDirectories(provider: string, first: readonly URI[] | undefined, second: readonly URI[] | undefined): boolean {
		return areSessionWorkingDirectoriesEqual(first, second, hasImmutablePrimaryWorkingDirectory(this._agentHostService.rootState.value, provider));
	}

	private _newProvisionalUri(provider: string): URI {
		return newAgentHostSessionUri(provider, generateUuid(), this._agentHostService.initializeResult.get());
	}

	/** Bind trust to the exact draft and folders checked, including across asynchronous launch steps. */
	private async _resolveLaunchTarget(sessionResource: URI, entry: IEntry) {
		const { workingDirectory, configVersion } = entry;
		const workingDirectories = this._computeEntryWorkingDirectories(entry);
		const generation = this._preparationGeneration;
		const trust = this._workspaceTrustManagementService;
		let trusted: boolean;
		try {
			trusted = !workingDirectories || workingDirectories.length <= 1
				? await isAgentHostTargetFolderTrusted(workingDirectory, trust)
				: trust.isWorkspaceTrusted() && (await Promise.all(workingDirectories.map(folder => isAgentHostTargetFolderTrusted(folder, trust)))).every(Boolean);
		} catch (error) {
			this._logService.warn('[AgentHostProvisional] Failed to verify working directory trust', error);
			trusted = false;
		}
		const isCurrent = () => this._entries.get(sessionResource) === entry && !entry.disposed
			&& generation === this._preparationGeneration && entry.configVersion === configVersion
			&& this._sameUri(entry.workingDirectory, workingDirectory)
			&& this._sameWorkingDirectories(entry.provider, this._computeEntryWorkingDirectories(entry), workingDirectories);
		return { workingDirectory, workingDirectories, configVersion, trusted, isCurrent };
	}

	/**
	 * Ensures the published generation realizes the draft's current folder and config.
	 * It keeps the previous generation hidden until a valid candidate can replace it, discarding stale candidates along the way.
	 */
	private async _reconcileGeneration(sessionResource: URI, entry: IEntry): Promise<URI | undefined> {
		while (this._entries.get(sessionResource) === entry && !entry.disposed) {
			if (!entry.ownsBackend) {
				return entry.generation?.backendSession;
			}

			const { workingDirectory, workingDirectories, trusted, isCurrent } = await this._resolveLaunchTarget(sessionResource, entry);
			if (!isCurrent()) {
				continue;
			}
			if (!trusted) {
				await this._retireGeneration(sessionResource, entry);
				return undefined;
			}
			const currentGeneration = this._generationMatchingDesiredState(entry);
			if (currentGeneration) {
				return currentGeneration.backendSession;
			}

			let config = { ...entry.config };
			const metadata = this.getInitialSessionMetadata(sessionResource);
			const candidate = this._newProvisionalUri(entry.provider);
			let created: URI;
			let launchModel: ModelSelection | undefined;
			try {
				if (entry.provider === COPILOT_CLI_AGENT_PROVIDER_ID) {
					try {
						const pendingSource = this._sandboxSource.sync(this._agentHostService);
						const sandboxSource = typeof pendingSource === 'string' || pendingSource === undefined ? pendingSource : await pendingSource;
						if (!isCurrent()) {
							continue;
						}
						if (sandboxSource && config[SessionConfigKey.SandboxSource] === undefined) {
							config[SessionConfigKey.SandboxSource] = sandboxSource;
						}
					} catch (error) {
						this._logService.error('[AgentHostProvisional] Failed to resolve sandbox source', error);
					}
				}
				config = await resolveInitialAgentHostApprovalConfig(this._configurationService, this._agentHostService, entry.provider, workingDirectory, config);
				if (!isCurrent()) {
					continue;
				}
				entry.config = { ...config };
				// A pre-warmed launch is fixed to this model; while the draft syncs its composer, the host warms it again when the model changes.
				launchModel = this._getSelectedModel(sessionResource, this._chatService.getSession(sessionResource)?.inputModel.state.get());
				created = await this._agentHostService.createSession({
					provider: entry.provider,
					session: candidate,
					_meta: metadata,
					...(launchModel ? { model: launchModel } : {}),
					workingDirectories,
					config,
					progressToken: generateUuid(),
				});
			} catch (err) {
				this._logService.warn(`[AgentHostProvisional] Failed to create provisional session for ${sessionResource.toString()}: ${err instanceof Error ? err.message : String(err)}`);
				await this._disposeBackend(candidate, 'failed provisional candidate');
				await this._retireGeneration(sessionResource, entry);
				return undefined;
			}

			if (!isCurrent()) {
				await this._disposeBackend(created, 'obsolete provisional candidate');
				continue;
			}

			const previous = entry.generation;
			entry.generation = { backendSession: created, workingDirectory, workingDirectories, metadata };
			this._publishActiveClient(entry);
			this._startDraftSync(sessionResource, entry, launchModel);
			this._onDidChange.fire(sessionResource);
			if (previous) {
				await this._disposeBackend(previous.backendSession, 'replaced provisional generation');
			}
			return created;
		}
		return undefined;
	}

	/** The model selected in the chat input, as its first send carries it. */
	private _getSelectedModel(sessionResource: URI, state: IChatModelInputState | undefined): ModelSelection | undefined {
		const identifier = state?.selectedModel?.identifier;
		const prefix = `${sessionResource.scheme}:`;
		// Host model IDs may contain `/`; only an unprefixed `${vendor}/${id}`
		// is a foreign model that the first send drops for the default one.
		const id = identifier?.startsWith(prefix) ? identifier.substring(prefix.length) : identifier?.includes('/') ? undefined : identifier;
		if (!id) {
			return undefined;
		}
		const config = Object.fromEntries(Object.entries(state?.modelConfiguration ?? {})
			.filter((entry): entry is [string, string | number | boolean | null] => entry[1] === null || ['string', 'number', 'boolean'].includes(typeof entry[1])));
		return Object.keys(config).length > 0 ? { id, config } : { id };
	}

	/** The composer as the first send would carry it: its text, model and custom agent. */
	private _toComposerDraft(sessionResource: URI, state: IChatModelInputState | undefined): Message | undefined {
		if (!state) {
			return undefined;
		}
		const agentUri = [ChatMode.Agent.id, ChatMode.Ask.id, ChatMode.Edit.id].includes(state.mode.id) ? undefined : this._agentHostService.resourceUris.toAgentHost(URI.parse(state.mode.id)).toString();
		return toComposerDraft(state.inputText, this._getSelectedModel(sessionResource, state), agentUri);
	}

	/**
	 * Starts syncing an owned untitled draft's composer with its published
	 * generation. With pre-warming, the composer is published so the host keeps
	 * the draft's pre-warmed runtime matching it; either way, an agent selected
	 * on the host reaches the composer. `launchModel` is the model the
	 * generation was created with. Editor window only: the Agents window creates
	 * its drafts elsewhere.
	 */
	private _startDraftSync(sessionResource: URI, entry: IEntry, launchModel: ModelSelection | undefined): void {
		const backendSession = entry.generation?.backendSession;
		if (!backendSession || !entry.ownsBackend || !isUntitledChatSession(sessionResource) || this._environmentService.isSessionsWindow) {
			entry.draftSync.clear();
			return;
		}
		const publishes = this._configurationService.getValue<boolean>(AgentHostPrewarmSessionsSettingId) !== false;
		entry.draftSync.value = new ProvisionalDraftSync(backendSession, sessionResource, toComposerDraft('', launchModel, undefined), state => this._toComposerDraft(sessionResource, state), this._agentHostService, this._chatService, publishes);
	}

	private async _retireGeneration(sessionResource: URI, entry: IEntry): Promise<void> {
		const generation = entry.generation;
		if (!generation) {
			return;
		}
		entry.generation = undefined;
		entry.draftSync.clear();
		if (this._entries.get(sessionResource) === entry) {
			this._onDidChange.fire(sessionResource);
		}
		await this._disposeBackend(generation.backendSession, 'retired provisional generation');
	}

	private async _disposeBackend(backendSession: URI, reason: string): Promise<boolean> {
		this._pendingBackendDisposals.add(backendSession);
		try {
			await this._agentHostService.disposeSession(backendSession);
			this._pendingBackendDisposals.delete(backendSession);
			return true;
		} catch (err) {
			this._logService.warn(`[AgentHostProvisional] Failed to dispose ${reason} ${backendSession.toString()}: ${err instanceof Error ? err.message : String(err)}`);
			return false;
		}
	}

	private _retryPendingBackendDisposals(): void {
		for (const backendSession of this._pendingBackendDisposals) {
			void this._disposeBackend(backendSession, 'pending provisional cleanup');
		}
	}

	tryRebind(
		oldSessionResource: URI,
		newSessionResource: URI,
		provider: string,
		token: CancellationToken = CancellationToken.None,
	): Promise<URI | undefined> {
		// Graduation must run after any queued folder or config reconciliation.
		return this._queue(oldSessionResource, async () => {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const alreadyBound = this.get(newSessionResource);
			if (alreadyBound) {
				return alreadyBound;
			}

			const oldEntry = this._entries.get(oldSessionResource);
			if (!oldEntry || oldEntry.disposed || !oldEntry.ownsBackend) {
				return undefined;
			}

			let newBackendSession = this._toBackendUri(newSessionResource, provider);
			// Imports materialize eagerly, so carry their history and model into the rebound session.
			const imported = this._importConversationStore.take(newSessionResource);

			while (this._entries.get(oldSessionResource) === oldEntry && !oldEntry.disposed) {
				if (!oldEntry.usesWorkspaceRootSet && (this._computeWorkingDirectories(oldEntry.workingDirectory, provider)?.length ?? 0) > 1) {
					oldEntry.usesWorkspaceRootSet = true;
				}
				const target = await raceCancellation(this._resolveLaunchTarget(oldSessionResource, oldEntry), token);
				if (!target || token.isCancellationRequested) {
					this._restoreImportedConversation(newSessionResource, imported);
					throw new CancellationError();
				}
				if (!target.isCurrent()) {
					continue;
				}
				if (!target.trusted) {
					await this._retireGeneration(oldSessionResource, oldEntry);
					break;
				}
				// The workbench cache is authoritative; backend state can lag synchronous chip edits.
				const config = { ...oldEntry.config };
				const metadata = this.getInitialSessionMetadata(newSessionResource);
				const matchingGeneration = oldEntry.provider === provider ? this._generationMatchingDesiredState(oldEntry) : undefined;
				const reusableGeneration = !imported && matchingGeneration && equals(matchingGeneration.metadata ?? {}, metadata ?? {}) ? matchingGeneration : undefined;
				let reused = false;
				let created = reusableGeneration?.backendSession ?? newBackendSession;
				if (reusableGeneration) {
					const ref = this._agentHostService.getSubscription(StateComponents.Session, created, 'AgentHostUntitledProvisionalSessionService');
					try {
						const acknowledgement = await this._agentHostService.dispatchConfirmed(created.toString(), ref.object, {
							type: ActionType.SessionConfigChanged,
							config,
						}, token);
						reused = acknowledgement.rejectionReason === undefined;
						if (!reused) {
							this._logService.warn(`[AgentHostProvisional] Rebound config rejected: ${acknowledgement.rejectionReason}`);
						}
					} catch (error) {
						if (isCancellationError(error) && oldEntry.disposed && !token.isCancellationRequested) {
							return undefined;
						}
						if (!(error instanceof ProtocolError) || error.code !== AhpErrorCodes.NotFound) {
							throw error;
						}
						this._logService.warn('[AgentHostProvisional] Rebound backend is missing', error);
					} finally {
						ref.dispose();
					}
				}
				if (!reused) {
					if (provider === COPILOT_CLI_AGENT_PROVIDER_ID) {
						try {
							const pendingSource = this._sandboxSource.sync(this._agentHostService);
							const sandboxSource = typeof pendingSource === 'string' || pendingSource === undefined ? pendingSource : await pendingSource;
							if (sandboxSource && config[SessionConfigKey.SandboxSource] === undefined) {
								config[SessionConfigKey.SandboxSource] = sandboxSource;
							}
						} catch (error) {
							this._logService.error('[AgentHostProvisional] Failed to resolve sandbox source for folder change', error);
						}
					}
					if (!target.isCurrent()) {
						continue;
					}
					try {
						created = await this._agentHostService.createSession({
							provider,
							session: newBackendSession,
							_meta: metadata,
							workingDirectories: target.workingDirectories,
							config,
							...(imported ? { model: imported.model, importConversation: imported } : {}),
							progressToken: generateUuid(),
						});
					} catch (err) {
						this._logService.warn(`[AgentHostProvisional] Failed to create rebound provisional: ${err instanceof Error ? err.message : String(err)}`);
						this._restoreImportedConversation(newSessionResource, imported);
						const disposed = await this._disposeBackend(newBackendSession, 'failed rebound candidate');
						if (!disposed) {
							throw new Error(`Cannot safely recover rebound session ${newBackendSession.toString()} until its candidate is retired`);
						}
						return undefined;
					}
				}

				if (this._entries.get(oldSessionResource) !== oldEntry || oldEntry.disposed) {
					const disposed = reused || await this._disposeBackend(created, 'retired rebound candidate');
					this._restoreImportedConversation(newSessionResource, imported);
					if (!disposed) {
						throw new Error(`Cannot safely recover rebound session ${newBackendSession.toString()} until its candidate is retired`);
					}
					return undefined;
				}
				if (!target.isCurrent()) {
					if (reused) {
						continue;
					}
					const disposed = await this._disposeBackend(created, 'obsolete rebound candidate');
					if (!disposed) {
						this._restoreImportedConversation(newSessionResource, imported);
						throw new Error(`Cannot safely retry rebound session ${newBackendSession.toString()} until its stale candidate is retired`);
					}
					if (newBackendSession.scheme === 'ahp-session') {
						// Disposal permanently retires a standard session identity.
						newBackendSession = this._toBackendUri(newSessionResource.with({ path: `/${generateUuid()}` }), provider);
					}
					continue;
				}

				const oldGeneration = oldEntry.generation;
				// Publish the real mapping before retiring the untitled entry so consumers never observe a partial swap.
				const newEntry = this._createEntry(provider, config, target.configVersion, target.workingDirectory, oldEntry.resolvedConfig);
				newEntry.ownsBackend = false;
				newEntry.usesWorkspaceRootSet = oldEntry.usesWorkspaceRootSet;
				this._updateActiveClientScope(newEntry);
				newEntry.generation = { backendSession: created, workingDirectory: target.workingDirectory, workingDirectories: target.workingDirectories, metadata };
				const boundResource = newSessionResource.with({ path: created.path });
				this._entries.set(boundResource, newEntry);
				if (!isEqual(boundResource, newSessionResource)) {
					const metadata = this._sessionCreationMetadata.get(newSessionResource);
					if (metadata) {
						this._sessionCreationMetadata.set(boundResource, metadata);
						this._sessionCreationMetadata.delete(newSessionResource);
					}
				}
				this._publishActiveClient(newEntry);
				if (reused) {
					oldEntry.draftSync.value?.handOff();
				}
				this._entries.delete(oldSessionResource);
				oldEntry.disposed = true;
				oldEntry.lifetime.dispose();
				this._preparedConfigs.delete(oldSessionResource);
				this._resolvedConfigs.delete(oldSessionResource);
				this._resolvedConfigRequestSeq.delete(oldSessionResource);
				this._retire(oldSessionResource);
				// Notify only the real resource; notifying the old URI can recreate an orphan while the widget still uses it.
				this._onDidChange.fire(boundResource);

				if (oldGeneration && !isEqual(oldGeneration.backendSession, created)) {
					// The temporary generation is in-memory only, so disposal is best-effort.
					await this._disposeBackend(oldGeneration.backendSession, 'temporary provisional generation');
				}
				return created;
			}
			this._restoreImportedConversation(newSessionResource, imported);
			return undefined;
		});
	}

	private _restoreImportedConversation(sessionResource: URI, imported: IAgentHostImportConversation | undefined): void {
		if (imported) {
			this._importConversationStore.set(sessionResource, imported);
		}
	}

	/**
	 * Recreate the provisional backend session for `sessionResource` at a new
	 * working directory, preserving the user's config choices. A created
	 * session's cwd is immutable, so the only way to honor a folder change is to
	 * dispose and recreate. The replacement uses a fresh backend URI so existing
	 * subscribers acquire an authoritative snapshot for the new incarnation.
	 *
	 * `newWorkingDirectory` may be `undefined` when the workspace has no folders
	 * left (e.g. the draft's only/primary folder was removed); the provisional is
	 * then recreated with no working directory, letting the host choose — the same
	 * as a draft first created in an empty workspace.
	 */
	private _changeWorkingDirectory(sessionResource: URI, newWorkingDirectory: URI | undefined): Promise<void> {
		const entry = this._entries.get(sessionResource);
		if (!entry || entry.disposed || this._sameUri(entry.workingDirectory, newWorkingDirectory)) {
			return Promise.resolve();
		}
		entry.workingDirectory = newWorkingDirectory;
		entry.usesWorkspaceRootSet = (this._computeWorkingDirectories(newWorkingDirectory, entry.provider)?.length ?? 0) > 1;
		this._updateActiveClientScope(entry);
		entry.configVersion++;
		entry.resolvedConfig = undefined;
		const work = this._queue(sessionResource, async () => {
			if (this._entries.get(sessionResource) !== entry || entry.disposed) {
				return;
			}
			const backend = await this._reconcileGeneration(sessionResource, entry);
			if (!backend) {
				return;
			}
			// Re-resolve config against the new cwd so chip schemas refresh.
			const configVersion = entry.configVersion;
			const workingDirectory = entry.workingDirectory;
			try {
				const resolved = await this._agentHostService.resolveSessionConfig({
					provider: entry.provider,
					workingDirectory,
					config: { ...entry.config },
				});
				if (this._entries.get(sessionResource) === entry && !entry.disposed && entry.configVersion === configVersion && this._sameUri(entry.workingDirectory, workingDirectory)) {
					entry.config = { ...entry.config, ...resolved.values };
					entry.resolvedConfig = resolved;
				}
			} catch (err) {
				this._logService.warn(`[AgentHostProvisional] schema re-resolve after cwd change failed: ${err instanceof Error ? err.message : String(err)}`);
			}
			this._onDidChange.fire(sessionResource);
		});
		// Register pending work before notifying because listeners can synchronously wait or reacquire.
		this._onDidChange.fire(sessionResource);
		return work;
	}

	/** Tombstones an untitled URI; see {@link _retired}. */
	private _retire(sessionResource: URI): void {
		// Re-insert so eviction drops the least recently retired URI first.
		this._retired.delete(sessionResource);
		this._retired.add(sessionResource);
		for (const oldest of this._retired) {
			if (this._retired.size <= MaxRetiredSessions) {
				break;
			}
			this._retired.delete(oldest);
		}
	}

	private _removeEntry(sessionResource: URI): IEntry | undefined {
		const entry = this._entries.get(sessionResource);
		this._preparedConfigs.delete(sessionResource);
		this._resolvedConfigs.delete(sessionResource);
		this._resolvedConfigRequestSeq.delete(sessionResource);
		this._resolvedConfigConnections.delete(sessionResource);
		this._sessionCreationMetadata.delete(sessionResource);
		if (!entry) {
			return undefined;
		}
		entry.disposed = true;
		entry.lifetime.dispose();
		this._entries.delete(sessionResource);
		this._onDidChange.fire(sessionResource);
		return entry;
	}

	releaseSession(sessionResource: URI): void {
		this._removeEntry(sessionResource);
	}

	disposeSession(sessionResource: URI): Promise<void> {
		const entry = this._removeEntry(sessionResource);
		if (!entry || !entry.ownsBackend) {
			return Promise.resolve();
		}
		return this._queue(sessionResource, async () => {
			if (entry.generation) {
				await this._disposeBackend(entry.generation.backendSession, 'provisional generation');
				entry.generation = undefined;
			}
		});
	}

	/**
	 * Disposes the backends of the owned drafts once, as {@link dispose} would: the host does not coalesce disposals
	 * of a session, so the entries are left without a generation for {@link dispose} to dispose again.
	 */
	private _disposeOwnedBackendsOnShutdown(): void {
		for (const entry of this._entries.values()) {
			const generation = entry.generation;
			if (!generation || !entry.ownsBackend) {
				continue;
			}
			entry.disposed = true;
			entry.lifetime.dispose();
			entry.generation = undefined;
			this._agentHostService.disposeSession(generation.backendSession).catch(() => { /* swallow on shutdown */ });
		}
	}

	override dispose(): void {
		// Fire-and-forget cleanup for any provisionals still tracked. Avoid
		// awaiting in `dispose()` to keep workbench teardown synchronous.
		for (const [, entry] of this._entries) {
			entry.disposed = true;
			entry.lifetime.dispose();
			if (entry.generation && entry.ownsBackend) {
				this._agentHostService.disposeSession(entry.generation.backendSession).catch(() => { /* swallow on shutdown */ });
			}
		}
		for (const backendSession of this._pendingBackendDisposals) {
			this._agentHostService.disposeSession(backendSession).catch(() => { /* swallow on shutdown */ });
		}
		this._entries.clear();
		this._pending.clear();
		this._pendingBackendDisposals.clear();
		this._preparedConfigs.clear();
		this._resolvedConfigs.clear();
		this._resolvedConfigRequestSeq.clear();
		this._resolvedConfigConnections.clear();
		this._sessionCreationMetadata.clear();
		this._retired.clear();
		super.dispose();
	}

	/**
	 * Convert the chat-input UI session URI (`agent-host-PROVIDER:/<id>`)
	 * to the agent-host backend URI (`PROVIDER:/<id>`).
	 */
	private _toBackendUri(sessionResource: URI, provider: string): URI {
		const rawId = sessionResource.path.replace(/^\//, '');
		return newAgentHostSessionUri(provider, rawId, this._agentHostService.initializeResult.get());
	}

	getResolvedConfig(sessionResource: URI): ResolveSessionConfigResult | undefined {
		return this._entries.get(sessionResource)?.resolvedConfig ?? this._resolvedConfigs.get(sessionResource);
	}

	private _isCurrentConfigConnection(sessionResource: URI, resolution: IAgentHostSessionResolution): boolean {
		const current = this._agentHostConnectionsService.resolveSessionResource(sessionResource);
		return current !== undefined && current.connection === resolution.connection && isEqual(current.backendSession, resolution.backendSession);
	}

	async refreshResolvedConfig(
		sessionResource: URI,
		provider: string,
		workingDirectory: URI | undefined,
		config: Record<string, unknown> | undefined,
	): Promise<void> {
		const seq = ++this._resolvedConfigRequestSequence;
		this._resolvedConfigRequestSeq.set(sessionResource, seq);
		try {
			const resolution = this._agentHostConnectionsService.resolveSessionResource(sessionResource);
			if (!resolution) {
				throw new Error('No connected agent host is available for session configuration');
			}
			this._resolvedConfigConnections.set(sessionResource, resolution);
			const resolved = await resolution.connection.resolveSessionConfig({
				provider,
				workingDirectory,
				config,
			});
			if (this._resolvedConfigRequestSeq.get(sessionResource) !== seq || !this._isCurrentConfigConnection(sessionResource, resolution)) {
				return;
			}
			const entry = this._entries.get(sessionResource);
			if (entry) {
				entry.config = { ...entry.config, ...resolved.values };
				entry.resolvedConfig = resolved;
			} else {
				this._resolvedConfigs.set(sessionResource, resolved);
			}
			this._onDidChange.fire(sessionResource);
		} catch (err) {
			this._logService.warn(`[AgentHostProvisional] schema re-resolve failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async applyConfigChange(
		sessionResource: URI,
		provider: string,
		workingDirectory: URI | undefined,
		partial: Record<string, unknown>,
	): Promise<URI | undefined> {
		const entry = this._ensureEntry(sessionResource, provider, workingDirectory);
		if (!entry) {
			return undefined;
		}
		const prepared = this.getPreparedSessionConfig(sessionResource);
		if (!entry.resolvedConfig && prepared) {
			// Only explicit edits, not initialization defaults, override hydrated host values.
			entry.resolvedConfig = { schema: prepared.schema, values: {} };
		}
		// Fresh entries already contain defaults; apply the user's partial on top.
		// Mutate before queueing so a racing tryRebind sees the latest config.
		Object.assign(entry.config, partial);
		entry.configVersion++;
		// Keep overlay values current while schema re-resolution is pending.
		if (entry.resolvedConfig) {
			entry.resolvedConfig = {
				...entry.resolvedConfig,
				values: { ...entry.resolvedConfig.values, ...partial },
			};
		}

		// Serialize dispatch and re-resolution so racing chip changes settle in order.
		return this._queue(sessionResource, async () => {
			if (this._entries.get(sessionResource) !== entry || entry.disposed) {
				return undefined;
			}
			const backend = await this._reconcileGeneration(sessionResource, entry);
			if (!backend || this._entries.get(sessionResource) !== entry || entry.disposed) {
				return undefined;
			}
			this._agentHostService.dispatch(backend.toString(), {
				type: ActionType.SessionConfigChanged,
				config: partial,
			});
			const configVersion = entry.configVersion;
			const resolvedWorkingDirectory = entry.workingDirectory;
			try {
				const resolved = await this._agentHostService.resolveSessionConfig({
					provider,
					workingDirectory: resolvedWorkingDirectory,
					config: { ...entry.config },
				});
				const stillCurrent = this._entries.get(sessionResource);
				if (stillCurrent === entry && !entry.disposed && entry.configVersion === configVersion && this._sameUri(entry.workingDirectory, resolvedWorkingDirectory)) {
					const resolvedValues = { ...resolved.values };
					// Merge resolved values into entry.config so a later `tryRebind`
					// materializes the backend session with the validated configuration
					// the UI is displaying. Merge (not replace) so any keys the schema
					// doesn't know about survive.
					const mergedConfig = { ...entry.config, ...resolvedValues };
					const configChanged = !equals(entry.config, mergedConfig);
					const resolvedChanged = !equals(entry.resolvedConfig, resolved);
					if (configChanged || resolvedChanged) {
						entry.config = mergedConfig;
						entry.resolvedConfig = resolved;
						this._onDidChange.fire(sessionResource);
					}
				}
			} catch (err) {
				this._logService.warn(`[AgentHostProvisional] schema re-resolve failed: ${err instanceof Error ? err.message : String(err)}`);
			}
			return backend;
		});
	}

	/**
	 * Workbench-side initial config seed sent at `createSession` time so the
	 * agent's own server-side defaults don't fill `state.config.values` for
	 * keys the workbench wants to control. Without this, the merge filter in
	 * `agentHostSessionHandler` sees those agent defaults as "user-set" and
	 * drops the workbench defaults.
	 *
	 * - `isolation`: `'worktree'` for `sessionResource` where it is seeded to
	 *   start in a new worktree (New Chat in Worktree), otherwise `'folder'`.
	 *   A worktree picked later in the chat input changes the configuration.
	 * - `mode` / `autoApprove`: seeded from the single
	 *   `chat.defaultConfiguration` object setting (`mode` and
	 *   `approvals` properties). Approval policy is applied after host schema
	 *   discovery, before backend creation. The local-only
	 *   `chat.permissions.default` setting is NOT used.
	 *
	 * Skipped entirely in the Agents window, where the sessions provider
	 * supplies config via `request.agentHostSessionConfig` instead.
	 */
	private _getInitialConfig(sessionResource?: URI): Record<string, unknown> | undefined {
		if (this._environmentService.isSessionsWindow) {
			return undefined;
		}
		const config: Record<string, unknown> = { [SessionConfigKey.Isolation]: sessionResource && this._newSessionFolderService.isNewWorktree(sessionResource) ? 'worktree' : 'folder' };
		const provider = sessionResource && getLocalAgentHostSessionProvider(sessionResource);
		const root = this._agentHostService.rootState.value;
		if (provider === COPILOT_CLI_AGENT_PROVIDER_ID && root && !(root instanceof Error) && root.config?.schema.properties[AgentHostSandboxConfigKey.SandboxBySource]) {
			const sandboxSource = this._sandboxSource.getSourceId(this._agentHostService.clientConnectionKind);
			if (sandboxSource) {
				config[SessionConfigKey.SandboxSource] = sandboxSource;
			}
		}

		const configuredDefaults = getChatDefaultConfiguration(this._configurationService);
		const configuredApprovals = getAgentHostApprovalDefault(this._configurationService);
		if (configuredApprovals) {
			config[SessionConfigKey.AutoApprove] = configuredApprovals;
		}

		const configuredMode = configuredDefaults?.mode;
		if (typeof configuredMode === 'string' && KNOWN_MODE_VALUES.has(configuredMode)) {
			config[SessionConfigKey.Mode] = configuredMode;
		}

		return migrateLegacyAutopilotConfig(config);
	}
}

registerSingleton(
	IAgentHostUntitledProvisionalSessionService,
	AgentHostUntitledProvisionalSessionService,
	InstantiationType.Delayed,
);
