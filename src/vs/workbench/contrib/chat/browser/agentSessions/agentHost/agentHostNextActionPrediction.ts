/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../../base/common/objects.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { agentHostNextActionPredictionStateValidator, isNextActionInteractionReason, nextActionPredictionChannel, NextActionPredictionActionType, supportsAgentHostNextActionPrediction, type IAgentHostNextActionPredictionChatPresence, type IAgentHostNextActionPredictionReport, type IAgentHostNextActionPredictionSnapshot, type IAgentHostNextActionSuggestion } from '../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentHostCustomChannelSubscription } from '../../../../../../platform/agentHost/common/agentHostCustomChannel.js';
import { NotificationType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { SessionStatus, type SessionSummary } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { withNextActionSuggestion, type INextActionSuggestionTake } from '../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { ChatAIDisabledSettingId } from '../../../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import type { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import type { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { IChatDraftRequestService, IChatInputSuggestionService, IChatSessionAttentionService, IChatSessionObserverService, optionalService, type IChatDraftRequest, type IChatDraftResolution, type IChatInputSuggestion, type IChatInputSuggestionEvent, type IChatInputSuggestionQuestionAnswer, NextActionPredictionEnabledSettingId, NextActionPredictionNotificationsSettingId } from '../../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidgetService } from '../../chat.js';
import { CHAT_QUESTION_ANSWER_SCHEME, getChatQuestionAnswerQuestion, getChatQuestionAnswerSessionResource } from '../../widget/chatContentParts/chatQuestionAnswerEditor.js';
import { IAgentHostNextActionPredictionRegistry } from './agentHostNextActionPredictionRegistry.js';

const PRESENCE_DEBOUNCE_MS = 50;
/** The steer this client last notified of, by chat session, kept across reloads and resumes so it never notifies of one twice. */
const NOTIFIED_STEERS_KEY = 'chat.nextActionPrediction.notifiedSteers';
const SUBMISSION_ATTRIBUTION_MS = 10_000;

const norm = (s: string) => s.replace(/\s+/g, ' ').trimStart().toLowerCase();

export function toInputSuggestion(s: IAgentHostNextActionSuggestion): IChatInputSuggestion {
	if (!s.answers) {
		return { id: s.id, text: s.text };
	}
	const { request, requestId, fields, questionIds } = s.answers;
	const one = (f: typeof fields[number] | undefined): IChatInputSuggestionQuestionAnswer => ({
		...(f?.selectedOptions?.length ? { selectedOptions: [...f.selectedOptions] } : {}),
		...(f?.text ? { freeform: f.text } : {}),
	});
	if (request === 'exit_plan_mode') {
		return { id: s.id, answer: { reviewId: requestId, ...one(fields[0]) } };
	}
	if (fields.length === 1 && !fields[0].field) {
		return { id: s.id, answer: { questionId: requestId, ...one(fields[0]) } };
	}
	// The agent host names each question after its schema field, in the carousel's order.
	const byField = new Map(fields.map(f => [f.field, f]));
	const order = questionIds ?? fields.map(f => f.field);
	return { id: s.id, answer: { questionId: requestId, questions: order.map(name => one(byField.get(name))) } };
}

export function toDraft(s: IAgentHostNextActionSuggestion, session: URI): IChatDraftRequest {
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

export function reportForDraftResolution(resolution: Pick<IChatDraftResolution, 'draft' | 'outcome' | 'reason'>): IAgentHostNextActionPredictionReport | undefined {
	if (resolution.outcome === 'expired' && resolution.reason === 'cleared') {
		return { suggestionId: resolution.draft.id, action: 'dismissed' };
	}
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
	resendDraft = true;
	notifier: string | undefined;
	/** What the input-suggestion service holds of the reply, so a republish with new request ids sets it again. */
	replyKey: string | undefined;
	replyId: string | undefined;
	steerId: string | undefined;
	constructor(readonly chat: string, readonly session: string, readonly connection: IAgentConnection, readonly key: string) { }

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
	readonly connection: IAgentConnection;
	readonly chat: string;
	readonly subscription: IAgentHostCustomChannelSubscription;
	/** What the window last sent of what it shows of the chat, until the host forgets it. */
	presenceKey: string | undefined;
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

export class AgentHostNextActionPredictionContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.agentHostNextActionPrediction';

	private readonly _entries = new Map<string, ChatEntry>();
	private readonly _connections = this._register(new DisposableMap<IAgentConnection>());
	private readonly _reported = new Set<string>();
	/** `shown` reports of suggestions that came while the window was in the background, until the user returns to it. */
	private readonly _unseen = new Map<string, { readonly entry: ChatEntry; readonly report: IAgentHostNextActionPredictionReport }>();
	private readonly _submissions: ISubmission[] = [];
	/** Each chat's channel, by chat key: while the window shows the chat or it runs. */
	private readonly _channels = this._register(new DisposableMap<string, IChatChannel>());
	/** By connection, what each session runs. */
	private readonly _runs = new Map<IAgentConnection, Map<string, SessionRun>>();
	private readonly _presenceScheduler = this._register(new RunOnceScheduler(() => this._sendPresence(), PRESENCE_DEBOUNCE_MS));
	private readonly _connectionsService: IAgentHostConnectionsService | undefined;

	constructor(
		@IChatInputSuggestionService private readonly _suggestions: IChatInputSuggestionService,
		@IChatDraftRequestService private readonly _drafts: IChatDraftRequestService,
		@IChatSessionAttentionService private readonly _attention: IChatSessionAttentionService,
		@IChatSessionObserverService private readonly _observer: IChatSessionObserverService,
		@IChatWidgetService private readonly _widgets: IChatWidgetService,
		@IHostService private readonly _hostService: IHostService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@IStorageService private readonly _storage: IStorageService,
		@ICodeEditorService private readonly _codeEditors: ICodeEditorService,
		@IAgentHostNextActionPredictionRegistry private readonly _registry: IAgentHostNextActionPredictionRegistry,
	) {
		super();
		const registry = this._registry;
		this._register(registry.registerAttribution((resource, text) => this.attributionFor(resource, text)));
		this._register(registry.onDidUnbind(({ connection, chat, resource }) => {
			const entry = this._entries.get(this._registry.chatKey(connection, chat));
			if (entry) {
				this._render(entry, resource);
				const draft = this._drafts.editingDraft(resource);
				if (draft && entry.suggestionId(draft.id) !== undefined) {
					this._drafts.resolveDraft(draft.id, 'expired', { reason: 'withdrawn' });
				}
				entry.servedResource = undefined;
				this._sendPresence();
			}
			this._syncChannels(connection);
		}));
		this._register(registry.onDidBind(binding => {
			this._watchConnection(binding.connection);
			this._syncChannels(binding.connection);
			// Opening a chat can make an unchanged, previously unbound suggestion visible.
			const entry = this._entries.get(this._registry.chatKey(binding.connection, binding.chat));
			const resource = entry && this._resourceFor(entry);
			if (entry && resource) {
				this._updateServed(entry, resource);
				this._render(entry, resource);
				this._presenceScheduler.schedule();
			}
		}));
		this._connectionsService = optionalService(this._instantiationService, IAgentHostConnectionsService);
		const ambient = this._connectionsService?.ambientConnection;
		if (ambient) {
			this._watchConnection(ambient);
		}
		for (const { connection } of registry.bindings()) {
			this._watchConnection(connection);
		}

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
					// Before the answer completes the request (`chat/inputCompleted`), so the host links the two.
					this._report(entry, { suggestionId: fromSuggestion, action: 'accepted' });
					this._report(entry, { suggestionId: fromSuggestion, action: 'applied', requestId: s.requestId }, true);
				}
				return;
			}
			if (s.fromDraft) {
				return; // Drafts carry their attribution on the request itself, not the next matching message.
			}
			const id = !reply?.answers ? fromSuggestion : undefined;
			if (id) {
				this._submissions.push({ entry, resource: s.session, text: s.text, take: { id }, at: Date.now() });
			}
		}));
		this._register(this._drafts.onDidChangeDraftState(({ draft, state }) => {
			const entry = this._entryForResource(draft.session);
			const suggestionId = entry?.suggestionId(draft.id);
			if (entry && suggestionId !== undefined) {
				this._report(entry, { suggestionId, action: state === 'editing' ? 'accepted' : 'shown' });
			}
			if (state === 'editing') {
				this._updateMark(draft.session);
			}
		}));
		this._register(this._drafts.onDidResolveDraft(resolution => {
			const entry = this._entryForResource(resolution.draft.session);
			const report = entry && reportForDraftResolution(resolution);
			const suggestionId = entry?.suggestionId(resolution.draft.id);
			if (entry && report && suggestionId !== undefined) {
				this._report(entry, { ...report, suggestionId }, true);
			}
			this._updateMark(resolution.draft.session);
		}));
		this._register(this._observer.onDidChangeActiveSessions(() => this._presenceScheduler.schedule()));
		const answerFocus = this._register(new DisposableMap<ICodeEditor>());
		const watchAnswerFocus = (editor: ICodeEditor) => answerFocus.set(editor, Event.any(editor.onDidFocusEditorText, editor.onDidBlurEditorText)(() => {
			if (editor.getModel()?.uri.scheme === CHAT_QUESTION_ANSWER_SCHEME) {
				this._presenceScheduler.schedule();
			}
		}));
		this._codeEditors.listCodeEditors().forEach(watchAnswerFocus);
		this._register(this._codeEditors.onCodeEditorAdd(watchAnswerFocus));
		this._register(this._codeEditors.onCodeEditorRemove(editor => answerFocus.deleteAndDispose(editor)));
		this._register(this._hostService.onDidChangeFocus(focused => {
			const unseen = focused ? [...this._unseen.values()] : [];
			if (focused) {
				this._unseen.clear();
			}
			for (const { entry, report } of unseen) {
				if (this._entries.get(entry.key) === entry && entry.suggestions.some(s => s.id === report.suggestionId && !s.applied)) {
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
						entry.resendDraft = true;
						this._render(entry, resource);
						const editing = this._drafts.editingDraft(resource);
						if (!this._aiFeaturesEnabled() && editing && entry.suggestionId(editing.id) !== undefined) {
							this._drafts.resolveDraft(editing.id, 'expired', { reason: 'withdrawn' });
						}
					}
				}
				this._sendPresence();
				for (const [connection, runs] of this._runs) {
					this._listRuns(connection, runs);
					this._syncChannels(connection);
				}
			}
		}));
	}

	private _supports(connection: IAgentConnection): boolean {
		return !!connection.subscribeCustomChannel && connection.connectionAvailable?.get() !== false && supportsAgentHostNextActionPrediction(connection.initializeResult.get());
	}

	private _enabled(): boolean {
		return this._aiFeaturesEnabled() && this._configurationService.getValue<boolean>(NextActionPredictionEnabledSettingId) === true;
	}

	private _aiFeaturesEnabled(): boolean {
		return this._configurationService.getValue<boolean>(ChatAIDisabledSettingId) !== true;
	}

	private _takesClientData(entry: ChatEntry): boolean {
		return this._aiFeaturesEnabled() && this._supports(entry.connection) && entry.served && this._configurationService.getValue<boolean>(NextActionPredictionEnabledSettingId) === true;
	}

	private _updateServed(entry: ChatEntry, resource: URI | undefined): void {
		const granted = resource && this._takesClientData(entry) ? resource : undefined;
		if (entry.servedResource && !isEqual(entry.servedResource, granted)) {
			this._registry.setServed(entry.servedResource, entry.connection, entry.chat, false);
		}
		entry.servedResource = granted;
		if (granted) {
			this._registry.setServed(granted, entry.connection, entry.chat, true);
		}
	}

	private _watchConnection(connection: IAgentConnection): void {
		if (this._connections.has(connection) || !connection.subscribeCustomChannel) {
			return;
		}
		const store = new DisposableStore();
		const runs = new Map<string, SessionRun>();
		store.add(connection.onDidNotification(notification => {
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
			this._syncChannels(connection);
		}));
		// The host closes the channels when the connection drops, then the window subscribes again and shares its drafts again.
		store.add(autorun(reader => {
			if (connection.connectionAvailable?.read(reader) === false) {
				for (const entry of this._entries.values()) {
					if (entry.connection === connection) {
						entry.served = false;
						entry.resendDraft = true;
						this._updateServed(entry, undefined);
					}
				}
			}
		}));
		// A new handshake, or a host that restarted, gets new channels.
		store.add(autorun(reader => {
			const initialized = connection.initializeResult.read(reader);
			this._closeChannels(connection);
			runs.clear();
			if (supportsAgentHostNextActionPrediction(initialized)) {
				this._runs.set(connection, runs);
				this._listRuns(connection, runs);
				this._syncChannels(connection);
			} else {
				this._runs.delete(connection);
			}
		}));
		store.add(toDisposable(() => {
			this._runs.delete(connection);
			this._closeChannels(connection);
		}));
		this._connections.set(connection, store);
	}

	/** What the host runs when the window starts watching it: sessions that run before then can have steers too. */
	private _listRuns(connection: IAgentConnection, runs: Map<string, SessionRun>): void {
		if (!this._enabled()) {
			return;
		}
		connection.listSessions().then(sessions => {
			if (this._runs.get(connection) !== runs) {
				return;
			}
			for (const session of sessions) {
				const key = session.session.toString();
				if (!runs.has(key)) {
					const chats = session.chats?.map(chat => ({ resource: chat.chat.toString(), status: chat.status }));
					const defaultChat = session.chats?.find(chat => chat.kind === 'default')?.chat.toString();
					runs.set(key, { ...(session.status !== undefined ? { status: session.status } : {}), ...(defaultChat ? { defaultChat } : {}), ...(chats ? { chats } : {}) });
				}
			}
			this._syncChannels(connection);
		}, error => this._logService.trace('[NAP] listing sessions failed', error));
	}

	/**
	 * Subscribes to the chats the window shows on `connection`, and with Next Action Prediction on, to those that run
	 * there too, for their steers. Unsubscribes from all others.
	 */
	private _syncChannels(connection: IAgentConnection): void {
		const runs = this._runs.get(connection);
		const wanted = new Set<string>();
		if (runs) {
			for (const binding of this._registry.bindings()) {
				if (binding.connection === connection) {
					wanted.add(binding.chat);
				}
			}
			for (const run of this._enabled() ? runs.values() : []) {
				runningChats(run).forEach(chat => wanted.add(chat));
			}
		}
		for (const [key, channel] of [...this._channels]) {
			if (channel.connection === connection && !wanted.has(channel.chat)) {
				this._channels.deleteAndDispose(key);
				this._forget(channel.chat, connection);
			}
		}
		for (const chat of wanted) {
			const key = this._registry.chatKey(connection, chat);
			if (!this._channels.has(key)) {
				this._openChannel(connection, chat, key);
			}
		}
	}

	private _openChannel(connection: IAgentConnection, chat: string, key: string): void {
		const subscription = connection.subscribeCustomChannel!(nextActionPredictionChannel(chat));
		const store = new DisposableStore();
		store.add(subscription);
		const channel: IChatChannel = { connection, chat, subscription, presenceKey: undefined, dispose: () => store.dispose() };
		this._channels.set(key, channel);
		// Each snapshot starts afresh: the host forgot what the window sent before, drafts too.
		store.add(subscription.onDidSnapshot(state => {
			channel.presenceKey = undefined;
			const entry = this._entries.get(key);
			if (entry) {
				entry.resendDraft = true;
			}
			this._onState(channel, key, state, 'list');
			this._presenceScheduler.schedule();
		}));
		store.add(subscription.onDidAction(action => {
			if (action.type === NextActionPredictionActionType.SuggestionsChanged) {
				this._onState(channel, key, action, 'push');
			}
		}));
	}

	private _onState(channel: IChatChannel, key: string, value: unknown, source: 'push' | 'list'): void {
		const { content, error } = agentHostNextActionPredictionStateValidator.validate(value);
		const session = content?.session ?? this._entries.get(key)?.session;
		if (!content || session === undefined) {
			if (error) {
				this._logService.warn(`[NAP] invalid suggestions for ${channel.chat}: ${error.message}`);
			}
			return;
		}
		this._onSnapshot(channel.connection, { ...content, session, chat: channel.chat }, source);
	}

	private _closeChannels(connection: IAgentConnection): void {
		for (const [key, channel] of [...this._channels]) {
			if (channel.connection === connection) {
				this._channels.deleteAndDispose(key);
				this._forget(channel.chat, connection);
			}
		}
	}

	private _forget(chat: string, connection: IAgentConnection): void {
		const key = this._registry.chatKey(connection, chat);
		const entry = this._entries.get(key);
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
		this._entries.delete(key);
		this._sendPresence();
	}

	private _entryForResource(resource: URI): ChatEntry | undefined {
		const binding = this._registry.forResource(resource);
		if (binding) {
			return this._entries.get(this._registry.chatKey(binding.connection, binding.chat));
		}
		for (const entry of this._entries.values()) {
			if (!this._registry.forChat(entry.connection, entry.chat) && isEqual(this._resourceFor(entry), resource)) {
				return entry;
			}
		}
		return undefined;
	}

	private _resourceFor(entry: ChatEntry): URI | undefined {
		const bound = this._registry.forChat(entry.connection, entry.chat);
		if (bound) {
			return bound.resource;
		}
		const service = this._connectionsService;
		const owner = service?.connections.find(info => info.connection === entry.connection);
		if (!owner || !service) {
			return undefined;
		}
		const session = URI.parse(entry.session);
		const resource = service.findSessionResource(session, owner.authority);
		const resolved = resource && service.resolveSessionResource(resource);
		return resource && resolved?.connection === entry.connection && isEqual(resolved.backendSession, session) && !this._registry.forResource(resource) ? resource : undefined;
	}

	private _onSnapshot(connection: IAgentConnection, snapshot: IAgentHostNextActionPredictionSnapshot, source: 'push' | 'list'): void {
		const key = this._registry.chatKey(connection, snapshot.chat);
		let entry = this._entries.get(key);
		if (!entry) {
			entry = new ChatEntry(snapshot.chat, snapshot.session, connection, key);
			this._entries.set(key, entry);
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
		const bound = this._aiFeaturesEnabled() && !!this._registry.forChat(entry.connection, entry.chat);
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
			this._drafts.setDraft({ ...toDraft(steer, resource), id: entry.localId(steer.id) });
			entry.steerId = steer.id;
		} else if (!steer && entry.steerId) {
			const id = entry.localId(entry.steerId);
			entry.steerId = undefined;
			// One the user took to edit here stays theirs, with its id, until they send or clear it.
			if (this._drafts.editingDraft(resource)?.id !== id && this._drafts.getDraft(id)) {
				this._drafts.resolveDraft(id, 'expired', { reason: 'withdrawn' });
			}
		}
		this._updateMark(resource);

		// One notification per unapplied steer, the first time this client sees it, from the window that speaks for the chat.
		if (steer && (!entry.notifier || entry.notifier === entry.connection.clientId) && this._notifiedSteers()[resource.toString()] !== steer.id) {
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
		const waiting = entry && steer && this._drafts.getDraft(entry.localId(steer.id)) ? steer.text : undefined;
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
			this._logService.warn('[NAP] steer notification failed', error);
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
		const channel = this._channels.get(entry.key);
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
		const id = taken !== undefined ? entry.suggestionId(taken) : undefined;
		return id !== undefined ? { id } : undefined;
	}

	/** Tells each chat's host what the window shows of it, on the chat's channel, when that changed. */
	private _sendPresence(): void {
		const focused = this._hostService.hasFocus;
		for (const [key, channel] of this._channels) {
			const entry = this._entries.get(key);
			const resource = this._registry.forChat(channel.connection, channel.chat)?.resource;
			let presence: IAgentHostNextActionPredictionChatPresence | undefined;
			if (entry && resource && this._aiFeaturesEnabled() && this._supports(channel.connection)) {
				const active = this._observer.activeSessions.find(a => isEqual(a.resource, resource));
				const shareClientData = this._takesClientData(entry);
				const draft = shareClientData && entry.resendDraft ? this._draftOf(resource) : undefined;
				const focusedAnswer = shareClientData ? this._focusedAnswer(resource) : undefined;
				presence = { clientFocused: active ? active.windowFocused : focused, sessionVisible: !!active, inputFocused: !!active?.inputFocused, ...(focusedAnswer ? { focusedAnswer } : {}), ...(shareClientData ? { shareClientData: true } : {}), ...(draft ? { draft } : {}) };
			}
			const presenceKey = JSON.stringify(presence ?? null);
			// Before its snapshot, a channel drops what it is sent: the window sends it again with the snapshot.
			if (presenceKey === channel.presenceKey) {
				continue;
			}
			channel.subscription.dispatch({ type: NextActionPredictionActionType.PresenceChanged, ...(presence ? { presence } : {}) });
			channel.presenceKey = presenceKey;
			if (entry && presence?.shareClientData) {
				entry.resendDraft = false;
			}
		}
	}

	private _focusedAnswer(resource: URI): IAgentHostNextActionPredictionChatPresence['focusedAnswer'] {
		const uri = this._codeEditors.getFocusedCodeEditor()?.getModel()?.uri;
		const question = uri && isEqual(getChatQuestionAnswerSessionResource(uri), resource) ? getChatQuestionAnswerQuestion(uri) : undefined;
		return question?.requestId !== undefined ? { requestId: question.requestId, question: question.index } : undefined;
	}

	private _draftOf(resource: URI): string | undefined {
		const widget = this._widgets.getAllWidgets().find(w => w.viewModel && isEqual(w.viewModel.sessionResource, resource));
		return widget?.inputEditor.getModel()?.getValue() || undefined;
	}

	override dispose(): void {
		for (const entry of this._entries.values()) {
			const resource = this._resourceFor(entry);
			this._updateServed(entry, undefined);
			if (resource) {
				this._attention.setAttention(resource, undefined);
			}
		}
		this._entries.clear();
		super.dispose();
	}
}
