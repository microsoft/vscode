/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { sendsNextActionPredictionClientData, type IAgentHostNextActionActivityEvent, type IAgentHostNextActionOutsideTranscript, type IAgentHostNextActionPredictionPresence, type IAgentHostNextActionPredictionReport, type IAgentHostNextActionPredictionSessionsRequest, type IAgentHostNextActionPredictionSessionsResult, type IAgentHostNextActionPredictionSnapshot, type IAgentHostNextActionPredictionState, type IAgentHostNextActionSuggestion } from '../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { supportsAgentHostNextActionPrediction } from '../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import type { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { inspectValue } from '../../../../../../platform/agentHost/common/agentHostConfigurationSync.js';
import { IUserActivityCaptureService, type IUserActivityEvent } from '../../../../../services/userActivity/common/userActivityCapture.js';
import { chatSessionAttentionRegistry, IChatDraftRequestService, IChatInputSuggestionService, IChatSessionAttentionService, IChatSessionObserverService, type IActiveChatSession, type IChatDraftRequest, type IChatDraftResolution, type IChatInputSuggestion, type IChatInputSuggestionEvent, type IChatInputSuggestionQuestionAnswer, type IChatSessionObservedInfo } from '../../../common/sessionObserver/chatSessionObserver.js';
import { IChatWidgetService, type IChatWidget } from '../../chat.js';
import { NextActionPredictionEnabledSettingId, NextActionPredictionHarnessAnswerQuestionsSettingId, NextActionPredictionHarnessApplySteersSettingId, NextActionPredictionIncludeUnsentInputSettingId, NextActionPredictionNotificationsSettingId } from '../../sessionObserver/sessionObserver.contribution.js';
import { agentHostNextActionPredictionRegistry, type AgentHostNextActionPredictionSendKind } from './agentHostNextActionPredictionRegistry.js';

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
const ACTIVITY_FLUSH_MS = 1_000;
const ACTIVITY_FLUSH_SIZE = 50;
const ACTIVITY_MAX_QUEUE = 500;
/** An editing steer's input must stay empty this long to count as cleared: a send empties it too, just before. */
const CLEARED_SETTLE_MS = 300;
/** How long a submission's suggestion waits for the message the session handler builds from it. */
const SUBMISSION_ATTRIBUTION_MS = 10_000;

const norm = (s: string) => s.replace(/\s+/g, ' ').trimStart().toLowerCase();

// ---- snapshot → nap-seams shapes ------------------------------------------------------------

/**
 * A reply as the input-suggestion service takes it: its text, or for a pending question or plan review its answer,
 * which the carousel and plan review render while they show and the chat input otherwise (never an empty `text`).
 */
export function toInputSuggestion(s: IAgentHostNextActionSuggestion): IChatInputSuggestion {
	if (!s.answers) {
		return { id: s.id, ...(s.forTurnId ? { validForTurn: s.forTurnId } : {}), text: s.text };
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
		...(s.reason ? { detail: s.reason } : {}),
		...(s.externalInstruction ? { warning: localize('nap.draft.external', "Relays someone else's instruction: check it before sending") } : {}),
		createdAt: Date.parse(s.createdAt) || Date.now(),
	};
}

function steerSummary(s: Pick<IAgentHostNextActionSuggestion, 'reason' | 'text'>): string {
	return localize('nap.steer.summary', "NAP drafted a steer: {0}", s.reason || s.text.slice(0, 80));
}

// ---- nap-seams outcomes → reports (CLIENTS.md 6.6) -------------------------------------------

/** N2, the reply: what the runtime hears of a state change of the input suggestion. */
export function reportForSuggestionState(e: Pick<IChatInputSuggestionEvent, 'id' | 'state' | 'acceptedChars' | 'selectedOptions' | 'reason'>): IAgentHostNextActionPredictionReport | undefined {
	switch (e.state) {
		case 'shown':
			return { suggestionId: e.id, action: 'shown' };
		case 'hidden':
			return e.reason === 'userTypedFirst' || e.reason === 'userTypingDisagreed' ? { suggestionId: e.id, action: 'hidden', hiddenReason: e.reason } : undefined;
		case 'accepted':
		case 'partiallyAccepted':
			return {
				suggestionId: e.id,
				action: e.state,
				...(e.acceptedChars !== undefined ? { acceptedChars: e.acceptedChars } : {}),
				...(e.selectedOptions ? { selectedOptions: e.selectedOptions.length } : {}),
			};
		case 'rejected':
			return { suggestionId: e.id, action: 'dismissed', reason: 'escape' };
		default:
			// `superseded`, `invalidated`: the runtime ended it.
			return undefined;
	}
}

/** N3, the steer: a state change of its draft row. */
export function reportForDraftState(draft: Pick<IChatDraftRequest, 'id'>, state: 'shown' | 'hidden' | 'editing'): IAgentHostNextActionPredictionReport | undefined {
	return state === 'hidden' ? undefined : { suggestionId: draft.id, action: state };
}

/** N3, the steer: how its draft ended. A sent one is attributed by the message it rides; an expired one the runtime ended. */
export function reportForDraftResolution(resolution: Pick<IChatDraftResolution, 'draft' | 'outcome' | 'reason'>): IAgentHostNextActionPredictionReport | undefined {
	return resolution.outcome === 'discarded'
		? { suggestionId: resolution.draft.id, action: 'dismissed', ...(resolution.reason ? { reason: resolution.reason } : {}) }
		: undefined;
}

/** The label the runtime quotes for where a session is shown: exactly 0.6.7's (CLIENTS.md 3.11). */
export function shownInFor(active: Pick<IActiveChatSession, 'host' | 'windowKind'>): string | undefined {
	if (active.windowKind === 'agents') {
		return undefined;
	}
	switch (active.host) {
		case 'chatEditor': return 'open in a chat editor';
		case 'quickChat': return 'open in quick chat';
		default: return 'open in the Chat view';
	}
}

export function presenceFor(chat: string, active: IActiveChatSession | undefined, windowFocused: boolean): IAgentHostNextActionPredictionPresence {
	if (!active) {
		return { chat, clientFocused: windowFocused, sessionVisible: false, inputFocused: false };
	}
	const shownIn = shownInFor(active);
	return { chat, clientFocused: active.windowFocused, sessionVisible: true, inputFocused: active.inputFocused, windowKind: active.windowKind, ...(shownIn ? { shownIn } : {}) };
}

/**
 * The take-and-still-starts-with rule (CLIENTS.md 3.9): a message is the reply's when it still starts with the first
 * `max(1, min(acceptedChars, 20))` characters of what the input held right after Tab took it, both normalized.
 */
export function replyIdForSend(sent: string, taken: { readonly id: string; readonly inputAfterTake: string; readonly acceptedChars: number } | undefined): string | undefined {
	if (!taken) {
		return undefined;
	}
	const head = norm(taken.inputAfterTake).slice(0, Math.max(1, Math.min(taken.acceptedChars, 20)));
	return norm(sent).startsWith(head) ? taken.id : undefined;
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

/** N1's event as the runtime's `ChatSessionEvent` takes it; an unsent input's text only with consent. */
export function toOutsideSessionEvent(event: object, includeUnsentInput: boolean): Record<string, unknown> {
	const out = plain(event) as Record<string, unknown>;
	if (out.kind === 'userMessage' && Array.isArray(out.attachments)) {
		out.attachments = (out.attachments as Record<string, unknown>[]).map(a => {
			const { range, ...rest } = a;
			const r = range as { startLineNumber?: number; endLineNumber?: number } | undefined;
			return r?.startLineNumber !== undefined && r.endLineNumber !== undefined ? { ...rest, range: { startLine: r.startLineNumber, endLine: r.endLineNumber } } : rest;
		});
	}
	if (out.kind === 'input' && !includeUnsentInput) {
		delete out.text;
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
): Promise<void> {
	const byResource = new Map(infos.map(i => [i.resource.toString(), i]));
	let { wanted } = await report({ sessions: infos.map(toOutsideSessionInfo) });
	const tried = new Set<string>();
	const key = (w: { readonly resource: string; readonly from: number }) => `${w.resource}\u0000${w.from}`;
	while (wanted.length) {
		let next = wanted;
		let batch: IAgentHostNextActionOutsideTranscript[] = [];
		let size = 0;
		const flush = async () => {
			if (batch.length) {
				next = (await report({ transcripts: batch })).wanted;
				batch = [];
				size = 0;
			}
		};
		for (const w of wanted) {
			if (tried.has(key(w))) {
				continue;
			}
			tried.add(key(w));
			const info = byResource.get(w.resource);
			if (!info || unreadable.get(w.resource) === info.lastActivityAt) {
				continue;
			}
			const transcript = await read(info, w.from);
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

/** A recorded move as the runtime's `reportActivity` takes it (0.6.7's `toActivityEvent`). */
export function toActivityEvent(e: IUserActivityEvent, window?: string): IAgentHostNextActionActivityEvent {
	const kind = e.kind === 'selection' ? 'select' : e.kind === 'openEditor' ? 'editor' : e.kind === 'sessionSwitch' ? 'session' : e.kind === 'windowFocus' ? 'window' : e.kind;
	const t = e.target;
	const str = (v: string | undefined) => v ? v : undefined;
	const fields = { view: str(t.view), label: str(t.label), role: str(t.role), uri: t.uri?.toString(), title: str(t.title), url: str(t.url), text: str(e.text), context: str(e.context) };
	return {
		kind,
		at: e.time,
		area: t.area || 'other',
		...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
		...(typeof t.line === 'number' ? { line: t.line } : {}),
		...(e.detail && Object.keys(e.detail).length ? { detail: { ...e.detail } } : {}),
		...(window ? { window } : {}),
	};
}

// ---- the feeder ---------------------------------------------------------------------------------

/** Keeps the newer of two snapshots (CLIENTS.md 3.2), and the state the host last sent. */
class ChatEntry {
	epoch = -1;
	revision = -1;
	/** The host's publish counter: orders the host's republishes of one `(epoch, revision)` and its state changes. */
	seq = -1;
	suggestions: readonly IAgentHostNextActionSuggestion[] = [];
	state: IAgentHostNextActionPredictionState | undefined;
	notifier: string | undefined;
	/** What the input-suggestion service holds of the reply, so a republish with new request ids sets it again. */
	replyKey: string | undefined;
	replyId: string | undefined;
	steerId: string | undefined;

	constructor(readonly chat: string, readonly session: string, readonly connection: IAgentConnection) { }

	/** True when what to render changed. */
	accept(snapshot: IAgentHostNextActionPredictionSnapshot): boolean {
		const seq = snapshot.seq ?? -1;
		const later = snapshot.seq === undefined || seq > this.seq;
		let changed = false;
		if (later) {
			if (snapshot.state) {
				changed = JSON.stringify(snapshot.state) !== JSON.stringify(this.state);
				this.state = snapshot.state;
			}
			this.notifier = snapshot.notifier;
		}
		if (snapshot.state && !snapshot.state.active) {
			if (later && this.suggestions.length) {
				// No engine: nothing on offer; the high-water mark stays, as the next start's epoch is higher.
				this.suggestions = [];
				changed = true;
			}
			this.seq = Math.max(this.seq, seq);
			return changed;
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
	readonly resource: URI;
	readonly text: string;
	readonly id: string;
	readonly at: number;
}

export class AgentHostNextActionPredictionContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.agentHostNextActionPrediction';

	private readonly _entries = new Map<string, ChatEntry>();
	private readonly _connections = this._register(new DisposableMap<IAgentConnection>());
	/** Reported once per suggestion id for the window's lifetime, so a resume's re-offer isn't counted twice (CLIENTS.md 3.2). */
	private readonly _reported = new Set<string>();
	private readonly _notified = new Set<string>();
	/** Characters Tab took of each reply, for the attribution rule. */
	private readonly _taken = new Map<string, number>();
	private readonly _submissions: ISubmission[] = [];
	private readonly _lastPresence = new Map<IAgentConnection, string>();
	/** Counts each connection's (re)connects: a read's reply from before the latest one is stale. */
	private readonly _generations = new Map<IAgentConnection, number>();
	/** Connections that (re)connected since this window last sent them its presence: it sends its drafts with it. */
	private readonly _resendDrafts = new Set<IAgentConnection>();
	private readonly _presenceScheduler = this._register(new RunOnceScheduler(() => this._sendPresence(false), PRESENCE_DEBOUNCE_MS));
	private readonly _sessionsScheduler = this._register(new RunOnceScheduler(() => this._reportSessionsForAll(), REPORT_SESSIONS_DEBOUNCE_MS));
	private readonly _clearedChecks = this._register(new DisposableMap<string>());
	private readonly _widgetListeners = this._register(new DisposableMap<IChatWidget>());
	private readonly _activity = this._register(new MutableDisposable<DisposableStore>());
	private _activityQueue: IAgentHostNextActionActivityEvent[] = [];
	private readonly _activityFlusher = this._register(new RunOnceScheduler(() => this._flushActivity(), ACTIVITY_FLUSH_MS));
	/** Outside sessions whose transcript couldn't be read, at the info's `lastActivityAt`: skipped until it changes. */
	private readonly _unreadable = new Map<string, number>();

	constructor(
		@IChatInputSuggestionService private readonly _suggestions: IChatInputSuggestionService,
		@IChatDraftRequestService private readonly _drafts: IChatDraftRequestService,
		@IChatSessionAttentionService private readonly _attention: IChatSessionAttentionService,
		@IChatSessionObserverService private readonly _observer: IChatSessionObserverService,
		@IChatWidgetService private readonly _widgets: IChatWidgetService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IHostService private readonly _hostService: IHostService,
		@IUserActivityCaptureService private readonly _activityCapture: IUserActivityCaptureService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		const registry = agentHostNextActionPredictionRegistry;
		this._register(registry.registerAttribution((resource, text, kind) => this.attributionFor(resource, text, kind)));
		this._register(registry.registerEditDecisions((resource, uris, decision) => {
			const entry = this._entryForResource(resource);
			if (entry && this._takesClientData(entry)) {
				entry.connection.nextActionPrediction!.reportEditDecision(URI.parse(entry.chat), uris.map(uri => entry.connection.resourceUris.toAgentHost(uri)), decision)
					.catch(error => this._logService.trace('[NAP] editDecision dropped', error));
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
			// Any send ends the reply: Tab's take no longer counts.
			const taken = entry?.reply?.id;
			if (taken) {
				this._taken.delete(taken);
			}
			if (!entry?.state?.userFacing) {
				return;
			}
			const fromSuggestion = s.fromSuggestion?.owner === NAP_OWNER ? s.fromSuggestion.id : undefined;
			const fromDraft = s.fromDraft?.owner === NAP_OWNER ? s.fromDraft.id : undefined;
			if (s.kind === 'answer' || s.kind === 'planDecision') {
				const reply = fromSuggestion ? entry.suggestions.find(x => x.id === fromSuggestion) : undefined;
				if (reply?.answers) {
					// Before the answer completes the request (`chat/inputCompleted`), so the runtime links the two.
					this._report(entry, { suggestionId: reply.id, action: 'used', requestId: reply.answers.requestId }, true);
				}
				return;
			}
			const id = fromSuggestion ?? fromDraft;
			if (id) {
				this._submissions.push({ resource: s.session, text: s.text, id, at: Date.now() });
			}
		}));
		this._register(this._drafts.onDidChangeDraftState(({ draft, state }) => {
			const entry = draft.owner === NAP_OWNER ? this._entryForResource(draft.session) : undefined;
			const report = entry && reportForDraftState(draft, state);
			if (entry && report) {
				this._report(entry, report);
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
			if (entry && report) {
				this._report(entry, report, true);
			}
			this._updateMark(resolution.draft.session);
		}));
		this._register(this._observer.onDidChangeActiveSessions(() => this._presenceScheduler.schedule()));
		this._register(this._hostService.onDidChangeFocus(() => this._presenceScheduler.schedule()));
		this._register(this._observer.onDidChangeSessions(() => this._sessionsScheduler.schedule()));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(NextActionPredictionEnabledSettingId) || e.affectsConfiguration(NextActionPredictionHarnessAnswerQuestionsSettingId) || e.affectsConfiguration(NextActionPredictionHarnessApplySteersSettingId)) {
				this._syncActivityCapture();
				this._presenceScheduler.schedule();
				this._sessionsScheduler.schedule();
			}
		}));

		this._widgets.getAllWidgets().forEach(w => this._bindWidget(w));
		this._register(this._widgets.onDidAddWidget(w => this._bindWidget(w)));
		this._register(this._widgets.onDidRemoveWidget(w => this._widgetListeners.deleteAndDispose(w)));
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
		return !!connection.nextActionPrediction && supportsAgentHostNextActionPrediction(connection.initializeResult.get());
	}

	/**
	 * Whether this window sends its own data for the chat (the user's moves, other sessions, edit decisions): only under
	 * VS Code's own opt-in, never merely because the session's stored policy has the runtime active (RUNTIME.md 10.3).
	 */
	private _takesClientData(entry: ChatEntry): boolean {
		const on = (id: string) => this._configurationService.getValue<boolean>(id) === true;
		return this._supports(entry.connection) && sendsNextActionPredictionClientData(entry.state, {
			// The user's own opt-in, as the agent host reads it: neither a default nor an experiment opts the user in.
			enabled: inspectValue<boolean>(this._configurationService, NextActionPredictionEnabledSettingId)?.[0] === true,
			answerQuestions: on(NextActionPredictionHarnessAnswerQuestionsSettingId),
			applySteers: on(NextActionPredictionHarnessApplySteersSettingId),
		});
	}

	private _watchConnection(connection: IAgentConnection): void {
		if (this._connections.has(connection) || !connection.nextActionPrediction) {
			return;
		}
		const store = new DisposableStore();
		store.add(connection.nextActionPrediction.onDidChange(snapshot => this._onSnapshot(connection, snapshot)));
		// A new connection (an initialize, or a reconnect): the host dropped this window's presence and drafts, so send
		// them again, the drafts with new versions, and re-read (CLIENTS.md 3.14).
		const reconnected = () => {
			this._generations.set(connection, (this._generations.get(connection) ?? 0) + 1);
			this._lastPresence.delete(connection);
			this._resendDrafts.add(connection);
			// A restarted host counts its publishes from the start again.
			for (const entry of this._entries.values()) {
				if (entry.connection === connection) {
					entry.seq = -1;
				}
			}
			void this._list(connection);
			this._presenceScheduler.schedule();
		};
		store.add(autorun(reader => {
			const result = connection.initializeResult.read(reader);
			if (result && supportsAgentHostNextActionPrediction(result)) {
				reconnected();
			}
		}));
		let wasAvailable = connection.connectionAvailable?.get() ?? true;
		if (connection.connectionAvailable) {
			store.add(autorun(reader => {
				const available = connection.connectionAvailable!.read(reader);
				if (available && !wasAvailable && this._supports(connection)) {
					reconnected();
				}
				wasAvailable = available;
			}));
		}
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
				this._onSnapshot(connection, snapshot);
			} else {
				this._forget(chat, connection);
			}
		} catch (error) {
			this._logService.trace('[NAP] get failed', error);
		}
	}

	/**
	 * Reads every chat the host serves, rather than waiting for its push on connect, which can come before this
	 * window listens: a session served but inactive must read as served (CLIENTS.md 6.10). Chats it no longer serves
	 * are forgotten.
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
			this._onSnapshot(connection, snapshot);
		}
	}

	/** The host doesn't serve the chat (any more): nothing on offer here, and not served. */
	private _forget(chat: string, connection: IAgentConnection): void {
		const entry = this._entries.get(chat);
		if (!entry || entry.connection !== connection) {
			return;
		}
		const resource = this._resourceFor(entry);
		entry.suggestions = [];
		entry.state = undefined;
		if (resource) {
			this._render(entry, resource, undefined);
			agentHostNextActionPredictionRegistry.setServed(resource, false);
		}
		this._entries.delete(chat);
		this._syncActivityCapture();
	}

	private _entryForResource(resource: URI): ChatEntry | undefined {
		const binding = agentHostNextActionPredictionRegistry.forResource(resource);
		return binding ? this._entries.get(binding.chat) : undefined;
	}

	/** The chat-session resource that shows a chat: the one a handler bound, else the session's own. */
	private _resourceFor(entry: ChatEntry): URI | undefined {
		return agentHostNextActionPredictionRegistry.forChat(entry.chat)?.resource ?? this._connectionsService?.findSessionResource(URI.parse(entry.session));
	}

	private _onSnapshot(connection: IAgentConnection, snapshot: IAgentHostNextActionPredictionSnapshot): void {
		let entry = this._entries.get(snapshot.chat);
		if (!entry || entry.connection !== connection) {
			entry = new ChatEntry(snapshot.chat, snapshot.session, connection);
			this._entries.set(snapshot.chat, entry);
		}
		const tookClientData = this._takesClientData(entry);
		const changed = entry.accept(snapshot);
		const resource = this._resourceFor(entry);
		// Served whether or not it is active (a policy, flag or arm may keep it off) (CLIENTS.md 6.10).
		if (resource) {
			agentHostNextActionPredictionRegistry.setServed(resource, !!entry.state?.owned);
		}
		if (!changed || !resource) {
			return;
		}
		this._render(entry, resource, snapshot.suggestionId);
		this._presenceScheduler.schedule();
		this._syncActivityCapture();
		if (this._takesClientData(entry) && !tookClientData) {
			this._sessionsScheduler.schedule();
		}
	}

	/** Whether this window speaks for the chat where several show it: it notifies and lists the other sessions (CLIENTS.md 3.17). */
	private _speaksFor(entry: ChatEntry): boolean {
		return !entry.notifier || entry.notifier === entry.connection.clientId;
	}

	private _render(entry: ChatEntry, resource: URI, aboutId: string | undefined): void {
		const bound = !!agentHostNextActionPredictionRegistry.forChat(entry.chat);
		const userFacing = !!entry.state?.userFacing;
		const reply = userFacing && bound ? entry.reply : undefined;
		const steer = userFacing && bound ? entry.steer : undefined;

		// N2, the reply. A republish of the same reply with the host's request ids now linked sets it again.
		const replySuggestion = reply && toInputSuggestion(reply);
		const replyKey = replySuggestion && JSON.stringify(replySuggestion);
		if (reply && replySuggestion && (reply.id !== entry.replyId || replyKey !== entry.replyKey)) {
			const previous = entry.replyId;
			if (this._suggestions.setSuggestion(NAP_OWNER, resource, replySuggestion)) {
				entry.replyId = reply.id;
				entry.replyKey = replyKey;
			} else {
				// The inputs hold the user's words, which the new reply wouldn't keep (0.6.7 `decide.ts`).
				this._report(entry, { suggestionId: reply.id, action: 'hidden', hiddenReason: 'client_kept_input' });
				// What they keep is the superseded reply, which the runtime no longer has.
				const current = this._suggestions.getSuggestion(resource);
				if (current?.owner === NAP_OWNER && current.id === previous) {
					this._suggestions.setSuggestion(NAP_OWNER, resource, undefined);
				}
				entry.replyId = undefined;
				entry.replyKey = undefined;
			}
		} else if (!reply && entry.replyId) {
			const current = this._suggestions.getSuggestion(resource);
			if (current?.owner === NAP_OWNER && current.id === entry.replyId) {
				this._suggestions.setSuggestion(NAP_OWNER, resource, undefined);
			}
			entry.replyId = undefined;
			entry.replyKey = undefined;
		}

		// N3, the steer.
		if (steer && steer.id !== entry.steerId) {
			this._drafts.setDraft(toDraft(steer, resource));
			entry.steerId = steer.id;
		} else if (!steer && entry.steerId) {
			const id = entry.steerId;
			entry.steerId = undefined;
			// One the user took to edit here stays theirs, with its id, until they send or clear it.
			if (this._drafts.editingDraft(resource)?.id !== id && this._drafts.getDraft(id)) {
				this._drafts.resolveDraft(id, 'expired', { reason: 'withdrawn' });
			}
		}
		this._updateMark(resource);

		// N6, the notification: only for a change about this very steer, from one window (CLIENTS.md 3.7, 3.17).
		if (steer && aboutId === steer.id && this._speaksFor(entry) && !this._notified.has(steer.id)) {
			this._notified.add(steer.id);
			void this._notify(entry, resource, steer);
		}
	}

	private _updateMark(resource: URI): void {
		const draft = this._drafts.getDrafts(resource).find(d => d.owner === NAP_OWNER);
		chatSessionAttentionRegistry.set(NAP_OWNER, resource, draft ? { icon: Codicon.commentDraft, tooltip: steerSummary({ reason: draft.detail, text: draft.text }) } : undefined);
	}

	private async _notify(entry: ChatEntry, resource: URI, steer: IAgentHostNextActionSuggestion): Promise<void> {
		if (this._configurationService.getValue<boolean>(NextActionPredictionNotificationsSettingId) === false) {
			return;
		}
		const report = (notification: NonNullable<IAgentHostNextActionPredictionReport['notification']>) => this._report(entry, { suggestionId: steer.id, action: 'notification', notification }, true);
		if (this._observer.activeSessions.some(a => isEqual(a.resource, resource) && a.windowFocused)) {
			report({ state: 'skipped', reason: 'sessionShown' });
			return;
		}
		try {
			const info = (await this._observer.getSessions()).find(i => isEqual(i.resource, resource));
			const result = await this._attention.notify(NAP_OWNER, resource, { ...(info?.title ? { title: info.title } : {}), body: steerSummary(steer) });
			if (!result.shown) {
				report({ state: 'skipped', ...(result.reason ? { reason: result.reason } : {}) });
				return;
			}
			report({ state: 'shown' });
			const shownAt = Date.now();
			const clicked = await result.clicked;
			report({ state: clicked ? 'clicked' : 'dismissed', afterMs: Date.now() - shownAt });
		} catch (error) {
			this._logService.warn('[NAP] steer notification failed', error);
		}
	}

	private _onSuggestionState(e: IChatInputSuggestionEvent): void {
		if (e.owner !== NAP_OWNER) {
			return;
		}
		const entry = this._entryForResource(e.session);
		if (!entry) {
			return;
		}
		if (e.state === 'accepted' || e.state === 'partiallyAccepted') {
			this._taken.set(e.id, (this._taken.get(e.id) ?? 0) + (e.acceptedChars ?? 0));
		}
		const report = reportForSuggestionState(e);
		if (report) {
			// The page acted on, by the form field it answers: a structured question's only (section 2.5.1).
			const answers = entry.suggestions.find(s => s.id === e.id)?.answers;
			const field = e.questionIndex !== undefined && answers?.request === 'elicitation' ? answers.questionIds?.[e.questionIndex] : undefined;
			this._report(entry, { ...report, ...(field ? { field } : {}) }, e.state === 'accepted' || e.state === 'partiallyAccepted');
		}
	}

	/** Once per action per suggestion id, unless `repeatable`; never for a session the user doesn't see suggestions for. */
	private _report(entry: ChatEntry, report: IAgentHostNextActionPredictionReport, repeatable = false): void {
		if (!entry.state?.userFacing || !entry.connection.nextActionPrediction) {
			return;
		}
		const key = `${report.suggestionId}\u0000${report.action}\u0000${report.hiddenReason ?? ''}\u0000${report.field ?? ''}`;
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
	 * The suggestion a message the window is sending came from (CLIENTS.md 3.9). A send the chat service accepted
	 * before the message was built carries its submission; a queued or steering message is built first, from the
	 * services' state of the moment: the steer being edited, else the reply Tab took into the input.
	 */
	attributionFor(resource: URI, text: string, _kind: AgentHostNextActionPredictionSendKind): string | undefined {
		const now = Date.now();
		while (this._submissions.length && now - this._submissions[0].at > SUBMISSION_ATTRIBUTION_MS) {
			this._submissions.shift();
		}
		const recorded = this._submissions.findIndex(s => isEqual(s.resource, resource) && norm(s.text) === norm(text));
		if (recorded >= 0) {
			return this._submissions.splice(recorded, 1)[0].id;
		}
		const entry = this._entryForResource(resource);
		if (!entry?.state?.userFacing) {
			return undefined;
		}
		const current = this._suggestions.getSuggestion(resource);
		const chars = current?.owner === NAP_OWNER ? this._taken.get(current.id) : undefined;
		const reply = current && chars !== undefined ? replyIdForSend(text, { id: current.id, inputAfterTake: current.text ?? '', acceptedChars: chars }) : undefined;
		if (reply) {
			return reply;
		}
		const draft = this._drafts.editingDraft(resource);
		return draft?.owner === NAP_OWNER ? draft.id : undefined;
	}

	// ---- an edited steer's input emptied: `cleared` (CLIENTS.md 6.6 N3) ----

	private _bindWidget(w: IChatWidget): void {
		if (this._widgetListeners.has(w)) {
			return;
		}
		this._widgetListeners.set(w, w.inputEditor.onDidChangeModelContent(() => {
			const resource = w.viewModel?.sessionResource;
			const draft = resource && this._drafts.editingDraft(resource);
			if (!resource || draft?.owner !== NAP_OWNER || w.inputEditor.getModel()?.getValue().trim()) {
				return;
			}
			const id = draft.id;
			const check = new RunOnceScheduler(() => {
				this._clearedChecks.deleteAndDispose(id);
				const entry = this._entryForResource(resource);
				if (entry && this._drafts.editingDraft(resource)?.id === id && !w.inputEditor.getModel()?.getValue().trim()) {
					this._report(entry, { suggestionId: id, action: 'cleared' });
					this._drafts.resolveDraft(id, 'expired', { reason: 'cleared' });
				}
			}, CLEARED_SETTLE_MS);
			this._clearedChecks.set(id, check);
			check.schedule();
		}));
	}

	// ---- presence (CLIENTS.md 3.11, 6.7) ----

	private _sendPresence(force: boolean): void {
		const byConnection = new Map<IAgentConnection, IAgentHostNextActionPredictionPresence[]>();
		const focused = this._hostService.hasFocus;
		for (const entry of this._entries.values()) {
			const resource = agentHostNextActionPredictionRegistry.forChat(entry.chat)?.resource;
			// A harness session that applies steers needs the window's input and its focus too: the guardrail (CLIENTS.md 4.8).
			// One this window sends its data for needs it so that one window speaks for it (section 3.17); the host passes the
			// runtime only a viewer's presence.
			if (!(entry.state?.userFacing || entry.state?.harness.applySteers || this._takesClientData(entry)) || !resource || !this._supports(entry.connection)) {
				continue;
			}
			const active = this._observer.activeSessions.find(a => isEqual(a.resource, resource));
			const list = byConnection.get(entry.connection) ?? [];
			const draft = this._resendDrafts.has(entry.connection) ? this._draftOf(resource) : undefined;
			list.push({ ...presenceFor(entry.chat, active, focused), ...(draft ? { draft } : {}) });
			byConnection.set(entry.connection, list);
		}
		for (const connection of byConnection.keys()) {
			this._resendDrafts.delete(connection);
		}
		for (const [connection, presence] of byConnection) {
			const key = JSON.stringify(presence);
			if (!force && this._lastPresence.get(connection) === key) {
				continue;
			}
			this._lastPresence.set(connection, key);
			connection.nextActionPrediction!.updatePresence(presence)
				.catch(error => this._logService.trace('[NAP] presence dropped', error));
		}
	}

	/** The window's unsent composer text for a session. */
	private _draftOf(resource: URI): string | undefined {
		const widget = this._widgets.getAllWidgets().find(w => w.viewModel && isEqual(w.viewModel.sessionResource, resource));
		return widget?.inputEditor.getModel()?.getValue() || undefined;
	}

	// ---- activity (CLIENTS.md 3.12) ----

	private _syncActivityCapture(): void {
		if (![...this._entries.values()].some(e => this._takesClientData(e))) {
			this._activity.clear();
			this._activityQueue = [];
			this._activityFlusher.cancel();
			return;
		}
		if (this._activity.value) {
			return;
		}
		const store = new DisposableStore();
		store.add(this._activityCapture.onDidRecord(e => this._enqueueActivity(e)));
		store.add(this._activityCapture.start());
		store.add(toDisposable(() => this._activityFlusher.cancel()));
		this._activity.value = store;
	}

	private _enqueueActivity(e: IUserActivityEvent): void {
		this._activityQueue.push(toActivityEvent(e));
		if (this._activityQueue.length > ACTIVITY_MAX_QUEUE) {
			this._activityQueue.splice(0, this._activityQueue.length - ACTIVITY_MAX_QUEUE);
		}
		if (this._activityQueue.length >= ACTIVITY_FLUSH_SIZE) {
			this._flushActivity();
		} else if (!this._activityFlusher.isScheduled()) {
			this._activityFlusher.schedule();
		}
	}

	private _flushActivity(): void {
		this._activityFlusher.cancel();
		const events = this._activityQueue;
		this._activityQueue = [];
		if (!events.length) {
			return;
		}
		// Once to each host: the host sends them once to each runtime, which fans them out to its sessions.
		const connections = new Set([...this._entries.values()].filter(e => this._takesClientData(e)).map(e => e.connection));
		for (const connection of connections) {
			// The window, as the host knows it: its connection.
			connection.nextActionPrediction!.reportActivity(events.map(e => ({ ...e, window: connection.clientId })))
				.catch(error => this._logService.trace('[NAP] activity dropped', error));
		}
	}

	// ---- other sessions (CLIENTS.md 3.19) ----

	private async _reportSessionsForAll(): Promise<void> {
		for (const entry of this._entries.values()) {
			if (this._takesClientData(entry) && agentHostNextActionPredictionRegistry.forChat(entry.chat) && this._speaksFor(entry)) {
				try {
					await this._reportSessions(entry);
				} catch (error) {
					this._logService.trace('[NAP] reportSessions failed', error);
				}
			}
		}
	}

	private async _reportSessions(entry: ChatEntry): Promise<void> {
		const nap = entry.connection.nextActionPrediction!;
		const chat = URI.parse(entry.chat);
		const infos = (await this._observer.getSessions(Date.now() - 30 * DAY)).filter(i => !isRuntimeSession(i));
		const includeUnsentInput = this._configurationService.getValue<boolean>(NextActionPredictionIncludeUnsentInputSettingId) !== false;
		await reportOutsideSessions(params => nap.reportSessions(chat, params), infos, (info, from) => this._readTranscript(info, from, includeUnsentInput), this._unreadable);
	}

	/** The part of a session's log the runtime wants, as much as fits in one call; a log too short for the tail is sent whole. */
	private async _readTranscript(info: IChatSessionObservedInfo, wantedFrom: number, includeUnsentInput: boolean): Promise<IAgentHostNextActionOutsideTranscript | undefined> {
		try {
			const transcript = await this._observer.observe(info.resource);
			try {
				const events = transcript.events;
				const from = wantedFrom > 0 && events.length >= wantedFrom ? wantedFrom : 0;
				return fitTranscript(info.resource.toString(), info.lastActivityAt, from, events.slice(from).map(e => toOutsideSessionEvent(e, includeUnsentInput)));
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
			if (resource) {
				chatSessionAttentionRegistry.set(NAP_OWNER, resource, undefined);
			}
		}
		super.dispose();
	}
}
