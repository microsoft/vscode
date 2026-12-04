/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { inspectValue } from '../../../../../../platform/agentHost/common/agentHostConfigurationSync.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { isNextActionInteractionReason, type IAgentHostNextActionOutsideTranscript, type IAgentHostNextActionPredictionPresence, type IAgentHostNextActionPredictionReport, type IAgentHostNextActionPredictionSessionsRequest, type IAgentHostNextActionPredictionSessionsResult, type IAgentHostNextActionPredictionSnapshot, type IAgentHostNextActionSuggestion } from '../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { supportsAgentHostNextActionPrediction, withNextActionSuggestion, type INextActionSuggestionTake } from '../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import type { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import type { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { chatSessionAttentionRegistry, IChatDraftRequestService, IChatInputSuggestionService, IChatSessionAttentionService, IChatSessionObserverService, type IActiveChatSession, type IChatDraftRequest, type IChatDraftResolution, type IChatInputSuggestion, type IChatInputSuggestionEvent, type IChatInputSuggestionQuestionAnswer, type IChatSessionEvent, type IChatSessionObservedInfo } from '../../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidgetService } from '../../chat.js';
import { CHAT_QUESTION_ANSWER_SCHEME, getChatQuestionAnswerQuestion, getChatQuestionAnswerSessionResource } from '../../widget/chatContentParts/chatQuestionAnswerEditor.js';
import { NextActionPredictionEnabledSettingId, NextActionPredictionNotificationsSettingId } from '../../sessionObserver/sessionObserver.contribution.js';
import { agentHostNextActionPredictionRegistry, nextActionChatKey, type AgentHostNextActionPredictionSendKind } from './agentHostNextActionPredictionRegistry.js';

// The workbench half of Next Action Prediction from the Copilot runtime (CLIENTS.md 6.6, 6.7): the agent host relays
// the runtime's snapshot of each chat it serves, and this feeder renders it through the chat's suggestion services
// (ghost text, question and plan-review suggestions, the steer row, the session mark and the notification), then
// reports what the user did with it back to the runtime.

/** The owner of the runtime's suggestions and drafts in the nap-seams services. */
export const NAP_OWNER = 'runtime.nextActionPrediction';

const DAY = 86_400_000;
/** Each `reportSessions` call stays under this many bytes (CLIENTS.md 3.19). */
export const REPORT_SESSIONS_MAX_BYTES = 4 * 1024 * 1024;
const REPORT_SESSIONS_DEBOUNCE_MS = 2_000;
const PRESENCE_DEBOUNCE_MS = 50;
/** The steer this client last notified of, by chat session, kept across reloads and resumes so it never notifies of one twice. */
const NOTIFIED_STEERS_KEY = 'chat.nextActionPrediction.notifiedSteers';
/** How long a submission's suggestion waits for the message the session handler builds from it. */
const SUBMISSION_ATTRIBUTION_MS = 10_000;

const norm = (s: string) => s.replace(/\s+/g, ' ').trimStart().toLowerCase();

// ---- snapshot → nap-seams shapes ------------------------------------------------------------

/** A plain reply for the composer or an answer for its specific question or plan review. */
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
		owner: NAP_OWNER,
		session,
		text: s.text,
		label: localize('nap.draft.label', "Suggested by NAP"),
		requestMetadata: withNextActionSuggestion(undefined, { id: s.id }),
		...(s.reason ? { detail: s.reason } : {}),
		...(s.externalInstruction ? { warning: localize('nap.draft.external', "Relays someone else's instruction: check it before sending") } : {}),
		createdAt: Date.parse(s.createdAt) || Date.now(),
	};
}

// ---- nap-seams outcomes → reports (CLIENTS.md 6.6) -------------------------------------------

/**
 * N2, the reply: what the runtime hears of a state change of the input suggestion. A take is reported right before the
 * message sent from it (`taken`), and a question's suggested answer with that answer (`used`). Hidden, superseded and
 * invalidated ones the runtime ended or filters.
 */
export function reportForSuggestionState(e: Pick<IChatInputSuggestionEvent, 'id' | 'state'>): IAgentHostNextActionPredictionReport | undefined {
	switch (e.state) {
		case 'shown':
			return { suggestionId: e.id, action: 'shown' };
		case 'rejected':
			return { suggestionId: e.id, action: 'dismissed', reason: 'escape' };
		default:
			return undefined;
	}
}

/** N3, the steer: a state change of its draft row. Taking it into the input to edit is its take. */
export function reportForDraftState(draft: Pick<IChatDraftRequest, 'id'>, state: 'shown' | 'hidden' | 'editing'): IAgentHostNextActionPredictionReport | undefined {
	return state === 'hidden' ? undefined : { suggestionId: draft.id, action: state === 'editing' ? 'taken' : 'shown' };
}

/**
 * N3, the steer: how its draft ended. A sent one is attributed by its send; an expired one the runtime ended, except one
 * the user took and cleared, which they dismissed.
 */
export function reportForDraftResolution(resolution: Pick<IChatDraftResolution, 'draft' | 'outcome' | 'reason'>): IAgentHostNextActionPredictionReport | undefined {
	if (resolution.outcome === 'expired' && resolution.reason === 'cleared') {
		return { suggestionId: resolution.draft.id, action: 'dismissed' };
	}
	return resolution.outcome === 'discarded'
		? { suggestionId: resolution.draft.id, action: 'dismissed', ...(isNextActionInteractionReason(resolution.reason) ? { reason: resolution.reason } : {}) }
		: undefined;
}

export function presenceFor(chat: string, active: IActiveChatSession | undefined, windowFocused: boolean): IAgentHostNextActionPredictionPresence {
	if (!active) {
		return { chat, clientFocused: windowFocused, sessionVisible: false, inputFocused: false };
	}
	return { chat, clientFocused: active.windowFocused, sessionVisible: true, inputFocused: active.inputFocused };
}

// ---- sessions the runtime doesn't run (CLIENTS.md 3.19) --------------------------------------

/** Whether the runtime runs the session itself, so it never reads it from a client's list. */
export function isRuntimeSession(info: Pick<IChatSessionObservedInfo, 'provider' | 'harness'>): boolean {
	return info.provider === 'copilotCli' || (info.provider === 'agentHost' && info.harness === 'copilot');
}

/** A copy of everything, every URI as its string, without `undefined` fields (the extension's `convert.ts`). */
function plain(value: unknown): unknown {
	if (URI.isUri(value)) {
		return value.toString();
	}
	if (Array.isArray(value)) {
		return value.map(plain);
	}
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			if (v !== undefined) {
				out[k] = plain(v);
			}
		}
		return out;
	}
	return value;
}

/** N1's info as the runtime's `ChatSessionInfo` takes it. */
export function toOutsideSessionInfo(info: IChatSessionObservedInfo): Record<string, unknown> {
	return plain(info) as Record<string, unknown>;
}

/** Converts an observed transcript event to the runtime's session contract. */
export function toOutsideSessionEvent(event: IChatSessionEvent): Record<string, unknown> {
	const out = plain(event) as Record<string, unknown>;
	if (out.kind === 'userMessage' && Array.isArray(out.attachments)) {
		out.attachments = (out.attachments as Record<string, unknown>[]).map(a => {
			const { range, ...rest } = a;
			const r = range as { startLineNumber?: number; endLineNumber?: number } | undefined;
			return r?.startLineNumber !== undefined && r.endLineNumber !== undefined ? { ...rest, range: { startLine: r.startLineNumber, endLine: r.endLineNumber } } : rest;
		});
	}
	return out;
}

const encoder = new TextEncoder();

/** The bytes a transcript adds to a `reportSessions` call. */
export function transcriptBytes(transcript: IAgentHostNextActionOutsideTranscript): number {
	return encoder.encode(JSON.stringify(transcript)).byteLength + 1;
}

/** Room for the rest of a `reportSessions` call: `{"chat":"…","transcripts":[…]}`. */
const REPORT_SESSIONS_ENVELOPE_BYTES = 1024;

/**
 * A session's events from `from` on, as much of them as fits in a call of `maxBytes`. All of them bring the
 * transcript to the info's `lastActivityAt`; a part brings it to its last event's time, so the runtime still wants
 * the rest and asks for it from where the part ends. Undefined when not even one event fits.
 */
export function fitTranscript(resource: string, lastActivityAt: number, from: number, events: readonly Record<string, unknown>[], maxBytes = REPORT_SESSIONS_MAX_BYTES): IAgentHostNextActionOutsideTranscript | undefined {
	const budget = maxBytes - REPORT_SESSIONS_ENVELOPE_BYTES;
	const whole = { resource, lastActivityAt, from, events: [...events] };
	if (transcriptBytes(whole) <= budget) {
		return whole;
	}
	const header = transcriptBytes({ resource, lastActivityAt, from, events: [] });
	let size = header;
	let count = 0;
	while (count < events.length) {
		const bytes = encoder.encode(JSON.stringify(events[count])).byteLength + 1;
		if (size + bytes > budget) {
			break;
		}
		size += bytes;
		count++;
	}
	if (!count) {
		return undefined;
	}
	// Strictly before the info's time, so the runtime, which asks while it holds older than that, asks for the rest.
	const at = events[count - 1].at;
	return { resource, lastActivityAt: Math.min(typeof at === 'number' ? at : lastActivityAt, lastActivityAt - 1), from, events: events.slice(0, count) };
}

/**
 * One `reportSessions` run (CLIENTS.md 3.19): the list, then the transcripts the runtime asks for, read one at a time
 * and sent in calls under the size cap, until it asks for nothing new. Each (resource, from) is tried once per run:
 * asking for it again means the runtime dropped what was sent (a log now shorter than what it holds, say), and sending
 * the same again would never end.
 */
export async function reportOutsideSessions(
	report: (request: IAgentHostNextActionPredictionSessionsRequest) => Promise<IAgentHostNextActionPredictionSessionsResult>,
	infos: readonly IChatSessionObservedInfo[],
	read: (info: IChatSessionObservedInfo, from: number) => Promise<IAgentHostNextActionOutsideTranscript | undefined>,
	unreadable: Map<string, number>,
	canReport: () => boolean = () => true,
): Promise<void> {
	if (!canReport()) {
		return;
	}
	const byResource = new Map(infos.map(i => [i.resource.toString(), i]));
	let { wanted } = await report({ sessions: infos.map(toOutsideSessionInfo) });
	const tried = new Set<string>();
	const key = (w: { readonly resource: string; readonly from: number }) => `${w.resource}\u0000${w.from}`;
	while (wanted.length) {
		let next = wanted;
		let batch: IAgentHostNextActionOutsideTranscript[] = [];
		let size = 0;
		const flush = async () => {
			if (batch.length && canReport()) {
				next = (await report({ transcripts: batch })).wanted;
				batch = [];
				size = 0;
			}
		};
		for (const w of wanted) {
			if (!canReport()) {
				return;
			}
			if (tried.has(key(w))) {
				continue;
			}
			tried.add(key(w));
			const info = byResource.get(w.resource);
			if (!info || unreadable.get(w.resource) === info.lastActivityAt) {
				continue;
			}
			const transcript = await read(info, w.from);
			if (!canReport()) {
				return;
			}
			if (!transcript) {
				unreadable.set(w.resource, info.lastActivityAt);
				continue;
			}
			const bytes = transcriptBytes(transcript);
			if (size + bytes + REPORT_SESSIONS_ENVELOPE_BYTES > REPORT_SESSIONS_MAX_BYTES) {
				await flush();
			}
			batch.push(transcript);
			size += bytes;
		}
		await flush();
		wanted = next.filter(w => !tried.has(key(w)));
	}
}

// ---- the feeder ---------------------------------------------------------------------------------

/** Keeps the newer of two snapshots (CLIENTS.md 3.2), and whether the host last said the chat is served. */
class ChatEntry {
	epoch = -1;
	revision = -1;
	/** The host's publish counter: orders the host's republishes of one `(epoch, revision)` and its changes of `served`. */
	seq = -1;
	suggestions: readonly IAgentHostNextActionSuggestion[] = [];
	served = false;
	servedResource: URI | undefined;
	resendDraft = true;
	dataGeneration = 0;
	notifier: string | undefined;
	/** What the input-suggestion service holds of the reply, so a republish with new request ids sets it again. */
	replyKey: string | undefined;
	replyId: string | undefined;
	steerId: string | undefined;
	takenReply: INextActionSuggestionTake | undefined;
	readonly key: string;
	readonly unreadable = new Map<string, number>();

	constructor(readonly chat: string, readonly session: string, readonly connection: IAgentConnection) {
		this.key = nextActionChatKey(connection, chat);
	}

	/** Workbench draft IDs are window-wide; only the original suggestion ID goes back on the wire. */
	localId(id: string): string {
		return `${this.key}:${id}`;
	}

	suggestionId(localId: string): string | undefined {
		return localId.startsWith(`${this.key}:`) ? localId.slice(this.key.length + 1) : undefined;
	}

	/** True when what to render changed. */
	accept(snapshot: IAgentHostNextActionPredictionSnapshot): boolean {
		const seq = snapshot.seq ?? -1;
		const later = snapshot.seq === undefined || seq > this.seq;
		let changed = false;
		if (later) {
			changed = snapshot.served !== this.served;
			this.served = snapshot.served;
			this.notifier = snapshot.notifier;
		}
		// section 3.2 against the runtime's pair; the host's counter only orders its republishes of the same pair.
		const newer = snapshot.epoch > this.epoch || (snapshot.epoch === this.epoch && (snapshot.revision > this.revision || (snapshot.revision === this.revision && seq > this.seq)));
		if (newer) {
			this.epoch = snapshot.epoch;
			this.revision = snapshot.revision;
			this.suggestions = snapshot.suggestions;
			changed = true;
		}
		this.seq = Math.max(this.seq, seq);
		return changed;
	}

	get reply() { return this.suggestions.find(s => s.kind === 'reply' && !s.applied); }
	get steer() { return this.suggestions.find(s => s.kind === 'steer' && !s.applied); }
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
	/** Reported once per suggestion id for the window's lifetime, so a resume's re-offer isn't counted twice (CLIENTS.md 3.2). */
	private readonly _reported = new Set<string>();
	private readonly _submissions: ISubmission[] = [];
	private readonly _lastPresence = new Map<IAgentConnection, { readonly key: string; readonly sent: Promise<boolean> }>();
	/** Counts each connection's (re)connects: a read's reply from before the latest one is stale. */
	private readonly _generations = new Map<IAgentConnection, number>();
	private readonly _presenceScheduler = this._register(new RunOnceScheduler(() => this._sendPresence(), PRESENCE_DEBOUNCE_MS));
	private readonly _sessionsScheduler = this._register(new RunOnceScheduler(() => this._reportSessionsForAll(), REPORT_SESSIONS_DEBOUNCE_MS));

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
	) {
		super();
		const registry = agentHostNextActionPredictionRegistry;
		this._register(registry.registerAttribution((resource, text, kind) => this.attributionFor(resource, text, kind)));
		this._register(registry.onDidUnbind(({ connection, chat, resource }) => {
			const entry = this._entries.get(nextActionChatKey(connection, chat));
			if (entry) {
				this._render(entry, resource);
				const draft = this._drafts.editingDraft(resource);
				if (draft?.owner === NAP_OWNER && entry.suggestionId(draft.id) !== undefined) {
					this._drafts.resolveDraft(draft.id, 'expired', { reason: 'withdrawn' });
				}
				entry.servedResource = undefined;
				entry.dataGeneration++;
				this._sendPresence();
			}
		}));
		this._register(registry.onDidBind(binding => {
			this._watchConnection(binding.connection);
			void this._fetch(binding.connection, binding.chat);
		}));
		const ambient = this._connectionsService?.ambientConnection;
		if (ambient) {
			this._watchConnection(ambient);
		}

		this._register(this._suggestions.onDidChangeSuggestionState(e => this._onSuggestionState(e)));
		this._register(this._suggestions.onDidSubmitRequest(s => {
			const entry = this._entryForResource(s.session);
			if (!entry) {
				return;
			}
			const fromSuggestion = s.fromSuggestion?.owner === NAP_OWNER ? entry.suggestionId(s.fromSuggestion.id) : undefined;
			const reply = fromSuggestion ? entry.suggestions.find(x => x.id === fromSuggestion) : undefined;
			if (s.kind === 'answer' || s.kind === 'planDecision') {
				if (reply?.answers && reply.answers.requestId === s.requestId && (reply.answers.request === 'exit_plan_mode') === (s.kind === 'planDecision')) {
					// Before the answer completes the request (`chat/inputCompleted`), so the runtime links the two.
					this._report(entry, { suggestionId: reply.id, action: 'used', requestId: reply.answers.requestId }, true);
				}
				return;
			}
			if (s.fromDraft) {
				return; // Drafts carry their attribution on the request itself, not the next matching message.
			}
			entry.takenReply = undefined;
			const id = !reply?.answers ? fromSuggestion : undefined;
			if (id) {
				this._submissions.push({ entry, resource: s.session, text: s.text, take: { id, acceptedChars: s.fromSuggestion!.acceptedChars }, at: Date.now() });
			}
		}));
		this._register(this._drafts.onDidChangeDraftState(({ draft, state }) => {
			const entry = draft.owner === NAP_OWNER ? this._entryForResource(draft.session) : undefined;
			const report = entry && reportForDraftState(draft, state);
			const suggestionId = entry?.suggestionId(draft.id);
			if (entry && report && suggestionId !== undefined) {
				this._report(entry, { ...report, suggestionId });
			}
			if (state === 'editing') {
				this._updateMark(draft.session);
			}
		}));
		this._register(this._drafts.onDidResolveDraft(resolution => {
			if (resolution.draft.owner !== NAP_OWNER) {
				return;
			}
			const entry = this._entryForResource(resolution.draft.session);
			const report = entry && reportForDraftResolution(resolution);
			const suggestionId = entry?.suggestionId(resolution.draft.id);
			if (entry && report && suggestionId !== undefined) {
				this._report(entry, { ...report, suggestionId }, true);
			}
			this._updateMark(resolution.draft.session);
		}));
		this._register(this._observer.onDidChangeActiveSessions(() => this._presenceScheduler.schedule()));
		// An answer box's focus is its input's (CLIENTS.md 3.10).
		const answerFocus = this._register(new DisposableMap<ICodeEditor>());
		const watchAnswerFocus = (editor: ICodeEditor) => answerFocus.set(editor, Event.any(editor.onDidFocusEditorText, editor.onDidBlurEditorText)(() => {
			if (editor.getModel()?.uri.scheme === CHAT_QUESTION_ANSWER_SCHEME) {
				this._presenceScheduler.schedule();
			}
		}));
		this._codeEditors.listCodeEditors().forEach(watchAnswerFocus);
		this._register(this._codeEditors.onCodeEditorAdd(watchAnswerFocus));
		this._register(this._codeEditors.onCodeEditorRemove(editor => answerFocus.deleteAndDispose(editor)));
		this._register(this._hostService.onDidChangeFocus(() => this._presenceScheduler.schedule()));
		this._register(this._observer.onDidChangeSessions(() => this._sessionsScheduler.schedule()));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(NextActionPredictionEnabledSettingId)) {
				let reportSessions = false;
				for (const entry of this._entries.values()) {
					entry.dataGeneration++;
					this._updateServed(entry, this._resourceFor(entry));
					reportSessions ||= this._canReportSessions(entry);
				}
				this._sendPresence();
				if (reportSessions) {
					this._sessionsScheduler.schedule();
				}
			}
		}));
	}

	private _connectionsServiceValue: IAgentHostConnectionsService | null | undefined;
	/** Looked up lazily: entry points and tests without agent hosts don't register the service. */
	private get _connectionsService(): IAgentHostConnectionsService | undefined {
		if (this._connectionsServiceValue === undefined) {
			try {
				this._connectionsServiceValue = this._instantiationService.invokeFunction(accessor => accessor.get(IAgentHostConnectionsService));
			} catch {
				this._connectionsServiceValue = null;
			}
		}
		return this._connectionsServiceValue ?? undefined;
	}

	private _supports(connection: IAgentConnection): boolean {
		return !!connection.nextActionPrediction && connection.connectionAvailable?.get() !== false && supportsAgentHostNextActionPrediction(connection.initializeResult.get());
	}

	/**
	 * Whether this window sends its own data for the chat (the other sessions it lists): while the session asks for Next
	 * Action Prediction (CLIENTS.md 3.19).
	 */
	private _takesClientData(entry: ChatEntry): boolean {
		return this._supports(entry.connection) && entry.served && inspectValue<boolean>(this._configurationService, NextActionPredictionEnabledSettingId)?.[0] === true;
	}

	private _updateServed(entry: ChatEntry, resource: URI | undefined): void {
		const granted = resource && this._takesClientData(entry) ? resource : undefined;
		if (entry.servedResource && !isEqual(entry.servedResource, granted)) {
			agentHostNextActionPredictionRegistry.setServed(entry.servedResource, entry.connection, entry.chat, false);
		}
		entry.servedResource = granted;
		if (granted) {
			agentHostNextActionPredictionRegistry.setServed(granted, entry.connection, entry.chat, true);
		}
	}

	private _watchConnection(connection: IAgentConnection): void {
		if (this._connections.has(connection) || !connection.nextActionPrediction) {
			return;
		}
		const store = new DisposableStore();
		store.add(connection.nextActionPrediction.onDidChange(snapshot => this._onSnapshot(connection, snapshot, 'push')));
		// A new connection (an initialize, or a reconnect): the host dropped this window's presence and drafts, so send
		// them again, the drafts with new versions, and re-read (CLIENTS.md 3.14).
		store.add(autorun(reader => {
			const initialized = connection.initializeResult.read(reader);
			const available = connection.connectionAvailable?.read(reader) !== false;
			this._generations.set(connection, (this._generations.get(connection) ?? 0) + 1);
			// A restarted host counts its publishes from the start again.
			for (const entry of this._entries.values()) {
				if (entry.connection === connection) {
					entry.seq = -1;
					entry.served = false;
					entry.dataGeneration++;
					entry.resendDraft = true;
					this._updateServed(entry, undefined);
				}
			}
			if (available && supportsAgentHostNextActionPrediction(initialized)) {
				void this._list(connection);
				this._sendPresence(connection);
			} else {
				this._lastPresence.delete(connection);
			}
		}));
		store.add(toDisposable(() => this._generations.delete(connection)));
		this._connections.set(connection, store);
	}

	private async _fetch(connection: IAgentConnection, chat: string): Promise<void> {
		if (!this._supports(connection)) {
			return;
		}
		const generation = this._generations.get(connection);
		try {
			const snapshot = await connection.nextActionPrediction!.get(URI.parse(chat));
			if (generation !== this._generations.get(connection)) {
				return;
			}
			if (snapshot) {
				this._onSnapshot(connection, snapshot, 'bind');
			} else {
				this._forget(chat, connection);
			}
		} catch (error) {
			this._logService.trace('[NAP] get failed', error);
		}
	}

	/**
	 * Reads every chat the host serves, rather than waiting for its push on connect, which can come before this
	 * window listens: a session served while nothing is on offer must read as served (CLIENTS.md 6.10). Chats it no
	 * longer serves are forgotten.
	 */
	private async _list(connection: IAgentConnection): Promise<void> {
		if (!this._supports(connection)) {
			return;
		}
		const generation = this._generations.get(connection);
		let snapshots: readonly IAgentHostNextActionPredictionSnapshot[];
		try {
			snapshots = await connection.nextActionPrediction!.list();
		} catch (error) {
			this._logService.trace('[NAP] list failed', error);
			return;
		}
		if (generation !== this._generations.get(connection)) {
			return;
		}
		const listed = new Set(snapshots.map(snapshot => snapshot.chat));
		for (const entry of [...this._entries.values()]) {
			if (entry.connection === connection && !listed.has(entry.chat)) {
				this._forget(entry.chat, connection);
			}
		}
		for (const snapshot of snapshots) {
			this._onSnapshot(connection, snapshot, 'list');
		}
	}

	/** The host doesn't serve the chat (any more): nothing on offer here, and not served. */
	private _forget(chat: string, connection: IAgentConnection): void {
		const key = nextActionChatKey(connection, chat);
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
		const binding = agentHostNextActionPredictionRegistry.forResource(resource);
		return binding ? this._entries.get(nextActionChatKey(binding.connection, binding.chat)) : undefined;
	}

	/** The chat-session resource that shows a chat: the one a handler bound, else the session's own. */
	private _resourceFor(entry: ChatEntry): URI | undefined {
		const bound = agentHostNextActionPredictionRegistry.forChat(entry.connection, entry.chat);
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
		return resource && resolved?.connection === entry.connection && isEqual(resolved.backendSession, session) && !agentHostNextActionPredictionRegistry.forResource(resource) ? resource : undefined;
	}

	private _onSnapshot(connection: IAgentConnection, snapshot: IAgentHostNextActionPredictionSnapshot, source: 'push' | 'bind' | 'list'): void {
		const key = nextActionChatKey(connection, snapshot.chat);
		let entry = this._entries.get(key);
		if (!entry) {
			entry = new ChatEntry(snapshot.chat, snapshot.session, connection);
			this._entries.set(key, entry);
		}
		const tookClientData = this._takesClientData(entry);
		const changed = entry.accept(snapshot);
		const resource = this._resourceFor(entry);
		this._updateServed(entry, resource);
		if (resource && source === 'push' && snapshot.suggestionId !== undefined && !entry.steer) {
			// The runtime's snapshot no longer offers a steer, so the one notified of never comes back.
			this._setNotifiedSteer(resource, undefined);
		}
		// Opening a chat can make an unchanged, previously unbound suggestion visible.
		if (!resource || (!changed && source !== 'bind')) {
			return;
		}
		this._render(entry, resource);
		const takesClientData = this._takesClientData(entry);
		if (!takesClientData && tookClientData) {
			entry.dataGeneration++;
			this._sendPresence();
		} else {
			this._presenceScheduler.schedule();
		}
		if (takesClientData && (!tookClientData || source === 'bind')) {
			this._sessionsScheduler.schedule();
		}
	}

	/** Whether this window speaks for the chat where several show it: it notifies and lists the other sessions (CLIENTS.md 3.17). */
	private _speaksFor(entry: ChatEntry): boolean {
		return !entry.notifier || entry.notifier === entry.connection.clientId;
	}

	/** Renders what the chat has on offer. */
	private _render(entry: ChatEntry, resource: URI): void {
		const bound = !!agentHostNextActionPredictionRegistry.forChat(entry.connection, entry.chat);
		const reply = bound ? entry.reply : undefined;
		const steer = bound ? entry.steer : undefined;

		// N2, the reply. The runtime kept what the user typed before it offered it (RUNTIME.md D-017); a republish of the
		// same reply with the host's request ids now linked sets it again.
		const replySuggestion = reply && { ...toInputSuggestion(reply), id: entry.localId(reply.id) };
		const replyKey = replySuggestion && JSON.stringify(replySuggestion);
		if (reply && replySuggestion && (reply.id !== entry.replyId || replyKey !== entry.replyKey)) {
			if (reply.id !== entry.replyId) {
				entry.takenReply = undefined;
			}
			entry.replyId = reply.id;
			entry.replyKey = replyKey;
			this._suggestions.setSuggestion(NAP_OWNER, resource, replySuggestion);
		} else if (!reply && entry.replyId) {
			const current = this._suggestions.getSuggestion(resource);
			if (current?.owner === NAP_OWNER && current.id === entry.localId(entry.replyId)) {
				this._suggestions.setSuggestion(NAP_OWNER, resource, undefined);
			}
			entry.replyId = undefined;
			entry.replyKey = undefined;
			entry.takenReply = undefined;
		}

		// N3, the steer.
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

		// N6: one notification of a steer the runtime didn't apply, the first time this client sees it, from the window that
		// speaks for the chat (CLIENTS.md 3.7, 3.17).
		if (steer && this._speaksFor(entry) && this._notifiedSteers()[resource.toString()] !== steer.id) {
			this._setNotifiedSteer(resource, steer.id);
			void this._notify(entry, resource, steer);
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

	/** The session's mark while a steer waits here, not taken to edit (CLIENTS.md 3.7): the steer's text. */
	private _updateMark(resource: URI): void {
		const entry = this._entryForResource(resource);
		const steer = entry?.steer;
		const waiting = entry && steer && this._drafts.getDraft(entry.localId(steer.id)) ? steer.text : undefined;
		chatSessionAttentionRegistry.set(NAP_OWNER, resource, waiting ? { icon: Codicon.commentDraft, tooltip: waiting } : undefined);
	}

	/**
	 * Raises one notification of a steer, its text as the body under the session's own title, unless NAP's notifications
	 * are off, and reports what happened: skipped while the session is on screen in a focused window, else what the OS
	 * did (shown or skipped, then clicked or dismissed).
	 */
	private async _notify(entry: ChatEntry, resource: URI, steer: IAgentHostNextActionSuggestion): Promise<void> {
		if (this._configurationService.getValue<boolean>(NextActionPredictionNotificationsSettingId) === false) {
			return;
		}
		const report = (action: IAgentHostNextActionPredictionReport['action'], details?: Pick<IAgentHostNextActionPredictionReport, 'reason' | 'afterMs'>) => this._report(entry, { suggestionId: steer.id, action, ...details }, true);
		if (this._observer.activeSessions.some(a => isEqual(a.resource, resource) && a.windowFocused)) {
			report('notificationSkipped', { reason: 'sessionShown' });
			return;
		}
		try {
			const result = await this._attention.notify(NAP_OWNER, resource, { body: steer.text });
			if (!result.shown) {
				report('notificationSkipped', result.reason ? { reason: result.reason } : undefined);
				return;
			}
			report('notificationShown');
			const shownAt = Date.now();
			const clicked = await result.clicked;
			report(clicked ? 'notificationClicked' : 'notificationDismissed', { afterMs: Date.now() - shownAt });
		} catch (error) {
			this._logService.warn('[NAP] steer notification failed', error);
		}
	}

	private _onSuggestionState(e: IChatInputSuggestionEvent): void {
		if (e.owner !== NAP_OWNER) {
			return;
		}
		const entry = this._entryForResource(e.session);
		const id = entry?.suggestionId(e.id);
		if (!entry || id === undefined) {
			return;
		}
		const answers = entry.suggestions.find(s => s.id === id)?.answers;
		if (!answers && entry.replyId === id && (e.state === 'accepted' || e.state === 'partiallyAccepted')) {
			entry.takenReply = { id, ...(e.acceptedChars !== undefined ? { acceptedChars: e.acceptedChars } : {}) };
		}
		const report = reportForSuggestionState({ ...e, id });
		if (report) {
			this._report(entry, report);
		}
	}

	/** Once per action per suggestion id, unless `repeatable`. */
	private _report(entry: ChatEntry, report: IAgentHostNextActionPredictionReport, repeatable = false): void {
		if (!entry.connection.nextActionPrediction) {
			return;
		}
		const key = JSON.stringify([entry.key, report.suggestionId, report.action]);
		if (!repeatable) {
			if (this._reported.has(key)) {
				return;
			}
			this._reported.add(key);
		}
		entry.connection.nextActionPrediction.report(URI.parse(entry.chat), report)
			.catch(error => this._logService.trace(`[NAP] report ${report.action} dropped`, error));
	}

	/**
	 * The take of the suggestion a message the window is sending came from (CLIENTS.md 3.9), which the host reports right
	 * before it sends the message; the runtime decides whether the message counts as its. A send the chat service accepted
	 * before the message was built carries its submission; a queued or steering message is built first, from the reply
	 * taken into the input.
	 */
	attributionFor(resource: URI, text: string, _kind: AgentHostNextActionPredictionSendKind): INextActionSuggestionTake | undefined {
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
		const current = this._suggestions.getSuggestion(resource);
		if (current?.owner === NAP_OWNER && !current.answer && entry.takenReply !== undefined && entry.suggestionId(current.id) === entry.takenReply.id) {
			return entry.takenReply;
		}
		return undefined;
	}

	// ---- presence (CLIENTS.md 3.11, 6.7) ----

	private _sendPresence(forceConnection?: IAgentConnection): void {
		const byConnection = new Map<IAgentConnection, IAgentHostNextActionPredictionPresence[]>();
		const focused = this._hostService.hasFocus;
		for (const entry of this._entries.values()) {
			const resource = agentHostNextActionPredictionRegistry.forChat(entry.connection, entry.chat)?.resource;
			// Every chat the runtime runs Next Action Prediction for: the host picks the window that speaks for it from these
			// (CLIENTS.md 3.17), and reads the composer's focus for its input (3.10).
			if (!this._supports(entry.connection) || !resource) {
				continue;
			}
			const active = this._observer.activeSessions.find(a => isEqual(a.resource, resource));
			const list = byConnection.get(entry.connection) ?? [];
			const shareClientData = this._takesClientData(entry);
			const draft = shareClientData && entry.resendDraft ? this._draftOf(resource) : undefined;
			const focusedAnswer = shareClientData ? this._focusedAnswer(resource) : undefined;
			if (shareClientData) {
				entry.resendDraft = false;
			}
			list.push({ ...presenceFor(entry.chat, active, focused), ...(focusedAnswer ? { focusedAnswer } : {}), ...(shareClientData ? { shareClientData: true } : {}), ...(draft ? { draft } : {}) });
			byConnection.set(entry.connection, list);
		}
		for (const connection of this._lastPresence.keys()) {
			if (!byConnection.has(connection)) {
				byConnection.set(connection, []);
			}
		}
		for (const [connection, presence] of byConnection) {
			const key = JSON.stringify(presence);
			if (connection !== forceConnection && this._lastPresence.get(connection)?.key === key) {
				continue;
			}
			const sent: Promise<boolean> = connection.nextActionPrediction!.updatePresence(presence).then(() => true, error => {
				if (this._lastPresence.get(connection)?.sent === sent) {
					this._lastPresence.delete(connection);
				}
				this._logService.trace('[NAP] presence dropped', error);
				return false;
			});
			this._lastPresence.set(connection, { key, sent });
		}
	}

	/** The session's answer box that has focus here, by its request and the index of its question. */
	private _focusedAnswer(resource: URI): IAgentHostNextActionPredictionPresence['focusedAnswer'] {
		const uri = this._codeEditors.getFocusedCodeEditor()?.getModel()?.uri;
		const question = uri && isEqual(getChatQuestionAnswerSessionResource(uri), resource) ? getChatQuestionAnswerQuestion(uri) : undefined;
		return question?.requestId !== undefined ? { requestId: question.requestId, question: question.index } : undefined;
	}

	/** The window's unsent composer text for a session. */
	private _draftOf(resource: URI): string | undefined {
		const widget = this._widgets.getAllWidgets().find(w => w.viewModel && isEqual(w.viewModel.sessionResource, resource));
		return widget?.inputEditor.getModel()?.getValue() || undefined;
	}

	// ---- other sessions (CLIENTS.md 3.19) ----

	private async _reportSessionsForAll(): Promise<void> {
		for (const entry of this._entries.values()) {
			if (this._canReportSessions(entry)) {
				try {
					await this._reportSessions(entry);
				} catch (error) {
					this._logService.trace('[NAP] reportSessions failed', error);
				}
			}
		}
	}

	private _canReportSessions(entry: ChatEntry): boolean {
		return !this._store.isDisposed && this._entries.get(entry.key) === entry && this._takesClientData(entry) && !!agentHostNextActionPredictionRegistry.forChat(entry.connection, entry.chat) && this._speaksFor(entry);
	}

	private async _reportSessions(entry: ChatEntry): Promise<void> {
		this._sendPresence();
		const generation = entry.dataGeneration;
		const canReport = () => this._canReportSessions(entry) && generation === entry.dataGeneration;
		if (!await this._lastPresence.get(entry.connection)?.sent || !canReport()) {
			return;
		}
		const nap = entry.connection.nextActionPrediction!;
		const chat = URI.parse(entry.chat);
		const infos = (await this._observer.getSessions(Date.now() - 30 * DAY)).filter(i => !isRuntimeSession(i));
		await reportOutsideSessions(params => nap.reportSessions(chat, params), infos, (info, from) => this._readTranscript(info, from, canReport), entry.unreadable, canReport);
	}

	/** The part of a session's log the runtime wants, as much as fits in one call; a log too short for the tail is sent whole. */
	private async _readTranscript(info: IChatSessionObservedInfo, wantedFrom: number, canReport: () => boolean): Promise<IAgentHostNextActionOutsideTranscript | undefined> {
		try {
			const transcript = await this._observer.observe(info.resource);
			try {
				if (!canReport()) {
					return undefined;
				}
				const events = transcript.events;
				const from = wantedFrom > 0 && events.length >= wantedFrom ? wantedFrom : 0;
				return fitTranscript(info.resource.toString(), info.lastActivityAt, from, events.slice(from).map(e => toOutsideSessionEvent(e)));
			} finally {
				transcript.dispose();
			}
		} catch {
			return undefined;
		}
	}

	override dispose(): void {
		for (const entry of this._entries.values()) {
			const resource = this._resourceFor(entry);
			this._updateServed(entry, undefined);
			if (resource) {
				chatSessionAttentionRegistry.set(NAP_OWNER, resource, undefined);
			}
		}
		this._entries.clear();
		this._sendPresence();
		super.dispose();
	}
}
