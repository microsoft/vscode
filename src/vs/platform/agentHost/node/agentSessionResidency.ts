/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, disposableTimeout, Sequencer } from '../../../base/common/async.js';
import type { Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableResourceMap, MutableDisposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { LinkedMap, Touch } from '../../../base/common/map.js';
import { URI } from '../../../base/common/uri.js';
import { ILogService } from '../../log/common/log.js';
import { AgentHostSessionReleaseRetryMsEnvVar, AgentHostSessionResidencyLimitEnvVar } from '../common/agentService.js';
import { IAgentHostSubscriptionService, resolveAgentHostSession } from '../common/agentHostSubscriptionService.js';
import { isAnnotationsUri } from '../common/annotationsUri.js';
import { ActionType } from '../common/state/sessionActions.js';
import type { ChatIsArchivedChangedAction } from '../common/state/protocol/actions.js';
import { ChatOriginKind, isSessionStatusArchived, parseSubagentSessionUri } from '../common/state/sessionState.js';
import { AgentHostStateManager } from './agentHostStateManager.js';
import { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';

const DEFAULT_SESSION_RESIDENCY_LIMIT = 10;
const DEFAULT_SESSION_RELEASE_RETRY_MS = 30_000;
/** Long enough to outlast a window reload or a chat switching views, short enough for another client to resume the session without a warning. */
const DEFAULT_SESSION_IDLE_RELEASE_MS = 10_000;

function readNonNegativeIntegerEnv(name: string, defaultValue: number): number {
	const raw = process.env[name];
	const parsed = raw !== undefined ? parseInt(raw, 10) : NaN;
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : defaultValue;
}

/**
 * Wraps a release's eligibility check so that it stays `false` once it returned `false`: a release the host vetoed
 * part way, whose provider may have stopped, is never taken for one that completed when eligibility returns.
 */
function latchVeto(isEligible: () => boolean): () => boolean {
	let vetoed = false;
	return () => {
		vetoed ||= !isEligible();
		return !vetoed;
	};
}

export interface IAgentSessionRelease {
	canRelease(chats: readonly URI[]): Promise<boolean>;
	release(chats: readonly URI[], canContinue?: () => boolean): Promise<void>;
}

export interface IAgentSessionReleaseDelegate {
	isReleaseBlocked(session: URI): boolean;
	whenSessionDataIdle(session: URI): Promise<void>;
	getSessionChats(session: URI): readonly URI[];
	createRelease(session: URI): IAgentSessionRelease | undefined;
	/**
	 * Releases `chat` alone while its session stays loaded, or `undefined` when its provider releases chats only together
	 * with their session ({@link IAgentChats.releasesIndividualChats}).
	 */
	createChatRelease(session: URI, chat: URI): IAgentSessionRelease | undefined;
	/** Whether the host published this archive without the release archiving otherwise brings, as for a saved chat's continuation. */
	isPassiveArchive(action: ChatIsArchivedChangedAction): boolean;
	evictSessionState(session: URI, chats: readonly URI[]): void;
	/**
	 * Whether the session's provider marks it as in use while it is loaded, so another client asks before continuing it.
	 * Such a session is released shortly after no client observes it, not only when the residency limit is exceeded.
	 */
	isHeldInUse(session: URI): boolean;
}

/** A move's hold on a session it loaded data-only ({@link AgentSessionResidency.holdForMove}). */
export interface IAgentSessionMoveHold extends IDisposable {
	/** The session's data load, shared by every hold on it. */
	readonly loaded: Promise<void>;
}

interface IMoveHoldEntry {
	count: number;
	loaded: Promise<void>;
	readonly ended: DeferredPromise<void>;
}

export interface IAgentSessionResidencyOptions {
	readonly limit?: number;
	readonly releaseRetryMs?: number;
	/** How long a session held in use stays loaded after no client observes it. */
	readonly idleReleaseMs?: number;
	readonly holdsSession: (session: string) => boolean;
	readonly onDidReleaseHold: Event<string>;
}

export class AgentSessionResidency extends Disposable {
	private readonly _releaseInFlight = new Map<string, Promise<boolean>>();
	/** Sessions a chat move loaded data-only (C15), by the number of moves holding them; dropped when the last ends. */
	private readonly _moveHolds = new Map<string, IMoveHoldEntry>();
	/** Sessions being dropped after the last move holding them ended. */
	private readonly _moveDrops = new Map<string, Promise<void>>();
	private readonly _sessionsBeingDisposed = new Map<string, number>();
	private readonly _recency = new LinkedMap<string, URI>();
	private readonly _reconciler = new Sequencer();
	private readonly _releaseRetries = this._register(new DisposableResourceMap<IDisposable>());
	/** Sessions held in use that no client observes, waiting out {@link _idleReleaseMs}. */
	private readonly _idleReleaseTimers = this._register(new DisposableMap<string>());
	/** Sessions held in use that no client observed for {@link _idleReleaseMs}: released whatever the limit. */
	private readonly _idleReleaseDue = new Set<string>();
	/** Archived peer chats whose runtime is still to be released while their session stays loaded ({@link _releaseArchivedChats}). */
	private readonly _archivedChats = new Set<string>();
	/** Archived chats that could not be released yet, checked again together when {@link _archivedChatRetry} fires. */
	private readonly _archivedChatsAwaitingRetry = new Set<string>();
	private readonly _archivedChatRetry = this._register(new MutableDisposable());
	private readonly _limit: number;
	private readonly _releaseRetryMs: number;
	private readonly _idleReleaseMs: number;

	constructor(
		private readonly _stateManager: AgentHostStateManager,
		private readonly _delegate: IAgentSessionReleaseDelegate,
		private readonly _options: IAgentSessionResidencyOptions,
		@IAgentHostSubscriptionService private readonly _subscriptions: IAgentHostSubscriptionService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
	) {
		super();
		this._limit = _options.limit ?? readNonNegativeIntegerEnv(AgentHostSessionResidencyLimitEnvVar, DEFAULT_SESSION_RESIDENCY_LIMIT);
		this._releaseRetryMs = _options.releaseRetryMs ?? readNonNegativeIntegerEnv(AgentHostSessionReleaseRetryMsEnvVar, DEFAULT_SESSION_RELEASE_RETRY_MS);
		this._idleReleaseMs = _options.idleReleaseMs ?? DEFAULT_SESSION_IDLE_RELEASE_MS;
		this._register(this._stateManager.onDidChangeSessionActiveTurn(({ session, active }) => {
			if (active) {
				this.touch(URI.parse(session));
			}
			void this.reconcile();
		}));
		this._register(this._stateManager.onDidEmitEnvelope(({ channel, action, rejectionReason }) => {
			if (action.type === ActionType.ChatPendingMessageSet || action.type === ActionType.ChatPendingMessageRemoved) {
				void this.reconcile();
			} else if (action.type === ActionType.ChatIsArchivedChanged && rejectionReason === undefined) {
				if (!action.isArchived) {
					this._forgetArchivedChat(channel);
				} else if (!this._delegate.isPassiveArchive(action)) {
					this._trackArchivedChat(channel);
				}
			}
		}));
		// Reading the history of a chat archived earlier, such as before a restart, can start its runtime again, and
		// reading a subagent's starts the runtime of the chat that spawned it.
		this._register(this._stateManager.onDidResolveChatState(chat => {
			const visited = new Set<string>();
			for (let current: string | undefined = chat; current !== undefined && !visited.has(current); current = this._spawningChat(current)) {
				visited.add(current);
				this._trackArchivedChat(current);
			}
		}));
		this._register(this._stateManager.onDidUnregisterChat(({ chat }) => this._forgetArchivedChat(chat)));
		this._register(this._stateManager.onDidRemoveSession(session => {
			const resource = URI.parse(session);
			if (!parseSubagentSessionUri(resource)) {
				this._recency.delete(session);
				this._cancelIdleRelease(session);
				void this.reconcile();
			}
		}));
		this._register(this._options.onDidReleaseHold(() => void this.reconcile()));
		// Nothing waits for a session a move held once the host shuts down.
		this._register(toDisposable(() => this._moveHolds.forEach(hold => hold.ended.complete())));
	}

	touch(resource: URI): void {
		const session = this._getResidencySession(resource);
		if (!session) {
			return;
		}
		this._releaseRetries.deleteAndDispose(session);
		const sessionKey = session.toString();
		this._cancelIdleRelease(sessionKey);
		if (!this._stateManager.getSessionState(sessionKey)
			|| this._isHeldForMove(sessionKey)
			|| this._stateManager.isEphemeralSession(sessionKey)
			|| this._stateManager.isUnusedDraft(sessionKey) === true) {
			return;
		}
		this._recency.set(sessionKey, session, Touch.AsNew);
	}

	private _getResidencySession(resource: URI): URI | undefined {
		// Annotation ownership does not imply a dependency on the resident conversation; changesets still do.
		return isAnnotationsUri(resource.toString()) ? undefined : this._resolveSession(resource);
	}

	private _resolveSession(resource: URI): URI | undefined {
		return resolveAgentHostSession(resource, chat => this._chatOwnership.getChatOwner(chat));
	}

	private _hasResidencySubscribers(resource: URI): boolean {
		const sessionKey = this._resolveSession(resource)?.toString();
		if (sessionKey === undefined) {
			return false;
		}
		for (const subscribedResource of this._subscriptions.subscribedResources) {
			// Subscribed chats resolve through the owner recorded at subscribe time.
			const subscribedSession = isAnnotationsUri(subscribedResource.toString()) ? undefined : this._subscriptions.resolveSubscribedSession(subscribedResource);
			if (subscribedSession?.toString() === sessionKey) {
				return true;
			}
		}
		return false;
	}

	private _hasPendingMessages(session: string): boolean {
		return this._stateManager.getSessionState(session)?.chats.some(chat => {
			const state = this._stateManager.getChatState(chat.resource);
			return !!state?.queuedMessages?.length || !!state?.steeringMessage;
		}) ?? false;
	}

	reconcile(): Promise<void> {
		return this._reconciler.queue(() => this._doReconcile());
	}

	isBeingDisposed(resource: URI | string): boolean {
		const session = this._resolveSession(typeof resource === 'string' ? URI.parse(resource) : resource);
		return !!session && this._sessionsBeingDisposed.has(session.toString());
	}

	async runDisposal<T>(resource: URI, task: () => Promise<T>): Promise<T> {
		const session = this._resolveSession(resource);
		if (!session) {
			throw new Error(`Cannot dispose a resource with no recorded session: ${resource.toString()}`);
		}
		const sessionKey = session.toString();
		this._sessionsBeingDisposed.set(sessionKey, (this._sessionsBeingDisposed.get(sessionKey) ?? 0) + 1);
		this._recency.delete(sessionKey);
		this._releaseRetries.deleteAndDispose(session);
		try {
			await this._releaseInFlight.get(sessionKey);
			this._releaseRetries.deleteAndDispose(session);
			try {
				return await task();
			} catch (error) {
				this.touch(session);
				throw error;
			}
		} finally {
			const remainingDisposals = (this._sessionsBeingDisposed.get(sessionKey) ?? 1) - 1;
			if (remainingDisposals > 0) {
				this._sessionsBeingDisposed.set(sessionKey, remainingDisposals);
			} else {
				this._sessionsBeingDisposed.delete(sessionKey);
			}
			void this.reconcile();
		}
	}

	async waitForRelease(resource: URI): Promise<void> {
		const session = this._getResidencySession(resource);
		if (session) {
			const sessionKey = session.toString();
			// Settles once the last move holding it ends, and then once the drop that follows does.
			await this._moveHolds.get(sessionKey)?.ended.p;
			await this._moveDrops.get(sessionKey);
			await this._releaseInFlight.get(sessionKey);
		}
	}

	/**
	 * Holds `session` while a chat move uses its data (C15): a move loads a session it needs that isn't loaded with its
	 * data only (`load`), which no client sees. Holds are counted and share the first one's load; when the last one is
	 * disposed the session is dropped, whatever its recency or subscribers, so opening it afterwards restores it in full.
	 * While held it doesn't count towards the residency limit and {@link waitForRelease} waits for it to be dropped.
	 * Returns `undefined` while the session is being dropped: wait for {@link waitForRelease} and try again.
	 */
	holdForMove(session: URI, load: () => Promise<void>): IAgentSessionMoveHold | undefined {
		const sessionKey = session.toString();
		if (this._moveDrops.has(sessionKey)) {
			return undefined;
		}
		let hold = this._moveHolds.get(sessionKey);
		if (!hold) {
			this._recency.delete(sessionKey);
			this._releaseRetries.deleteAndDispose(session);
			const created: IMoveHoldEntry = { count: 0, loaded: Promise.resolve(), ended: new DeferredPromise<void>() };
			this._moveHolds.set(sessionKey, created);
			created.loaded = load();
			// Awaited by each holder; a failure here is theirs to report.
			created.loaded.catch(() => { });
			hold = created;
		}
		const current = hold;
		current.count++;
		let disposed = false;
		return {
			loaded: current.loaded,
			dispose: () => {
				if (disposed) {
					return;
				}
				disposed = true;
				if (--current.count === 0 && this._moveHolds.get(sessionKey) === current) {
					this._moveHolds.delete(sessionKey);
					const drop = this._dropAfterMove(session, current.loaded);
					this._moveDrops.set(sessionKey, drop);
					current.ended.complete();
					void drop.finally(() => {
						if (this._moveDrops.get(sessionKey) === drop) {
							this._moveDrops.delete(sessionKey);
						}
					});
				}
			},
		};
	}

	/** Whether a chat move holds `resource`'s session ({@link holdForMove}): it is being loaded, used or dropped for the move. */
	isHeldForMove(resource: URI): boolean {
		const session = this._resolveSession(resource);
		return !!session && this._isHeldForMove(session.toString());
	}

	/** {@link isHeldForMove} for a session's own key, without resolving it. */
	isSessionHeldForMove(sessionKey: string): boolean {
		return this._isHeldForMove(sessionKey);
	}

	private _isHeldForMove(sessionKey: string): boolean {
		return this._moveHolds.has(sessionKey) || this._moveDrops.has(sessionKey);
	}

	private async _dropAfterMove(session: URI, loaded: Promise<void>): Promise<void> {
		const sessionKey = session.toString();
		await loaded.catch(() => { });
		await this._releaseInFlight.get(sessionKey);
		if (!this._stateManager.isDataOnlySession(sessionKey)) {
			// A whole-session move ended it, or its data never loaded.
			return;
		}
		try {
			await this._delegate.whenSessionDataIdle(session);
			await this._delegate.createRelease(session)?.release(this._delegate.getSessionChats(session));
		} catch (error) {
			this._logService.warn(`[AgentSessionResidency] Failed to release ${sessionKey} after a move; dropping it anyway`, error);
		} finally {
			// Always: a session loaded for a move only is never shown, so one left behind could never be opened again.
			if (this._stateManager.isDataOnlySession(sessionKey)) {
				try {
					this._delegate.evictSessionState(session, this._delegate.getSessionChats(session));
				} catch (error) {
					this._logService.error(error, `[AgentSessionResidency] Failed to drop ${sessionKey} after a move`);
				}
			}
		}
	}

	private _residentCount(): number {
		let count = 0;
		for (const [sessionKey] of this._recency) {
			if (this._stateManager.getSessionState(sessionKey)
				&& !this._isHeldForMove(sessionKey)
				&& !this._stateManager.isEphemeralSession(sessionKey)
				&& this._stateManager.isUnusedDraft(sessionKey) !== true) {
				count++;
			}
		}
		return count;
	}

	private _isReleaseRequired(sessionKey: string, expectedRecency: URI | undefined): boolean {
		if (isSessionStatusArchived(this._stateManager.getSessionState(sessionKey)?.status)) {
			return true;
		}
		return expectedRecency !== undefined
			&& this._recency.get(sessionKey) === expectedRecency
			&& (this._idleReleaseDue.has(sessionKey) || this._residentCount() > this._limit);
	}

	private _scheduleIdleRelease(sessionKey: string): void {
		if (this._idleReleaseTimers.has(sessionKey) || this._idleReleaseDue.has(sessionKey)) {
			return;
		}
		this._idleReleaseTimers.set(sessionKey, disposableTimeout(() => {
			this._idleReleaseTimers.deleteAndDispose(sessionKey);
			this._idleReleaseDue.add(sessionKey);
			void this.reconcile();
		}, this._idleReleaseMs));
	}

	private _cancelIdleRelease(sessionKey: string): void {
		this._idleReleaseTimers.deleteAndDispose(sessionKey);
		this._idleReleaseDue.delete(sessionKey);
	}

	private async _doReconcile(): Promise<void> {
		const stale: string[] = [];
		const residents: URI[] = [];
		for (const [sessionKey, session] of this._recency) {
			if (!this._stateManager.getSessionState(sessionKey)
				|| this._isHeldForMove(sessionKey)
				|| this._stateManager.isEphemeralSession(sessionKey)
				|| this._stateManager.isUnusedDraft(sessionKey) === true) {
				stale.push(sessionKey);
			} else {
				residents.push(session);
			}
		}
		for (const sessionKey of stale) {
			this._recency.delete(sessionKey);
		}

		const archived = new Map<string, URI>();
		for (const sessionKey of this._stateManager.getSessionUris()) {
			const session = URI.parse(sessionKey);
			if (!parseSubagentSessionUri(session)
				&& !this._isHeldForMove(sessionKey)
				&& isSessionStatusArchived(this._stateManager.getSessionState(sessionKey)?.status)) {
				archived.set(sessionKey, session);
			}
		}

		let residentCount = residents.length;
		const processed = new Set<string>();
		for (const session of residents) {
			const sessionKey = session.toString();
			if (this._hasResidencySubscribers(session) || this._stateManager.hasActiveTurn(sessionKey) || this._hasPendingMessages(sessionKey)) {
				this._cancelIdleRelease(sessionKey);
			} else if (this._idleReleaseDue.has(sessionKey)) {
				// A due release stays due after its provider lets go of the session: a failed release may already have.
				processed.add(sessionKey);
				if (await this._tryRelease(session, this._recency.get(sessionKey))) {
					residentCount--;
				}
			} else if (this._delegate.isHeldInUse(session)) {
				this._scheduleIdleRelease(sessionKey);
			} else {
				this._idleReleaseTimers.deleteAndDispose(sessionKey);
			}
		}
		for (const session of [...archived.values(), ...residents]) {
			const sessionKey = session.toString();
			if (processed.has(sessionKey)) {
				continue;
			}
			processed.add(sessionKey);
			if (!archived.has(sessionKey) && residentCount <= this._limit) {
				break;
			}
			const wasResident = this._recency.has(sessionKey);
			if (await this._tryRelease(session, this._recency.get(sessionKey)) && wasResident) {
				residentCount--;
			}
		}
		await this._releaseArchivedChats();
	}

	/** Tracks `chat` when it is an archived peer chat of a loaded session, whose runtime {@link _releaseArchivedChats} releases. */
	private _trackArchivedChat(chat: string): void {
		if (this._archivedChatSession(chat) !== undefined) {
			this._archivedChats.add(chat);
			void this.reconcile();
		}
	}

	private _spawningChat(chat: string): string | undefined {
		const origin = this._stateManager.getChatOrigin(chat);
		return origin?.kind === ChatOriginKind.Tool ? origin.chat : undefined;
	}

	private _forgetArchivedChat(chat: string): void {
		this._archivedChats.delete(chat);
		this._archivedChatsAwaitingRetry.delete(chat);
	}

	/**
	 * Releases the runtime of each peer chat archived while its session stays loaded, as an archived session's is:
	 * archiving removes the chat's folders, but its runtime, with its MCP servers and customization discovery, would
	 * otherwise keep running there for as long as the session's other chats are used. The release keeps the chat's state
	 * and durable data, so it resumes when it is unarchived and sent a message.
	 */
	private async _releaseArchivedChats(): Promise<void> {
		for (const chatKey of [...this._archivedChats]) {
			const sessionKey = this._archivedChatSession(chatKey);
			if (sessionKey === undefined) {
				// Unarchived, or its session was released or removed together with its chats.
				this._forgetArchivedChat(chatKey);
			} else if (this._archivedChatsAwaitingRetry.has(chatKey)) {
				continue;
			} else if (!this._canReleaseArchivedChat(sessionKey)) {
				this._recheckArchivedChats(sessionKey);
			} else {
				await this._releaseArchivedChat(URI.parse(sessionKey), URI.parse(chatKey));
			}
		}
	}

	private async _releaseArchivedChat(session: URI, chat: URI): Promise<void> {
		const sessionKey = session.toString();
		const chatKey = chat.toString();
		const canContinue = latchVeto(() => this._archivedChatSession(chatKey) === sessionKey && this._canReleaseArchivedChat(sessionKey));
		try {
			const release = this._delegate.createChatRelease(session, chat);
			if (!release) {
				// Its provider releases it with its session.
				this._forgetArchivedChat(chatKey);
				return;
			}
			if (canContinue() && !await release.canRelease([chat])) {
				// Its provider keeps it for now, for example for a shell or subagent still running.
				this._scheduleArchivedChatRetry(chatKey);
				return;
			}
			if (canContinue()) {
				await release.release([chat], canContinue);
			}
			if (canContinue()) {
				this._forgetArchivedChat(chatKey);
			} else {
				this._recheckArchivedChats(sessionKey);
			}
		} catch (error) {
			this._logService.error(error, `[AgentSessionResidency] Failed to release archived chat ${chatKey}`);
			this._scheduleArchivedChatRetry(chatKey);
		}
	}

	/** The loaded session of `chat` while it is an archived chat other than its session's default chat. */
	private _archivedChatSession(chat: string): string | undefined {
		const sessionKey = this._resolveSession(URI.parse(chat))?.toString();
		const state = sessionKey !== undefined ? this._stateManager.getSessionState(sessionKey) : undefined;
		if (sessionKey === undefined || !state || this._chatOwnership.isDefaultChat(sessionKey, chat)) {
			return undefined;
		}
		const status = this._stateManager.getChatState(chat)?.status ?? state.chats.find(candidate => candidate.resource === chat)?.status;
		return isSessionStatusArchived(status) ? sessionKey : undefined;
	}

	/**
	 * Whether the session of an archived chat is as idle as a session must be to be released: none of its chats, such as
	 * subagents the archived chat started, runs a turn or has pending messages. Subscribers, recency and Agent Merge holds
	 * keep a whole session loaded, not the runtime of one of its archived chats, whose state stays loaded with its session.
	 * The session becoming idle reconciles again.
	 */
	private _canReleaseArchivedChat(sessionKey: string): boolean {
		return !this._store.isDisposed
			&& !this._isHeldForMove(sessionKey)
			&& !this._sessionsBeingDisposed.has(sessionKey)
			&& !this._releaseInFlight.has(sessionKey)
			&& !this._delegate.isReleaseBlocked(URI.parse(sessionKey))
			&& !this._stateManager.hasActiveTurn(sessionKey)
			&& !this._hasPendingMessages(sessionKey);
	}

	/**
	 * Checks the archived chats of a session again once what keeps it from releasing them ends. The end of its turns and
	 * pending messages reconciles; anything else, such as a restore in progress, is checked after {@link _releaseRetryMs}.
	 */
	private _recheckArchivedChats(sessionKey: string): void {
		if (!this._stateManager.hasActiveTurn(sessionKey) && !this._hasPendingMessages(sessionKey)) {
			this._scheduleArchivedChatRetry();
		}
	}

	/**
	 * Reconciles archived chats again after {@link _releaseRetryMs}, once for all of them. A chat its provider refused or
	 * failed to release (`refused`) is not tried again before then.
	 */
	private _scheduleArchivedChatRetry(refused?: string): void {
		if (this._store.isDisposed) {
			return;
		}
		if (refused !== undefined && this._archivedChats.has(refused)) {
			this._archivedChatsAwaitingRetry.add(refused);
		}
		this._archivedChatRetry.value ??= disposableTimeout(() => {
			this._archivedChatRetry.clear();
			this._archivedChatsAwaitingRetry.clear();
			void this.reconcile();
		}, this._releaseRetryMs);
	}

	private async _tryRelease(resource: URI, expectedRecency: URI | undefined): Promise<boolean> {
		const session = this._resolveSession(resource);
		if (!session) {
			return false;
		}
		const sessionKey = session.toString();
		if (!this._isReleaseRequired(sessionKey, expectedRecency)
			|| this._isHeldForMove(sessionKey)
			|| this._sessionsBeingDisposed.has(sessionKey)
			|| this._releaseRetries.has(session)
			|| this._hasResidencySubscribers(session)
			|| this._delegate.isReleaseBlocked(session)
			|| this._stateManager.hasActiveTurn(sessionKey)
			|| this._hasPendingMessages(sessionKey)
			|| this._options.holdsSession(sessionKey)) {
			return false;
		}
		const releaseInFlight = this._releaseInFlight.get(sessionKey);
		if (releaseInFlight) {
			return releaseInFlight;
		}
		const trackedRelease = this._release(session, expectedRecency);
		this._releaseInFlight.set(sessionKey, trackedRelease);
		try {
			return await trackedRelease;
		} finally {
			if (this._releaseInFlight.get(sessionKey) === trackedRelease) {
				this._releaseInFlight.delete(sessionKey);
			}
		}
	}

	private async _release(session: URI, expectedRecency: URI | undefined): Promise<boolean> {
		const sessionKey = session.toString();
		try {
			await this._delegate.whenSessionDataIdle(session);
			if (!this._canContinueRelease(sessionKey, expectedRecency)) {
				return false;
			}

			const release = this._delegate.createRelease(session);
			if (!release) {
				return false;
			}
			let chats = this._delegate.getSessionChats(session);
			while (true) {
				if (!await release.canRelease(chats)) {
					this._scheduleRetryIfNeeded(session, expectedRecency);
					return false;
				}
				const currentChats = this._delegate.getSessionChats(session);
				if (currentChats.length === chats.length && currentChats.every((chat, index) => chat.toString() === chats[index].toString())) {
					break;
				}
				chats = currentChats;
			}

			if (!this._stateManager.getSessionState(sessionKey) || !this._canContinueRelease(sessionKey, expectedRecency)) {
				return false;
			}
			const canContinue = latchVeto(() => this._canContinueRelease(sessionKey, expectedRecency));
			await release.release(chats, canContinue);
			if (!canContinue()) {
				return false;
			}
			this._delegate.evictSessionState(session, chats);
			return true;
		} catch (error) {
			this._logService.error(error, `[AgentSessionResidency] Failed to release session ${sessionKey}`);
			this._scheduleRetryIfNeeded(session, expectedRecency);
			return false;
		}
	}

	private _canContinueRelease(sessionKey: string, expectedRecency: URI | undefined): boolean {
		return !this._store.isDisposed
			&& this._isReleaseRequired(sessionKey, expectedRecency)
			&& !this._isHeldForMove(sessionKey)
			&& !this._sessionsBeingDisposed.has(sessionKey)
			&& !this._hasResidencySubscribers(URI.parse(sessionKey))
			&& !this._delegate.isReleaseBlocked(URI.parse(sessionKey))
			&& !this._stateManager.hasActiveTurn(sessionKey)
			&& !this._hasPendingMessages(sessionKey)
			&& !this._options.holdsSession(sessionKey);
	}

	private _scheduleRetryIfNeeded(session: URI, expectedRecency: URI | undefined): void {
		const sessionKey = session.toString();
		if (this._store.isDisposed
			|| !this._isReleaseRequired(sessionKey, expectedRecency)
			|| this._sessionsBeingDisposed.has(sessionKey)
			|| this._hasResidencySubscribers(session)) {
			return;
		}
		this._releaseRetries.set(session, disposableTimeout(() => {
			this._releaseRetries.deleteAndDispose(session);
			void this.reconcile();
		}, this._releaseRetryMs));
	}
}
