/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { IAgentHostChatContributions } from '../../common/agentHostChatContributionsService.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { ActionType, StateAction } from '../../common/state/sessionActions.js';
import { isAhpChatChannel, MessageKind, requireMaterializedTurn, ResponsePartKind, ToolCallStatus, ToolResultContentType, type ISessionWithDefaultChat, type Message, type MaterializedTurn, type URI as ProtocolURI } from '../../common/state/sessionState.js';
import { IAgentHostLocalTurns } from '../agentHostLocalTurns.js';
import { IAgentHostPeerChatPersistenceService } from '../agentHostPeerChatStore.js';
import { IAgentHostSessionTitleController } from '../agentHostSessionTitleController.js';
import { IAgentHostTerminalManager } from '../agentHostTerminalManager.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../agentHostStateManager.js';
import { IAgentHostChatOwnershipService } from '../agentHostChatOwnershipService.js';

/**
 * A just-started chat turn offered to the local-command dispatcher before it is
 * forwarded to the agent SDK.
 */
export interface ILocalChatCommandRequest {
	/** The chat channel the turn was started on (default or peer chat). */
	readonly turnChannel: ProtocolURI;
	/** The turn identifier opened by the reducer for this message. */
	readonly turnId: string;
	/** The actor that produced the message. */
	readonly origin: Message['origin'];
	/** The raw message text. */
	readonly text: string;
}

/**
 * The narrow set of agent-host capabilities a {@link ILocalChatCommand} may use
 * to fulfil a request. Keeps commands decoupled from `AgentSideEffects`
 * internals — they emit response content by dispatching server actions and read
 * conversation state, plus the few extra capabilities specific commands need
 * (terminal execution, chat rename/persist).
 */
export interface ILocalChatCommandContext {
	readonly logService: ILogService;
	readonly terminalManager: IAgentHostTerminalManager;
	/** Dispatch a server-originated action on a channel. */
	dispatch(channel: ProtocolURI, action: StateAction): void;
	/** Read the merged session/chat state for a session or chat channel. */
	getState(channel: ProtocolURI): ISessionWithDefaultChat | undefined;
	/** The session a session or chat channel belongs to. */
	getOwner(channel: ProtocolURI): ProtocolURI;
	/** Whether `chat` is the recorded default chat of `session`. */
	isDefaultChat(session: ProtocolURI, chat: ProtocolURI): boolean;
	/** Rename a single chat (independently of the session title). */
	updateChatTitle(session: ProtocolURI, chat: ProtocolURI, title: string): void;
	/** Persist a session-metadata key/value pair (e.g. a custom title). */
	persistSessionFlag(session: ProtocolURI, key: string, value: string): void;
	/** Suppress automatic naming after a local user rename. */
	markTitleRenamed(session: ProtocolURI, chat?: ProtocolURI, title?: string): void;
	/**
	 * Selects the agent of a chat's next turn by replacing only the agent of its
	 * draft, which every client follows, and persists the draft.
	 */
	setChatDraftAgent(chat: ProtocolURI, agent: { readonly uri: string } | undefined): Promise<void>;
}

/**
 * The outcome of a {@link ILocalChatCommand.tryHandle} that accepted a request:
 * the work to perform plus any metadata the dispatcher and its caller need.
 */
export interface ILocalChatCommandHandling {
	/** Performs the (possibly async) work of the command. */
	run(): Promise<void>;
	/**
	 * A provisional title the command suggests for a brand-new session — for
	 * example a `!command`'s command text. It is surfaced up through the
	 * {@link AgentHostLocalCommands} dispatcher so the caller can title an
	 * otherwise-untitled session; a subsequent real request replaces it with a
	 * generated title. Commands that do not title the session omit this.
	 */
	readonly suggestedTitle?: string;
}

/**
 * A generic, agent-agnostic chat command handled entirely by the agent host
 * (never forwarded to the agent SDK) — for example `/rename` or `!command`.
 *
 * A command decides synchronously whether it applies (so the caller knows
 * immediately not to forward the message), then performs its work — emitting
 * response parts/tool calls via {@link ILocalChatCommandContext}. The
 * {@link AgentHostLocalCommands} dispatcher owns the common tail: completing the
 * turn, optionally persisting it as a local turn (so it survives reload and
 * anchors fork/truncate), and draining the message queue.
 */
export interface ILocalChatCommand extends IDisposable {
	/** Stable identifier for logging/telemetry. */
	readonly name: string;
	/**
	 * Whether the completed turn should be persisted as a host-injected local
	 * turn (survives reload; anchors fork/truncate to the preceding concrete
	 * turn). Most user-visible commands want `true`.
	 */
	readonly recordsLocalTurn: boolean;
	/**
	 * Synchronously decide whether this command handles `request`. Returns an
	 * {@link ILocalChatCommandHandling} describing the (possibly async) work when
	 * it does, or `undefined` to decline so the dispatcher tries the next command
	 * (and ultimately forwards the message to the agent).
	 */
	tryHandle(request: ILocalChatCommandRequest): ILocalChatCommandHandling | undefined;
}

/** Constructs a {@link ILocalChatCommand} bound to a context. */
export interface ILocalChatCommandCtor {
	new(context: ILocalChatCommandContext): ILocalChatCommand;
}

/**
 * Global registry of {@link ILocalChatCommand} constructors. Command modules
 * register themselves at load time; {@link AgentHostLocalCommands} instantiates
 * all registered commands per session-effects instance with its context.
 */
class LocalChatCommandRegistryImpl {
	private readonly _ctors: ILocalChatCommandCtor[] = [];

	register(ctor: ILocalChatCommandCtor): IDisposable {
		this._ctors.push(ctor);
		return toDisposable(() => {
			const index = this._ctors.indexOf(ctor);
			if (index !== -1) {
				this._ctors.splice(index, 1);
			}
		});
	}

	createAll(context: ILocalChatCommandContext): ILocalChatCommand[] {
		return this._ctors.map(ctor => new ctor(context));
	}
}

export const LocalChatCommandRegistry = new LocalChatCommandRegistryImpl();

/**
 * Dispatches just-started turns to the registered {@link ILocalChatCommand}s
 * and owns everything a host-handled command needs end-to-end: it builds the
 * {@link ILocalChatCommandContext} from the state manager and injected services,
 * runs the first accepting command, then performs the common tail — completing
 * the turn, persisting it as a local turn (so it survives reload and anchors
 * fork/truncate), and asking the owner to drain the message queue.
 */
export const IAgentHostLocalCommands = createDecorator<AgentHostLocalCommands>('agentHostLocalCommands');

export class AgentHostLocalCommands extends Disposable {

	declare readonly _serviceBrand: undefined;

	private readonly _commands: readonly ILocalChatCommand[];

	constructor(
		@IAgentHostLocalTurns private readonly _localTurns: IAgentHostLocalTurns,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostChatContributions private readonly _chatContributions: IAgentHostChatContributions,
		@IAgentHostSessionTitleController private readonly _titleController: IAgentHostSessionTitleController,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostTerminalManager private readonly _terminalManager: IAgentHostTerminalManager,
		@IAgentHostPeerChatPersistenceService private readonly _chatPersistence: IAgentHostPeerChatPersistenceService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
	) {
		super();
		const context: ILocalChatCommandContext = {
			logService: this._logService,
			terminalManager: this._terminalManager,
			dispatch: (channel, action) => this._stateManager.dispatchServerAction(channel, action),
			getState: channel => this._stateManager.getSessionState(channel),
			getOwner: channel => this._ownerOf(channel),
			isDefaultChat: (session, chat) => this._chatOwnership.isDefaultChat(session, chat),
			updateChatTitle: (session, chat, title) => this._stateManager.updateChatTitle(session, chat, title),
			persistSessionFlag: (resource, key, value) => {
				void this._chatPersistence.persistMetadata(URI.parse(this._ownerOf(resource)), URI.parse(resource), { [key]: value }).catch(error =>
					this._logService.warn(`[AgentHostLocalCommands] Failed to persist ${key}`, error));
			},
			markTitleRenamed: (session, chat, title) => this._titleController.markTitleRenamed(session, chat, title),
			setChatDraftAgent: (chat, agent) => this._setChatDraftAgent(chat, agent),
		};
		this._commands = LocalChatCommandRegistry.createAll(context).map(command => this._register(command));
	}

	private async _setChatDraftAgent(chat: ProtocolURI, agent: { readonly uri: string } | undefined): Promise<void> {
		const { agent: _previous, ...draft } = this._stateManager.getChatState(chat)?.draft ?? { text: '', origin: { kind: MessageKind.User } };
		const updated: Message = agent ? { ...draft, agent: { uri: agent.uri } } : draft;
		this._stateManager.dispatchServerAction(chat, { type: ActionType.ChatDraftChanged, draft: updated });
		const session = this._ownerOf(chat);
		// A session before its first message has no database, so its draft stays in memory.
		if (!this._stateManager.isIdleProvisionalSession(session)) {
			await this._sessionStateStore.chatRows.setDraft(URI.parse(session), URI.parse(chat), updated);
		}
	}

	/**
	 * Offers `request` to each command. When one handles it, the dispatcher has
	 * already scheduled its `run`; it returns the {@link ILocalChatCommandHandling}
	 * so the caller can act on carried metadata such as
	 * {@link ILocalChatCommandHandling.suggestedTitle}. Its presence means the
	 * caller MUST NOT forward the message to the agent (and MUST NOT invoke `run`
	 * again). Returns `undefined` when no command applies.
	 */
	tryHandle(request: ILocalChatCommandRequest): ILocalChatCommandHandling | undefined {
		for (const command of this._commands) {
			const handling = command.tryHandle(request);
			if (handling) {
				// Captured now: the chat may be removed while the command runs.
				const owner = isAhpChatChannel(request.turnChannel) ? this._chatOwnership.getChatOwner(request.turnChannel) : request.turnChannel;
				void this._run(command, handling, request, owner);
				return handling;
			}
		}
		return undefined;
	}

	private async _run(command: ILocalChatCommand, handling: ILocalChatCommandHandling, request: ILocalChatCommandRequest, owner: ProtocolURI | undefined): Promise<void> {
		const stopWatch = StopWatch.create(false);
		try {
			await handling.run();
		} catch (err) {
			this._logService.error(`[AgentHostLocalCommands] Command '${command.name}' failed: ${err instanceof Error ? err.message : String(err)}`, err);
		} finally {
			// Common tail for every host-handled command: close out the turn the
			// reducer opened, optionally persist it as a local turn (so it
			// survives reload and anchors fork/truncate), then let the owner
			// drain any messages queued behind it.
			this._stateManager.dispatchServerAction(request.turnChannel, { type: ActionType.ChatTurnComplete, turnId: request.turnId, duration: Math.max(0, stopWatch.elapsed()) });
			if (owner === undefined) {
				this._logService.trace(`[AgentHostLocalCommands] No owner recorded for ${request.turnChannel}; skipping turn end`);
			} else {
				if (command.recordsLocalTurn) {
					this._recordLocalTurn(request.turnChannel, request.turnId, owner);
				}
				this._chatContributions.turnEnd({ session: owner, channel: request.turnChannel, turnId: request.turnId, reason: { kind: 'localCommand' } });
			}
		}
	}

	private _ownerOf(channel: ProtocolURI): ProtocolURI {
		return isAhpChatChannel(channel) ? this._chatOwnership.requireChatOwner(channel) : channel;
	}

	/**
	 * Records the just-completed turn `turnId` as a host-injected local turn so
	 * it survives reload and fork/truncate can resolve it to the preceding
	 * concrete turn. Works uniformly for the default chat and any peer chat —
	 * the turn is keyed by its chat channel. Live terminal references are
	 * stripped from the payload (the PTY does not survive a reload).
	 */
	private _recordLocalTurn(turnChannel: ProtocolURI, turnId: string, session: ProtocolURI): void {
		const chat = turnChannel;
		const turns = this._stateManager.getSessionState(turnChannel)?.turns;
		if (!turns) {
			return;
		}
		const index = turns.findIndex(t => t.id === turnId);
		if (index < 0) {
			return;
		}
		const anchorTurnId = this._localTurns.findAnchorTurnId(chat, turns, turnId);
		this._localTurns.record(session, chat, sanitizeLocalTurnForPersistence(requireMaterializedTurn(turns[index])), anchorTurnId);
	}
}

/**
 * Prepares a host-injected local turn for persistence by dropping live
 * {@link ToolResultContentType.Terminal} references from its tool calls — the
 * PTY does not survive a reload, so only the captured output (text) is kept.
 */
function sanitizeLocalTurnForPersistence(turn: MaterializedTurn): MaterializedTurn {
	const responseParts = turn.responseParts.map(part => {
		if (part.kind !== ResponsePartKind.ToolCall) {
			return part;
		}
		const tc = part.toolCall;
		// Only these tool-call states carry `content` (a live terminal ref lives here).
		if (tc.status !== ToolCallStatus.Running && tc.status !== ToolCallStatus.Completed && tc.status !== ToolCallStatus.PendingResultConfirmation) {
			return part;
		}
		if (!tc.content) {
			return part;
		}
		const content = tc.content.filter(c => c.type !== ToolResultContentType.Terminal);
		if (content.length === tc.content.length) {
			return part;
		}
		return { ...part, toolCall: { ...tc, content } };
	});
	return { ...turn, responseParts };
}
