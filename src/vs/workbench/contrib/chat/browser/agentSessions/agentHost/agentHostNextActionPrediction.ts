/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { equals } from '../../../../../../base/common/objects.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { agentHostNextActionPredictionStateValidator, isNextActionInteractionReason, nextActionPredictionChannel, NextActionPredictionActionType, nextActionPredictionSuggestionRequestSettledValidator, supportsAgentHostNextActionPrediction, supportsRequestedNextActionSuggestions, type IAgentHostNextActionPredictionChatPresence, type IAgentHostNextActionPredictionReport, type IAgentHostNextActionPredictionSnapshot, type IAgentHostNextActionPredictionSuggestOutcome, type IAgentHostNextActionSuggestion } from '../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentHostConnectionChannelSubscription } from '../../../../../../platform/agentHost/common/agentHostConnectionChannel.js';
import { NotificationType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { SessionStatus, type SessionSummary } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { withNextActionSuggestion, type INextActionSuggestionTake } from '../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { ChatAIDisabledSettingId } from '../../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { IChatSuggestedRequestService, IChatInputSuggestionService, IChatSessionAttentionService, type IChatSuggestedRequest, type IChatSuggestedRequestResolution, type IChatInputSuggestion, type IChatInputSuggestionEvent, type IChatInputSuggestionQuestionAnswer, NextActionPredictionEnabledSettingId, NextActionPredictionNotificationsSettingId } from '../../../common/sessionObserver/chatSessionObserver.js';
import { ChatSessionObserver } from '../../sessionObserver/chatSessionObserver.js';

const PRESENCE_DEBOUNCE_MS = 50;
/** The steer this client last notified of, by chat session, kept across reloads and resumes so it never notifies of one twice. */
const NOTIFIED_STEERS_KEY = 'chat.nextActionPrediction.notifiedSteers';
const SUBMISSION_ATTRIBUTION_MS = 10_000;

const norm = (s: string) => s.replace(/\s+/g, ' ').trimStart().toLowerCase();

/** Next Action Prediction runs only in the windows that ship its setting: VS Code and the Agents window, not the phone's. */
export function shipsAgentHostNextActionPrediction(): boolean {
	return !!Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfigurationProperties()[NextActionPredictionEnabledSettingId];
}

export function toInputSuggestion(s: IAgentHostNextActionSuggestion): IChatInputSuggestion {
	if (!s.answers) {
		return { id: s.id, text: s.text, ...(s.taken ? { taken: true } : {}) };
	}
	const { request, requestId, fields, questionIds } = s.answers;
	const one = (f: typeof fields[number] | undefined): IChatInputSuggestionQuestionAnswer => ({
		...(f?.selectedOptions?.length ? { selectedOptions: [...f.selectedOptions] } : {}),
		...(f?.text ? { freeform: f.text } : {}),
	});
	if (request === 'exit_plan_mode') {
		// The runtime decides with words of its own; an approval runs the plan, so `exit_only`, which doesn't, gives way to `interactive`.
		const picked = fields[0]?.selectedOptions ?? [];
		const decision = picked.some(o => o.toLowerCase() === 'approve') ? 'approve' : picked.some(o => o.toLowerCase() === 'request changes') ? 'reject' : undefined;
		const labels = picked.filter(o => !['approve', 'request changes'].includes(o.toLowerCase()));
		return {
			id: s.id, answer: {
				reviewId: requestId,
				...one({ ...fields[0], selectedOptions: labels }),
				...(decision ? { decision } : {}),
				...(decision === 'approve' ? { approveInstead: { exit_only: 'interactive' } } : {}),
			},
		};
	}
	if (fields.length === 1 && !fields[0].field) {
		return { id: s.id, answer: { questionId: requestId, ...one(fields[0]) } };
	}
	// The agent host names each question after its schema field, in the carousel's order.
	const byField = new Map(fields.map(f => [f.field, f]));
	const order = questionIds ?? fields.map(f => f.field);
	return { id: s.id, answer: { questionId: requestId, questions: order.map(name => one(byField.get(name))) } };
}

export function toSuggestedRequest(s: IAgentHostNextActionSuggestion, session: URI): IChatSuggestedRequest {
	return {
		id: s.id,
		session,
		text: s.text,
		label: localize('nap.draft.label', "Suggested"),
		requestMetadata: withNextActionSuggestion(undefined, { id: s.id }),
		...(s.externalInstruction ? { warning: localize('nap.draft.external', "Relays someone else's instruction: check it before sending") } : {}),
		createdAt: Date.now(),
	};
}

export function reportForSuggestedRequestResolution(resolution: Pick<IChatSuggestedRequestResolution, 'draft' | 'outcome' | 'reason'>): IAgentHostNextActionPredictionReport | undefined {
	return resolution.outcome === 'discarded'
		? { suggestionId: resolution.draft.id, action: 'dismissed', ...(isNextActionInteractionReason(resolution.reason) ? { reason: resolution.reason } : {}) }
		: undefined;
}

class ChatEntry {
	epoch = -1;
	revision = -1;
	suggestions: readonly IAgentHostNextActionSuggestion[] = [];
	served = false;
	servedResource: URI | undefined;
	notifier: string | undefined;
	/** What the input-suggestion service holds of the reply, so a republish with new request ids sets it again. */
	replyKey: string | undefined;
	replyId: string | undefined;
	steerId: string | undefined;
	constructor(readonly chat: string, readonly session: string, readonly key: string) { }

	/** Workbench draft IDs are window-wide; only the original suggestion ID goes back on the wire. */
	localId(id: string): string {
		return `${this.key}:${id}`;
	}

	suggestionId(localId: string): string | undefined {
		return localId.startsWith(`${this.key}:`) ? localId.slice(this.key.length + 1) : undefined;
	}

	/** A channel delivers the host's publishes in order, so the latest always wins. */
	accept(snapshot: IAgentHostNextActionPredictionSnapshot): boolean {
		const changed = snapshot.served !== this.served || snapshot.epoch !== this.epoch || snapshot.revision !== this.revision || !equals(snapshot.suggestions, this.suggestions);
		this.served = snapshot.served;
		this.notifier = snapshot.notifier;
		this.epoch = snapshot.epoch;
		this.revision = snapshot.revision;
		this.suggestions = snapshot.suggestions;
		return changed;
	}

	get reply() { return this.suggestions.find(s => s.kind === 'reply' && !s.applied); }
	get steer() { return this.suggestions.find(s => s.kind === 'steer' && !s.applied); }
}

/** A chat's `x-vscode-nap:` channel on the host that serves the chat. */
interface IChatChannel {
	readonly chat: string;
	readonly subscription: IAgentHostConnectionChannelSubscription;
	/** What the window last sent of what it shows of the chat, until the host forgets it. */
	presenceKey: string | undefined;
	/** The window's requests for a suggestion, by id, until the host settles them. */
	readonly requests: Map<string, (outcome: IAgentHostNextActionPredictionSuggestOutcome) => void>;
	dispose(): void;
}

/** What the window knows of a session's turns from the host's session list. */
type SessionRun = Partial<Pick<SessionSummary, 'status' | 'defaultChat'>> & { chats?: readonly { readonly resource: string; readonly status?: SessionStatus }[] };

function isRunning(status: SessionStatus | undefined): boolean {
	return status !== undefined && (status & SessionStatus.InProgress) !== 0;
}

/** The chats of a session with a live turn, the only ones that can have a steer. */
function runningChats(run: SessionRun): readonly string[] {
	if (run.chats?.some(chat => chat.status !== undefined)) {
		return run.chats.filter(chat => isRunning(chat.status)).map(chat => chat.resource);
	}
	return isRunning(run.status) && run.defaultChat ? [run.defaultChat] : [];
}

function sessionRun(summary: Pick<Partial<SessionSummary>, 'status' | 'defaultChat' | 'chats'>): SessionRun {
	return {
		...(summary.status !== undefined ? { status: summary.status } : {}),
		...(summary.defaultChat ? { defaultChat: summary.defaultChat } : {}),
		...(summary.chats ? { chats: summary.chats.map(({ resource, status }) => ({ resource, status })) } : {}),
	};
}

interface ISubmission {
	readonly entry: ChatEntry;
	readonly resource: URI;
	readonly text: string;
	readonly take: INextActionSuggestionTake;
	readonly at: number;
}

/** Next Action Prediction for the chats of one agent host connection, owned by its Copilot session handler. */
export class AgentHostNextActionPrediction extends Disposable {
	/** Draft IDs are window-wide, and another host can have the same chat URIs. */
	private readonly _id = generateUuid();
	/** By chat. */
	private readonly _entries = new Map<string, ChatEntry>();
	/** The chat each session resource shows. */
	private readonly _shown = new ResourceMap<{ readonly chat: string }>();
	private readonly _reported = new Set<string>();
	/** `shown` reports of suggestions that came while the window was in the background, until the user returns to it. */
	private readonly _unseen = new Map<string, { readonly entry: ChatEntry; readonly report: IAgentHostNextActionPredictionReport }>();
	private readonly _submissions: ISubmission[] = [];
	/** Each chat's channel, by chat: while the window shows the chat or it runs. */
	private readonly _channels = this._register(new DisposableMap<string, IChatChannel>());
	/** What each session runs, while the host has channels. */
	private _runs: Map<string, SessionRun> | undefined;
	private readonly _presenceScheduler = this._register(new RunOnceScheduler(() => this._sendPresence(), PRESENCE_DEBOUNCE_MS));
	private readonly _observer: ChatSessionObserver;

	constructor(
		private readonly _connection: IAgentConnection,
		@IChatInputSuggestionService private readonly _suggestions: IChatInputSuggestionService,
		@IChatSuggestedRequestService private readonly _drafts: IChatSuggestedRequestService,
		@IChatSessionAttentionService private readonly _attention: IChatSessionAttentionService,
		@IHostService private readonly _hostService: IHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@IStorageService private readonly _storage: IStorageService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
	) {
		super();
		this._observer = this._register(this._instantiationService.createInstance(ChatSessionObserver));
		this._watchConnection();

		this._register(this._suggestions.onDidChangeSuggestionState(e => this._onSuggestionState(e)));
		this._register(this._suggestions.onDidSubmitRequest(s => {
			const entry = this._entryForResource(s.session);
			if (!entry) {
				return;
			}
			const fromSuggestion = s.fromSuggestion ? entry.suggestionId(s.fromSuggestion.id) : undefined;
			const reply = fromSuggestion ? entry.suggestions.find(x => x.id === fromSuggestion) : undefined;
			if (s.kind === 'answer' || s.kind === 'planDecision') {
				// One the runtime withdrew after its surface showed it is no longer here: its surface matched it to the request.
				const answers = reply?.answers;
				if (fromSuggestion !== undefined && s.requestId !== undefined && (!reply || (answers?.requestId === s.requestId && (answers.request === 'exit_plan_mode') === (s.kind === 'planDecision')))) {
					// Before the answer completes the request (`chat/inputCompleted`), so the host links the two. Exactly the
					// suggestion's words, untaken, only apply it.
					if (!s.fromSuggestion?.identical) {
						this._report(entry, { suggestionId: fromSuggestion, action: 'accepted' });
					}
					this._report(entry, { suggestionId: fromSuggestion, action: 'applied', requestId: s.requestId }, true);
				}
				return;
			}
			const id = !reply?.answers ? fromSuggestion : undefined;
			if (id) {
				this._submissions.push({ entry, resource: s.session, text: s.text, take: { id, ...(s.fromSuggestion?.identical ? { identical: true } : {}) }, at: Date.now() });
			}
		}));
		this._register(this._drafts.onDidChangeSuggestedRequestState(({ draft, state }) => {
			const entry = this._entryForResource(draft.session);
			const suggestionId = entry?.suggestionId(draft.id);
			if (entry && suggestionId !== undefined) {
				this._report(entry, { suggestionId, action: state === 'editing' ? 'accepted' : 'shown' });
			}
			// Another connection's helper marks the sessions it serves.
			if (entry && state === 'editing') {
				this._updateMark(draft.session);
			}
		}));
		this._register(this._drafts.onDidResolveSuggestedRequest(resolution => {
			const entry = this._entryForResource(resolution.draft.session);
			const report = entry && reportForSuggestedRequestResolution(resolution);
			const suggestionId = entry?.suggestionId(resolution.draft.id);
			if (entry && report && suggestionId !== undefined) {
				this._report(entry, { ...report, suggestionId }, true);
			}
			if (entry) {
				this._updateMark(resolution.draft.session);
			}
		}));
		this._register(this._observer.onDidChangeActiveSessions(() => this._presenceScheduler.schedule()));
		this._register(this._suggestions.onDidChangeFocusedAnswer(() => this._presenceScheduler.schedule()));
		this._register(this._hostService.onDidChangeFocus(focused => {
			const unseen = focused ? [...this._unseen.values()] : [];
			if (focused) {
				this._unseen.clear();
			}
			for (const { entry, report } of unseen) {
				if (this._entries.get(entry.chat) === entry && entry.suggestions.some(s => s.id === report.suggestionId && !s.applied)) {
					this._report(entry, report);
				}
			}
			this._presenceScheduler.schedule();
		}));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			const aiChanged = e.affectsConfiguration(ChatAIDisabledSettingId);
			if (aiChanged || e.affectsConfiguration(NextActionPredictionEnabledSettingId)) {
				if (aiChanged && !this._aiFeaturesEnabled()) {
					this._presenceScheduler.cancel();
					this._submissions.length = 0;
					this._attention.clear();
				}
				for (const entry of this._entries.values()) {
					const resource = this._resourceFor(entry);
					this._updateServed(entry, resource);
					if (aiChanged && resource) {
						this._render(entry, resource);
						const editing = this._drafts.editingSuggestedRequest(resource);
						if (!this._aiFeaturesEnabled() && editing && entry.suggestionId(editing.id) !== undefined) {
							this._drafts.resolveSuggestedRequest(editing.id, 'expired', { reason: 'withdrawn' });
						}
					}
				}
				this._sendPresence();
				if (this._runs) {
					this._listRuns(this._runs);
				}
				this._syncChannels();
			}
		}));
	}

	/** Shows `chat` in `resource`, until the result is disposed or the resource shows another chat. */
	bind(resource: URI, chat: string): IDisposable {
		const current = this._shown.get(resource);
		const changed = current?.chat !== chat;
		if (changed) {
			if (current) {
				this._unbind(resource, current.chat);
			}
			const previous = this._resourceOf(chat);
			if (previous) {
				this._unbind(previous, chat);
			}
		}
		const binding = { chat };
		this._shown.set(resource, binding);
		if (changed) {
			this._syncChannels();
			// Opening a chat can make an unchanged, previously unbound suggestion visible.
			const entry = this._entries.get(chat);
			if (entry) {
				this._updateServed(entry, resource);
				this._render(entry, resource);
				this._presenceScheduler.schedule();
			}
		}
		return toDisposable(() => {
			if (this._shown.get(resource) === binding) {
				this._unbind(resource, chat);
			}
		});
	}

	private _unbind(resource: URI, chat: string): void {
		this._shown.delete(resource);
		const entry = this._entries.get(chat);
		if (entry) {
			this._render(entry, resource);
			const draft = this._drafts.editingSuggestedRequest(resource);
			if (draft && entry.suggestionId(draft.id) !== undefined) {
				this._drafts.resolveSuggestedRequest(draft.id, 'expired', { reason: 'withdrawn' });
			}
			entry.servedResource = undefined;
			this._sendPresence();
		}
		this._syncChannels();
	}

	private _resourceOf(chat: string): URI | undefined {
		for (const [resource, shown] of this._shown) {
			if (shown.chat === chat) {
				return resource;
			}
		}
		return undefined;
	}

	/** Whether the host takes this window's data for the chat `resource` shows. */
	isServed(resource: URI): boolean {
		return [...this._entries.values()].some(entry => isEqual(entry.servedResource, resource));
	}

	private _supports(): boolean {
		const connection = this._connection;
		return !!connection.subscribeConnectionChannel && connection.connectionAvailable?.get() !== false && supportsAgentHostNextActionPrediction(connection.initializeResult.get());
	}

	private _enabled(): boolean {
		return this._aiFeaturesEnabled() && this._configurationService.getValue<boolean>(NextActionPredictionEnabledSettingId) === true;
	}

	private _aiFeaturesEnabled(): boolean {
		return this._configurationService.getValue<boolean>(ChatAIDisabledSettingId) !== true;
	}

	private _takesClientData(entry: ChatEntry): boolean {
		return this._aiFeaturesEnabled() && this._supports() && entry.served && this._configurationService.getValue<boolean>(NextActionPredictionEnabledSettingId) === true;
	}

	private _updateServed(entry: ChatEntry, resource: URI | undefined): void {
		entry.servedResource = resource && this._takesClientData(entry) ? resource : undefined;
	}

	private _watchConnection(): void {
		const connection = this._connection;
		if (!connection.subscribeConnectionChannel) {
			return;
		}
		const runs = new Map<string, SessionRun>();
		this._register(connection.onDidNotification(notification => {
			switch (notification.type) {
				case NotificationType.SessionAdded:
					runs.set(notification.summary.resource, sessionRun(notification.summary));
					break;
				case NotificationType.SessionSummaryChanged:
					runs.set(notification.session, { ...runs.get(notification.session), ...sessionRun(notification.changes) });
					break;
				case NotificationType.SessionRemoved:
					runs.delete(notification.session);
					break;
				default:
					return;
			}
			this._syncChannels();
		}));
		// The host closes the channels when the connection drops, and the protocol client subscribes again.
		this._register(autorun(reader => {
			if (connection.connectionAvailable?.read(reader) === false) {
				for (const entry of this._entries.values()) {
					entry.served = false;
					this._updateServed(entry, undefined);
				}
			}
		}));
		// The protocol client keeps each channel across reconnects and host restarts: a handshake only tells whether the
		// host has channels at all, and what runs there now.
		this._register(autorun(reader => {
			const supported = supportsAgentHostNextActionPrediction(connection.initializeResult.read(reader));
			if (!supported) {
				// Without its runs, syncing closes every channel of the connection.
				this._runs = undefined;
				runs.clear();
			} else {
				this._runs = runs;
				this._listRuns(runs);
			}
			this._syncChannels();
		}));
	}

	/** What the host runs when the window starts watching it: sessions that run before then can have steers too. */
	private _listRuns(runs: Map<string, SessionRun>): void {
		if (!this._enabled()) {
			return;
		}
		this._connection.listSessions().then(sessions => {
			if (this._runs !== runs) {
				return;
			}
			// What runs there now, also on a host that restarted: a run that ended there is gone.
			runs.clear();
			for (const session of sessions) {
				const chats = session.chats?.map(chat => ({ resource: chat.chat.toString(), status: chat.status }));
				const defaultChat = session.chats?.find(chat => chat.kind === 'default')?.chat.toString();
				runs.set(session.session.toString(), { ...(session.status !== undefined ? { status: session.status } : {}), ...(defaultChat ? { defaultChat } : {}), ...(chats ? { chats } : {}) });
			}
			this._syncChannels();
		}, error => this._logService.trace('[NAP] listing sessions failed', error));
	}

	/**
	 * Subscribes to the chats the window shows, and with Next Action Prediction on, to those that run on the host too,
	 * for their steers. Unsubscribes from all others.
	 */
	private _syncChannels(): void {
		const runs = this._runs;
		const wanted = new Set<string>();
		if (runs) {
			for (const { chat } of this._shown.values()) {
				wanted.add(chat);
			}
			for (const run of this._enabled() ? runs.values() : []) {
				runningChats(run).forEach(chat => wanted.add(chat));
			}
		}
		for (const [chat, channel] of [...this._channels]) {
			if (!wanted.has(chat)) {
				this._channels.deleteAndDispose(chat);
				this._forget(channel.chat);
			}
		}
		for (const chat of wanted) {
			if (!this._channels.has(chat)) {
				this._openChannel(chat);
			}
		}
	}

	private _openChannel(chat: string): void {
		const subscription = this._connection.subscribeConnectionChannel!(nextActionPredictionChannel(chat));
		const store = new DisposableStore();
		store.add(subscription);
		const channel: IChatChannel = { chat, subscription, presenceKey: undefined, requests: new Map(), dispose: () => store.dispose() };
		this._channels.set(chat, channel);
		const settle = (id: string, outcome: IAgentHostNextActionPredictionSuggestOutcome) => {
			channel.requests.get(id)?.(outcome);
			channel.requests.delete(id);
		};
		const cancelRequests = () => [...channel.requests.keys()].forEach(id => settle(id, { reason: 'cancelled' }));
		store.add(toDisposable(cancelRequests));
		// Each snapshot starts afresh: the host forgot what the window sent before.
		store.add(subscription.onDidSnapshot(state => {
			channel.presenceKey = undefined;
			cancelRequests();
			this._onState(channel, state, 'list');
			this._presenceScheduler.schedule();
		}));
		store.add(subscription.onDidAction(action => {
			if (action.type === NextActionPredictionActionType.SuggestionsChanged) {
				this._onState(channel, action, 'push');
			} else if (action.type === NextActionPredictionActionType.SuggestionRequestSettled) {
				const { content } = nextActionPredictionSuggestionRequestSettledValidator.validate(action);
				if (content) {
					const { type: _type, id, ...outcome } = content;
					settle(id, outcome);
				}
			}
		}));
	}

	/** Asks the host for a suggestion for the chat `resource` shows, now: what came of it once the host settled it. */
	suggest(resource: URI): Promise<IAgentHostNextActionPredictionSuggestOutcome> | undefined {
		const chat = this._shown.get(resource)?.chat;
		const channel = chat !== undefined && this._entries.has(chat) ? this._channels.get(chat) : undefined;
		if (!channel || !this._aiFeaturesEnabled() || !supportsRequestedNextActionSuggestions(this._connection.initializeResult.get())) {
			return undefined;
		}
		// The host sends an input's text to the runtime only while it knows the input focused: what the user just focused goes first.
		this._presenceScheduler.flush();
		const id = generateUuid();
		return new Promise(resolve => {
			channel.requests.set(id, resolve);
			channel.subscription.dispatch({ type: NextActionPredictionActionType.SuggestionRequested, id });
		});
	}

	/** Shows the suggestion `id` the user asked for in the chat `resource` shows: whether it can show. */
	showRequested(resource: URI, id: string): boolean {
		const entry = this._entryForResource(resource);
		const reply = entry?.reply;
		return !entry || reply?.id !== id || !!reply.answers || this._suggestions.showRequested(resource, entry.localId(id));
	}

	private _onState(channel: IChatChannel, value: unknown, source: 'push' | 'list'): void {
		const { content, error } = agentHostNextActionPredictionStateValidator.validate(value);
		const session = content?.session ?? this._entries.get(channel.chat)?.session;
		if (!content || session === undefined) {
			if (error) {
				this._logService.warn(`[Next Action Prediction] invalid suggestions for ${channel.chat}: ${error.message}`);
			}
			return;
		}
		this._onSnapshot({ ...content, session, chat: channel.chat }, source);
	}

	private _forget(chat: string): void {
		const entry = this._entries.get(chat);
		if (!entry) {
			return;
		}
		const resource = this._resourceFor(entry);
		entry.suggestions = [];
		entry.served = false;
		this._updateServed(entry, undefined);
		if (resource) {
			this._render(entry, resource);
		}
		this._entries.delete(chat);
		this._sendPresence();
	}

	private _entryForResource(resource: URI): ChatEntry | undefined {
		const shown = this._shown.get(resource);
		if (shown) {
			return this._entries.get(shown.chat);
		}
		for (const entry of this._entries.values()) {
			if (!this._resourceOf(entry.chat) && isEqual(this._resourceFor(entry), resource)) {
				return entry;
			}
		}
		return undefined;
	}

	private _resourceFor(entry: ChatEntry): URI | undefined {
		const bound = this._resourceOf(entry.chat);
		if (bound) {
			return bound;
		}
		const service = this._connectionsService;
		const owner = service.connections.find(info => info.connection === this._connection);
		if (!owner) {
			return undefined;
		}
		const session = URI.parse(entry.session);
		const resource = service.findSessionResource(session, owner.authority);
		const resolved = resource && service.resolveSessionResource(resource);
		return resource && resolved?.connection === this._connection && isEqual(resolved.backendSession, session) && !this._shown.has(resource) ? resource : undefined;
	}

	private _onSnapshot(snapshot: IAgentHostNextActionPredictionSnapshot, source: 'push' | 'list'): void {
		let entry = this._entries.get(snapshot.chat);
		if (!entry) {
			entry = new ChatEntry(snapshot.chat, snapshot.session, JSON.stringify([this._id, snapshot.chat]));
			this._entries.set(snapshot.chat, entry);
		}
		const tookClientData = this._takesClientData(entry);
		const [epoch, revision] = [entry.epoch, entry.revision];
		const changed = entry.accept(snapshot);
		const resource = this._resourceFor(entry);
		this._updateServed(entry, resource);
		if (resource && source === 'push' && (entry.epoch !== epoch || entry.revision !== revision) && !entry.steer) {
			this._setNotifiedSteer(resource, undefined);
		}
		if (!resource || !changed) {
			return;
		}
		this._render(entry, resource);
		if (!this._takesClientData(entry) && tookClientData) {
			this._sendPresence();
		} else {
			this._presenceScheduler.schedule();
		}
	}

	private _render(entry: ChatEntry, resource: URI): void {
		const bound = this._aiFeaturesEnabled() && !!this._resourceOf(entry.chat);
		const reply = bound ? entry.reply : undefined;
		// A chat the window doesn't show has a channel only while it runs: its steer marks the session and notifies.
		const steer = this._aiFeaturesEnabled() ? entry.steer : undefined;

		const replySuggestion = reply && { ...toInputSuggestion(reply), id: entry.localId(reply.id) };
		const replyKey = replySuggestion && JSON.stringify(replySuggestion);
		if (reply && replySuggestion && (reply.id !== entry.replyId || replyKey !== entry.replyKey)) {
			entry.replyId = reply.id;
			entry.replyKey = replyKey;
			this._suggestions.setSuggestion(resource, replySuggestion);
		} else if (!reply && entry.replyId) {
			const current = this._suggestions.getSuggestion(resource);
			if (current?.id === entry.localId(entry.replyId)) {
				this._suggestions.setSuggestion(resource, undefined);
			}
			entry.replyId = undefined;
			entry.replyKey = undefined;
		}

		if (steer && steer.id !== entry.steerId) {
			this._drafts.setSuggestedRequest({ ...toSuggestedRequest(steer, resource), id: entry.localId(steer.id) });
			entry.steerId = steer.id;
		} else if (!steer && entry.steerId) {
			const id = entry.localId(entry.steerId);
			entry.steerId = undefined;
			// One the user took to edit here stays theirs, with its id, until they send or clear it.
			if (this._drafts.editingSuggestedRequest(resource)?.id !== id && this._drafts.getSuggestedRequest(id)) {
				this._drafts.resolveSuggestedRequest(id, 'expired', { reason: 'withdrawn' });
			}
		}
		this._updateMark(resource);

		// One notification per unapplied steer, the first time this client sees it, from the window that speaks for the chat.
		if (steer && (!entry.notifier || entry.notifier === this._connection.clientId) && this._notifiedSteers()[resource.toString()] !== steer.id) {
			this._setNotifiedSteer(resource, steer.id);
			void this._notify(resource, steer);
		}
	}

	private _notifiedSteers(): Record<string, string> {
		try {
			return JSON.parse(this._storage.get(NOTIFIED_STEERS_KEY, StorageScope.APPLICATION, '{}'));
		} catch {
			return {};
		}
	}

	private _setNotifiedSteer(resource: URI, id: string | undefined): void {
		const notified = this._notifiedSteers();
		const key = resource.toString();
		if (notified[key] === id) {
			return;
		}
		if (id) {
			notified[key] = id;
		} else {
			delete notified[key];
		}
		this._storage.store(NOTIFIED_STEERS_KEY, JSON.stringify(notified), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private _updateMark(resource: URI): void {
		const entry = this._entryForResource(resource);
		const steer = entry?.steer;
		const waiting = entry && steer && this._drafts.getSuggestedRequest(entry.localId(steer.id)) ? steer.text : undefined;
		this._attention.setAttention(resource, waiting ? { icon: Codicon.commentDraft, tooltip: waiting } : undefined);
	}

	private async _notify(resource: URI, steer: IAgentHostNextActionSuggestion): Promise<void> {
		if (!this._aiFeaturesEnabled() || this._configurationService.getValue<boolean>(NextActionPredictionNotificationsSettingId) === false
			|| this._observer.activeSessions.some(a => isEqual(a.resource, resource) && a.windowFocused)) {
			return;
		}
		try {
			await this._attention.notify(resource, { body: steer.text });
		} catch (error) {
			this._logService.warn('[Next Action Prediction] steer notification failed', error);
		}
	}

	private _onSuggestionState(e: IChatInputSuggestionEvent): void {
		const entry = this._entryForResource(e.session);
		const id = entry?.suggestionId(e.id);
		if (!entry || id === undefined) {
			return;
		}
		this._report(entry, e.state === 'rejected' ? { suggestionId: id, action: 'dismissed', reason: 'escape' } : { suggestionId: id, action: e.state });
	}

	private _report(entry: ChatEntry, report: IAgentHostNextActionPredictionReport, repeatable = false): void {
		const channel = this._channels.get(entry.chat);
		if (!this._aiFeaturesEnabled() || !channel) {
			return;
		}
		const key = JSON.stringify([entry.key, report.suggestionId, report.action]);
		if (!repeatable) {
			if (this._reported.has(key)) {
				return;
			}
			// A suggestion is seen once its window has focus, if it is still on offer by then.
			if (report.action === 'shown' && !this._hostService.hasFocus) {
				this._unseen.set(key, { entry, report });
				return;
			}
			this._reported.add(key);
			if (this._reported.size > 1000) {
				this._reported.delete(this._reported.values().next().value!);
			}
		}
		channel.subscription.dispatch({ type: NextActionPredictionActionType.InteractionReported, report });
	}

	attributionFor(resource: URI, text: string): INextActionSuggestionTake | undefined {
		if (!this._aiFeaturesEnabled()) {
			return undefined;
		}
		const now = Date.now();
		while (this._submissions.length && now - this._submissions[0].at > SUBMISSION_ATTRIBUTION_MS) {
			this._submissions.shift();
		}
		const entry = this._entryForResource(resource);
		if (!entry) {
			return undefined;
		}
		const recorded = this._submissions.findIndex(s => s.entry === entry && isEqual(s.resource, resource) && norm(s.text) === norm(text));
		if (recorded >= 0) {
			return this._submissions.splice(recorded, 1)[0].take;
		}
		const taken = this._suggestions.getTakenSuggestion(resource);
		if (taken !== undefined) {
			const id = entry.suggestionId(taken);
			return id !== undefined ? { id } : undefined;
		}
		// A queued or steering message is attributed before its send is accepted, so before its exact words are recorded.
		const identical = this._suggestions.getIdenticalSuggestion(resource, text);
		const id = identical !== undefined ? entry.suggestionId(identical) : undefined;
		return id !== undefined && !entry.suggestions.find(s => s.id === id)?.answers ? { id, identical: true } : undefined;
	}

	/** Tells each chat's host what the window shows of it, on the chat's channel, when that changed. */
	private _sendPresence(): void {
		const focused = this._hostService.hasFocus;
		for (const [chat, channel] of this._channels) {
			const entry = this._entries.get(chat);
			const resource = this._resourceOf(chat);
			let presence: IAgentHostNextActionPredictionChatPresence | undefined;
			if (entry && resource && this._aiFeaturesEnabled() && this._supports()) {
				const active = this._observer.activeSessions.find(a => isEqual(a.resource, resource));
				const shareClientData = this._takesClientData(entry);
				const focusedAnswer = shareClientData ? this._suggestions.getFocusedAnswer(resource) : undefined;
				presence = { clientFocused: active ? active.windowFocused : focused, sessionVisible: !!active, inputFocused: !!active?.inputFocused, ...(focusedAnswer ? { focusedAnswer } : {}), ...(shareClientData ? { shareClientData: true } : {}) };
			}
			const presenceKey = JSON.stringify(presence ?? null);
			// Before its snapshot, a channel drops what it is sent: the window sends it again with the snapshot.
			if (presenceKey === channel.presenceKey) {
				continue;
			}
			channel.subscription.dispatch({ type: NextActionPredictionActionType.PresenceChanged, ...(presence ? { presence } : {}) });
			channel.presenceKey = presenceKey;
		}
	}

	override dispose(): void {
		// Without its runs, syncing closes every channel and withdraws what the host offered.
		this._runs = undefined;
		this._syncChannels();
		super.dispose();
	}
}
