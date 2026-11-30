/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotSession, NextActionActivityEvent, NextActionEditDecision, NextActionPredictionChangedData, NextActionPredictionEffectiveState, NextActionPredictionGetResult, NextActionPredictionOptions, NextActionPredictionReportInteractionRequest, NextActionPredictionUpdateInputRequest, NextActionPredictionUpdatePresenceRequest, NextActionSuggestion } from '@microsoft/copilot-sdk';
import { raceTimeout } from '../../../../base/common/async.js';
import { localize } from '../../../../nls.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import type { ILogService } from '../../../log/common/log.js';
import type { IAgentNextActionPrediction, IAgentNextActionPredictionChange } from '../../common/agent.js';
import { NextActionPredictionMessageSource, withNextActionPredictionSteer } from '../../common/meta/agentNextActionPredictionMeta.js';
import type { ISessionDatabase } from '../../common/sessionDataService.js';
import { MessageKind, type Message } from '../../common/state/sessionState.js';
import { AgentHostNextActionPredictionCheckEveryMinutesConfigKey, AgentHostNextActionPredictionCheckEveryRequestsConfigKey, AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionIntentionConfigKey, AgentHostNextActionPredictionModelConfigKey, AgentHostNextActionPredictionReasoningEffortConfigKey, AgentHostNextActionPredictionReplyConfigKey, AgentHostNextActionPredictionSteerConfigKey, AgentHostNextActionPredictionSummarizerModelConfigKey, AgentHostNextActionPredictionWorkIqConfigKey, type IAgentHostConfiguredValue } from '../../common/agentHostSchema.js';
import { isFileEditPath } from '../fileEditPath.js';
import { sendsNextActionPredictionClientData, type AgentHostNextActionPredictionInput, type IAgentHostNextActionActivityEvent, type IAgentHostNextActionPredictionPresence, type IAgentHostNextActionPredictionReport, type IAgentHostNextActionPredictionSessionsRequest, type IAgentHostNextActionPredictionSessionsResult, type IAgentHostNextActionPredictionState, type IAgentHostNextActionPredictionSuggestRequest, type IAgentHostNextActionPredictionSuggestResult, type IAgentHostNextActionSuggestion } from '../../common/agentHostNextActionPrediction.js';

// Next Action Prediction from the Copilot runtime (CLIENTS.md 6.4): the only place in the agent host that calls
// `session.rpc.nextActionPrediction.*`. One bridge per SDK session keeps the session's snapshot, maps the runtime's
// request and turn ids to the host's, and forwards what the host's clients report; the hub routes the clients' calls
// to the bridges by chat.

type NextActionPredictionRpc = CopilotSession['rpc']['nextActionPrediction'];
type ReportSessionsRequest = Parameters<NextActionPredictionRpc['reportSessions']>[0];
type ReportActivityRequest = Parameters<NextActionPredictionRpc['reportActivity']>[0];

/** The parts of an SDK session the bridge uses. */
export interface ICopilotNextActionPredictionSession {
	readonly rpc: {
		readonly nextActionPrediction: Pick<NextActionPredictionRpc, 'get' | 'suggest' | 'reportInteraction' | 'updateInput' | 'updatePresence' | 'reportActivity' | 'reportSessions'>;
		readonly options: Pick<CopilotSession['rpc']['options'], 'update'>;
	};
}

/** A root `user.message` that is a steer Next Action Prediction applied: never the user's own message. */
export function isNextActionPredictionSteer(event: { readonly type: string; readonly agentId?: string; readonly data?: unknown }): boolean {
	const source = event.type === 'user.message' ? (event.data as { readonly source?: unknown } | undefined)?.source : undefined;
	return !event.agentId && typeof source === 'string' && source.toLowerCase() === NextActionPredictionMessageSource;
}

/** The text without the model-only note the runtime appends for the agent (CLIENTS.md 4.5): never shown. */
export function withoutModelNote(text: string): string {
	return text.replace(/\s*<system_reminder>[\s\S]*?<\/system_reminder>\s*$/, '');
}

/**
 * An applied steer as the message of its own turn, as the user's steering starts one (CLIENTS.md 4.4): its text alone,
 * never the note for the model (4.5), from the user's assistant rather than the user, so it has none of the user's
 * authority, and marked so clients label it "Steered by your assistant".
 */
export function appliedSteerMessage(text: string): Message {
	return { text: withoutModelNote(text), origin: { kind: MessageKind.Agent }, _meta: withNextActionPredictionSteer(undefined) };
}

/** Whether an `ask_user` result's tool telemetry says Next Action Prediction answered it (`answered_by`). */
export function isAnsweredByNextActionPredictionTelemetry(toolTelemetry: unknown): boolean {
	const t = toolTelemetry as { readonly answered_by?: unknown; readonly properties?: { readonly answered_by?: unknown } } | undefined;
	return (t?.properties?.answered_by ?? t?.answered_by) === 'next_action_prediction';
}

/**
 * An `ask_user` call Next Action Prediction answered, labeled with its answer: the result's text without the note for
 * the model and the runtime's "User responded:" or "User selected:" (as the CLI shows it, `timelineDisplay.tsx`).
 */
export function answeredByAssistantMessage(resultContent?: string): string {
	const answer = resultContent === undefined ? '' : withoutModelNote(resultContent).replace(/^User (?:responded|selected):\s*/, '').trim();
	return answer
		? localize('nextActionPrediction.answeredByAssistantWith', "Answered by your assistant: {0}", answer)
		: localize('nextActionPrediction.answeredByAssistant', "Answered by your assistant");
}

/** How long an answer waits for the `used` report that links it to its suggestion (CLIENTS.md 3.9). */
export const USED_REPORT_TIMEOUT_MS = 1000;

/** A root config key the user's settings write a Next Action Prediction option through. */
export type NextActionPredictionOptionConfigKey =
	| typeof AgentHostNextActionPredictionEnabledConfigKey
	| typeof AgentHostNextActionPredictionReplyConfigKey
	| typeof AgentHostNextActionPredictionSteerConfigKey
	| typeof AgentHostNextActionPredictionModelConfigKey
	| typeof AgentHostNextActionPredictionSummarizerModelConfigKey
	| typeof AgentHostNextActionPredictionReasoningEffortConfigKey
	| typeof AgentHostNextActionPredictionIntentionConfigKey
	| typeof AgentHostNextActionPredictionWorkIqConfigKey
	| typeof AgentHostNextActionPredictionCheckEveryRequestsConfigKey
	| typeof AgentHostNextActionPredictionCheckEveryMinutesConfigKey;

/** A root config key of VS Code's opt-in to a harness: on when it is `true`. */
export type NextActionPredictionHarnessConfigKey = typeof AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey | typeof AgentHostNextActionPredictionHarnessApplySteersConfigKey;

/**
 * Each of the user's settings that writes a Next Action Prediction option: its root config key and the option's path.
 * `reset` is the option's documented default, which an update writes when the user removes the setting, since an
 * options update can't clear a field; an option without one keeps its value until the session is created or resumed.
 */
const nextActionPredictionOptionSettings: readonly { readonly key: NextActionPredictionOptionConfigKey; readonly path: readonly string[]; readonly reset?: boolean | number }[] = [
	{ key: AgentHostNextActionPredictionEnabledConfigKey, path: ['enabled'], reset: false },
	{ key: AgentHostNextActionPredictionReplyConfigKey, path: ['actions', 'reply'], reset: true },
	{ key: AgentHostNextActionPredictionSteerConfigKey, path: ['actions', 'steer'], reset: true },
	{ key: AgentHostNextActionPredictionModelConfigKey, path: ['model'] },
	{ key: AgentHostNextActionPredictionSummarizerModelConfigKey, path: ['summarizerModel'] },
	{ key: AgentHostNextActionPredictionReasoningEffortConfigKey, path: ['reasoningEffort'] },
	{ key: AgentHostNextActionPredictionIntentionConfigKey, path: ['intention'] },
	{ key: AgentHostNextActionPredictionWorkIqConfigKey, path: ['workIq'], reset: false },
	{ key: AgentHostNextActionPredictionCheckEveryRequestsConfigKey, path: ['checkEvery', 'requests'], reset: 20 },
	{ key: AgentHostNextActionPredictionCheckEveryMinutesConfigKey, path: ['checkEvery', 'minutes'], reset: 5 },
];

function optionAt(options: object | undefined, path: readonly string[]): unknown {
	let value: unknown = options;
	for (const part of path) {
		value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
	}
	return value;
}

function setOptionAt(options: Record<string, unknown>, path: readonly string[], value: unknown): void {
	let parent = options;
	for (const part of path.slice(0, -1)) {
		parent = (parent[part] ??= {}) as Record<string, unknown>;
	}
	parent[path[path.length - 1]] = value;
}

/**
 * What a Copilot session asks of Next Action Prediction on create and resume: only what the user set, no client
 * default, so the runtime applies its own defaults, flags and arms (CLIENTS.md 3.1). Nothing when the user set nothing,
 * so the runtime reads the session as not asking (`not_requested`). `configured` reads a root key mirrored with
 * `configuredOnly`; `harnessOn` whether VS Code opted in to a harness.
 */
export function nextActionPredictionOptions(configured: (key: NextActionPredictionOptionConfigKey) => IAgentHostConfiguredValue<unknown> | undefined, harnessOn: (key: NextActionPredictionHarnessConfigKey) => boolean): NextActionPredictionOptions | undefined {
	const options: Record<string, unknown> = {};
	for (const { key, path } of nextActionPredictionOptionSettings) {
		const value = configured(key)?.value;
		if (value !== undefined) {
			setOptionAt(options, path, value);
		}
	}
	const answerQuestions = harnessOn(AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey);
	const applySteers = harnessOn(AgentHostNextActionPredictionHarnessApplySteersConfigKey);
	if (answerQuestions || applySteers) {
		options.harness = { ...(answerQuestions ? { answerQuestions: true } : {}), ...(applySteers ? { applySteers: true } : {}) };
	}
	return Object.keys(options).length ? options as NextActionPredictionOptions : undefined;
}

/**
 * The `options.update` patch for a change of the user's settings: each option whose setting changed since the host
 * last applied them, with its value, false included, since the runtime merges the patch (an absent field keeps its
 * value). A removed setting writes the option's documented default where it has one. Options that didn't change
 * aren't written: another client of the session may have set them (CLIENTS.md 3.1).
 */
export function nextActionPredictionOptionsUpdate(applied: NextActionPredictionOptions | undefined, now: NextActionPredictionOptions | undefined): NextActionPredictionOptions | undefined {
	const update: Record<string, unknown> = {};
	for (const { path, reset } of nextActionPredictionOptionSettings) {
		const before = optionAt(applied, path);
		const after = optionAt(now, path);
		if (before === after) {
			continue;
		}
		if (after !== undefined) {
			setOptionAt(update, path, after);
		} else if (reset !== undefined) {
			setOptionAt(update, path, reset);
		}
	}
	// Create and resume send a harness only while VS Code opts in to it: an absent one reads as off.
	for (const path of [['harness', 'answerQuestions'], ['harness', 'applySteers']]) {
		const before = optionAt(applied, path) === true;
		const after = optionAt(now, path) === true;
		if (before !== after) {
			setOptionAt(update, path, after);
		}
	}
	return Object.keys(update).length ? update as NextActionPredictionOptions : undefined;
}

/** Orders every publish of this host process, so a window takes a republish of the same `(epoch, revision)`. */
let publishSeq = 0;

/**
 * One session's open suggestions, as the host last accepted them (CLIENTS.md 3.2): a snapshot replaces the current one
 * only when its `(epoch, revision)` is greater, compared as a pair, so a late `get` never resurrects a withdrawn
 * suggestion and a resume's higher epoch wins over any revision of the old one.
 */
export class NextActionPredictionSnapshot {
	epoch = -1;
	revision = -1;
	suggestions: readonly NextActionSuggestion[] = [];

	/** True when what to render changed. Only a `get` result carries `active`. */
	accept(next: Pick<NextActionPredictionGetResult, 'epoch' | 'revision' | 'suggestions'> & { readonly active?: boolean }): boolean {
		if (next.active === false) {
			// No engine: render nothing, keep the high-water mark (the next start has a higher, persisted epoch).
			const had = this.suggestions.length > 0;
			this.suggestions = [];
			return had;
		}
		const newer = next.epoch > this.epoch || (next.epoch === this.epoch && next.revision > this.revision);
		if (!newer) {
			return false;
		}
		this.epoch = next.epoch;
		this.revision = next.revision;
		this.suggestions = next.suggestions;
		return true;
	}
}

interface IPresenceEntry {
	readonly presence: IAgentHostNextActionPredictionPresence;
	/** When the client last reported its window focused with the chat shown, for picking the notifier. */
	readonly focusedWithChatAt: number;
	readonly reportedAt: number;
}

/**
 * Every client's presence for one chat as the one report the runtime takes per connection (CLIENTS.md 3.17): focused
 * when any window is, visible when any shows it, and the input focus, window kind and label of the window that stands
 * for the rest: a focused window showing the chat, else the window that most recently had focus with it, else any.
 */
export function aggregateNextActionPresence(entries: readonly IPresenceEntry[]): NextActionPredictionUpdatePresenceRequest | undefined {
	if (!entries.length) {
		return undefined;
	}
	const byRecency = [...entries].sort((a, b) => b.focusedWithChatAt - a.focusedWithChatAt || b.reportedAt - a.reportedAt);
	const chosen = byRecency.find(e => e.presence.clientFocused && e.presence.sessionVisible)
		?? byRecency.find(e => e.presence.sessionVisible)
		?? byRecency.find(e => e.presence.clientFocused)
		?? byRecency[0];
	const p = chosen.presence;
	return {
		clientFocused: entries.some(e => e.presence.clientFocused),
		sessionVisible: entries.some(e => e.presence.sessionVisible),
		inputFocused: p.clientFocused && p.inputFocused,
		...(p.windowKind ? { windowKind: p.windowKind } : {}),
		...(p.shownIn !== undefined ? { shownIn: p.shownIn } : {}),
	};
}

/**
 * The client whose window notifies of a new steer and lists the other sessions (CLIENTS.md 3.17): of the windows
 * that show the chat, the one that last had focus with it on screen, else the most recently focused of them, else the
 * one that reported last.
 */
export function pickNextActionNotifier(entries: ReadonlyMap<string, IPresenceEntry>, focusedAt: (clientId: string) => number | undefined = () => undefined): string | undefined {
	let best: [string, number] | undefined;
	for (const [clientId, entry] of entries) {
		if (entry.focusedWithChatAt > 0 && (!best || entry.focusedWithChatAt > best[1])) {
			best = [clientId, entry.focusedWithChatAt];
		}
	}
	if (best) {
		return best[0];
	}
	for (const clientId of entries.keys()) {
		const at = focusedAt(clientId);
		if (at !== undefined && (!best || at > best[1])) {
			best = [clientId, at];
		}
	}
	if (best) {
		return best[0];
	}
	// None of them had focus yet: the one that reported last, so that still only one notifies.
	for (const [clientId, entry] of entries) {
		if (!best || entry.reportedAt > best[1]) {
			best = [clientId, entry.reportedAt];
		}
	}
	return best?.[0];
}

/** What VS Code's own settings say of a session it shows: whether it shows suggestions at all, and sends typed text. */
export interface ICopilotNextActionPredictionClientSettings {
	/** `chat.nextActionPrediction.enabled`: off, VS Code renders nothing and reports nothing as a viewer (RUNTIME.md 10.3). */
	readonly shown: boolean;
	/** `chat.nextActionPrediction.includeUnsentInput`. */
	readonly includeUnsentInput: boolean;
	/** `chat.nextActionPrediction.harness.answerQuestions` and `.applySteers`: VS Code's own opt-in to a harness. */
	readonly answerQuestions: boolean;
	readonly applySteers: boolean;
}

/**
 * The runtime's interaction id of the request whose edits of the file at `uri` an edit decision is about: the turn that
 * last edited it, or undefined when the host can't tell.
 */
export type NextActionPredictionEditRequestResolver = (uri: string) => Promise<string | undefined>;

/**
 * The runtime's interaction id of the turn whose edits of the file at `resource` an edit decision is about: the turn of
 * the file's last recorded edit (keeping or undoing its changes records them under the same turn). `interactionIdsByTurn`
 * knows each turn by the host's turn id and by its `user.message`'s event id, as history names turns; a turn from an
 * earlier host process is found by the event id its database recorded. Undefined when no edit of the file is recorded,
 * or the host doesn't know its turn's interaction.
 */
export async function editDecisionRequestId(db: Pick<ISessionDatabase, 'getAllFileEdits' | 'getTurnEventId'>, interactionIdsByTurn: ReadonlyMap<string, string>, resource: URI): Promise<string | undefined> {
	const last = (await db.getAllFileEdits()).findLast(record => isFileEditPath(record.filePath, resource));
	if (!last) {
		return undefined;
	}
	const known = interactionIdsByTurn.get(last.turnId);
	if (known) {
		return known;
	}
	const eventId = await db.getTurnEventId(last.turnId);
	return eventId !== undefined ? interactionIdsByTurn.get(eventId) : undefined;
}

export function composerInputId(clientId: string): string {
	return `ahp-draft:${clientId}`;
}

export function answerInputId(clientId: string, runtimeRequestId: string, questionId: string): string {
	return `ahp-answer:${clientId}:${runtimeRequestId}:${questionId}`;
}

interface ITrackedInput {
	readonly clientId: string;
	readonly request: NextActionPredictionUpdateInputRequest;
}

interface IRequestLink {
	readonly ahpId: string;
	readonly questionIds?: readonly string[];
}

function isMethodNotFound(error: unknown): boolean {
	const code = (error as { code?: unknown } | undefined)?.code;
	return code === -32601 || /method not found|unknown method/i.test(String((error as Error | undefined)?.message ?? error));
}

/**
 * One SDK session's Next Action Prediction. Created when the session has an effective state (its options mention
 * Next Action Prediction and the runtime has it) or when the user turns a setting on for a live session.
 */
export class CopilotNextActionPredictionBridge extends Disposable {
	private readonly _snapshot = new NextActionPredictionSnapshot();
	private _state: NextActionPredictionEffectiveState | undefined;
	/** The runtime lacks the Next Action Prediction methods: the session reads as not served until it relaunches. */
	private _unsupported = false;
	private _started = false;
	private _publishedOnce = false;
	private _seq = 0;
	private _lastSuggestionId: string | undefined;
	private _focusedAt: (clientId: string) => number | undefined = () => undefined;
	/** Edit decisions reach the runtime in the order the user made them, though each first looks up its request. */
	private _editDecisions: Promise<void> = Promise.resolve();
	private _clientSettingsKey: string;

	private readonly _used = new Map<string, Promise<unknown>>();
	private readonly _runtimeToAhp = new Map<string, IRequestLink>();
	private readonly _ahpToRuntime = new Map<string, string>();
	private readonly _turnByInteraction = new Map<string, string>();

	private readonly _presence = new Map<string, IPresenceEntry>();
	private _lastPresenceKey: string | undefined;
	private readonly _inputs = new Map<string, ITrackedInput>();
	/** Inputs whose last update the runtime got carried text. */
	private readonly _textHeld = new Set<string>();
	private _lastVersion = 0;

	private readonly _onDidChange = this._register(new Emitter<IAgentNextActionPredictionChange>());
	readonly onDidChange: Event<IAgentNextActionPredictionChange> = this._onDidChange.event;

	constructor(
		readonly chat: URI,
		/** Identifies the runtime connection, so activity reaches each runtime once. */
		readonly runtime: object,
		private readonly _session: ICopilotNextActionPredictionSession,
		onChanged: Event<NextActionPredictionChangedData>,
		state: NextActionPredictionEffectiveState | undefined,
		private readonly _clientSettings: () => ICopilotNextActionPredictionClientSettings,
		private readonly _logService: ILogService,
		private readonly _editRequestOf: NextActionPredictionEditRequestResolver = async () => undefined,
	) {
		super();
		this._state = state;
		this._clientSettingsKey = JSON.stringify(_clientSettings());
		// Subscribe first, then `get` (CLIENTS.md 3.1): the newer of the two wins.
		this._register(onChanged(data => {
			if (this._snapshot.accept(data)) {
				this._lastSuggestionId = data.suggestionId;
				this._publish(data.suggestionId);
			}
		}));
	}

	/** Whether the runtime serves the session at all; a policy, flag or arm may still keep it inactive. */
	get owned(): boolean {
		return !this._unsupported && !!this._state && this._state.reason !== 'remote_session';
	}

	/** The runtime offers suggestions to clients, and VS Code shows them. */
	get userFacing(): boolean {
		return this.owned && !!this._state?.userFacing && this._clientSettings().shown;
	}

	/** VS Code's settings changed: what it shows, reports and sends follows them. */
	clientSettingsChanged(): void {
		const key = JSON.stringify(this._clientSettings());
		if (key === this._clientSettingsKey) {
			return;
		}
		this._clientSettingsKey = key;
		if (this._publishedOnce) {
			this._publish(undefined);
		}
		this._resendPresenceAndInputs();
	}

	get state(): IAgentHostNextActionPredictionState {
		const s = this._state;
		return {
			owned: this.owned,
			active: this.owned && !!s?.active,
			userFacing: this.userFacing,
			...(s?.reason ? { reason: s.reason } : {}),
			harness: { answerQuestions: this.owned && !!s?.harness.answerQuestions, applySteers: this.owned && !!s?.harness.applySteers },
		};
	}

	/** Typed text reaches the runtime only while VS Code shows suggestions and the user allows it (section 3.13). */
	private get _sendsText(): boolean {
		const settings = this._clientSettings();
		return settings.shown && settings.includeUnsentInput;
	}

	private get _consumesInput(): boolean {
		return this.userFacing || (this.owned && !!this._state?.harness.applySteers);
	}

	/** Whether VS Code sends its own data for the session: the user's moves, other sessions, edit decisions. */
	get takesClientData(): boolean {
		const settings = this._clientSettings();
		return sendsNextActionPredictionClientData(this.state, { enabled: settings.shown, answerQuestions: settings.answerQuestions, applySteers: settings.applySteers });
	}

	/** Reads the snapshot and the settled state, and publishes them. */
	async start(): Promise<void> {
		this._started = true;
		await this._refresh();
	}

	/** Applies a change of the user's settings to the live session, then re-reads its state (CLIENTS.md 3.1). Resolves whether it applied. */
	async updateOptions(nextActionPrediction: NextActionPredictionOptions): Promise<boolean> {
		if (this._unsupported) {
			return false;
		}
		try {
			await this._session.rpc.options.update({ execution: { nextActionPrediction } });
		} catch (error) {
			this._logService.warn('[NAP] options.update failed', error);
			return false;
		}
		this._started = true;
		await this._refresh();
		return true;
	}

	private async _refresh(): Promise<void> {
		let result: NextActionPredictionGetResult;
		try {
			result = await this._session.rpc.nextActionPrediction.get();
		} catch (error) {
			if (isMethodNotFound(error)) {
				this._unsupported = true;
				this._snapshot.suggestions = [];
				this._publish(undefined);
			} else {
				this._logService.trace('[NAP] get failed', error);
			}
			return;
		}
		if (this._store.isDisposed) {
			return;
		}
		const stateChanged = !!result.state && JSON.stringify(result.state) !== JSON.stringify(this._state);
		if (result.state) {
			this._state = result.state;
		}
		const changed = this._snapshot.accept(result);
		// Published at least once, so the windows learn the session is served even while nothing is on offer (CLIENTS.md 6.10).
		if (changed || stateChanged || !this._publishedOnce) {
			this._publish(undefined);
		}
		if (stateChanged) {
			this._resendPresenceAndInputs();
		}
	}

	/** The chat's snapshot with the host's ids, or undefined before the bridge started. */
	snapshot(): IAgentNextActionPredictionChange | undefined {
		return this._started || this._state ? this._project(undefined) : undefined;
	}

	/** When each window last had focus, for picking the notifier among the windows that show this chat. */
	setFocusTimes(focusedAt: (clientId: string) => number | undefined): void {
		this._focusedAt = focusedAt;
	}

	private _publish(suggestionId: string | undefined): void {
		this._publishedOnce = true;
		this._seq = ++publishSeq;
		this._onDidChange.fire(this._project(suggestionId));
	}

	private _project(suggestionId: string | undefined): IAgentNextActionPredictionChange {
		const notifier = pickNextActionNotifier(this._presence, this._focusedAt);
		return {
			chat: this.chat.toString(),
			epoch: Math.max(0, this._snapshot.epoch),
			revision: Math.max(0, this._snapshot.revision),
			suggestions: this.userFacing ? this._snapshot.suggestions.map(s => this._projectSuggestion(s)) : [],
			state: this.state,
			seq: this._seq,
			...(suggestionId ? { suggestionId } : {}),
			...(notifier ? { notifier } : {}),
		};
	}

	private _projectSuggestion(s: NextActionSuggestion): IAgentHostNextActionSuggestion {
		const link = s.answers && this._runtimeToAhp.get(s.answers.requestId);
		const turn = s.forTurnId && this._turnByInteraction.get(s.forTurnId);
		return {
			id: s.id,
			kind: s.kind,
			text: s.text,
			trigger: s.trigger,
			createdAt: s.createdAt,
			...(s.forTurnId ? { forTurnId: turn || s.forTurnId } : {}),
			...(s.answers ? {
				answers: {
					request: s.answers.request,
					requestId: link?.ahpId ?? s.answers.requestId,
					fields: s.answers.fields.map(f => ({
						...(f.field !== undefined ? { field: f.field } : {}),
						...(f.selectedOptions ? { selectedOptions: [...f.selectedOptions] } : {}),
						...(f.text !== undefined ? { text: f.text } : {}),
					})),
					...(link?.questionIds ? { questionIds: [...link.questionIds] } : {}),
				},
			} : {}),
			...(s.continues ? { continues: { ...s.continues } } : {}),
			...(s.applied ? { applied: true } : {}),
			...(s.reason ? { reason: s.reason } : {}),
			...(s.externalInstruction ? { externalInstruction: true } : {}),
		};
	}

	/** Called by the input-request handlers, which mint the AHP id; the question ids are in the carousel's order. */
	linkRequest(runtimeRequestId: string | undefined, ahpRequestId: string, questionIds?: readonly string[]): void {
		if (!runtimeRequestId) {
			return;
		}
		this._runtimeToAhp.set(runtimeRequestId, { ahpId: ahpRequestId, ...(questionIds ? { questionIds } : {}) });
		this._ahpToRuntime.set(ahpRequestId, runtimeRequestId);
		if (this._snapshot.suggestions.some(s => s.answers?.requestId === runtimeRequestId)) {
			this._publish(this._lastSuggestionId);
		}
	}

	/** The host's id for a runtime request, if the bridge linked it. */
	ahpRequestId(runtimeRequestId: string): string | undefined {
		return this._runtimeToAhp.get(runtimeRequestId)?.ahpId;
	}

	/** The runtime's `interactionId` of a turn the host knows by `turnId`. */
	recordTurn(interactionId: string, turnId: string): void {
		this._turnByInteraction.set(interactionId, turnId);
	}

	report(r: IAgentHostNextActionPredictionReport): void {
		// A session the user doesn't see suggestions for gets no user-facing reports (CLIENTS.md 3.8).
		if (!this.userFacing) {
			return;
		}
		const requestId = r.requestId !== undefined ? this._ahpToRuntime.get(r.requestId) ?? r.requestId : undefined;
		const request: NextActionPredictionReportInteractionRequest = {
			suggestionId: r.suggestionId,
			action: r.action,
			...(r.acceptedChars !== undefined ? { acceptedChars: r.acceptedChars } : {}),
			...(r.selectedOptions !== undefined ? { selectedOptions: r.selectedOptions } : {}),
			...(requestId !== undefined && r.action === 'used' ? { requestId } : {}),
			...(r.field !== undefined ? { field: r.field } : {}),
			...(r.reason !== undefined ? { reason: r.reason } : {}),
			...(r.hiddenReason !== undefined ? { hiddenReason: r.hiddenReason } : {}),
			...(r.notification ? { notification: { ...r.notification } } : {}),
		};
		const p = this._session.rpc.nextActionPrediction.reportInteraction(request)
			.catch(error => this._logService.trace(`[NAP] report ${r.action} dropped`, error));
		if (r.action === 'used' && requestId) {
			this._used.set(requestId, p);
		}
	}

	/** Answer handlers await this before returning, so `used` reaches the runtime first; it gives up after a second. */
	async beforeAnswer(runtimeRequestId: string | undefined): Promise<void> {
		const p = runtimeRequestId ? this._used.get(runtimeRequestId) : undefined;
		if (p && runtimeRequestId) {
			await raceTimeout(p, USED_REPORT_TIMEOUT_MS);
			this._used.delete(runtimeRequestId);
		}
	}

	async suggest(request: IAgentHostNextActionPredictionSuggestRequest): Promise<IAgentHostNextActionPredictionSuggestResult | undefined> {
		if (!this.userFacing) {
			return undefined;
		}
		const result = await this._session.rpc.nextActionPrediction.suggest({ ...(request.kind ? { kind: request.kind } : {}), ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}) });
		return {
			epoch: result.epoch,
			revision: result.revision,
			...(result.suggestion ? { suggestion: this._projectSuggestion(result.suggestion) } : {}),
			...(result.abstained !== undefined ? { abstained: result.abstained } : {}),
			...(result.reason !== undefined ? { reason: result.reason } : {}),
		};
	}

	/** Where one client shows this chat; `undefined` once it no longer does. */
	updatePresence(clientId: string, presence: IAgentHostNextActionPredictionPresence | undefined): void {
		const previous = this._presence.get(clientId);
		if (presence) {
			const now = Date.now();
			const focusedWithChat = presence.clientFocused && presence.sessionVisible;
			this._presence.set(clientId, { presence, focusedWithChatAt: focusedWithChat ? now : previous?.focusedWithChatAt ?? 0, reportedAt: now });
		} else if (!this._presence.delete(clientId)) {
			return;
		}
		this._sendPresence(false);
		// The composer's focus is part of its input (CLIENTS.md 3.10): re-sent at once on a change.
		const focused = (p: IAgentHostNextActionPredictionPresence | undefined) => !!p?.clientFocused && !!p.inputFocused;
		if (focused(previous?.presence) !== focused(presence)) {
			const tracked = this._inputs.get(composerInputId(clientId));
			if (tracked) {
				this._sendInput(clientId, tracked.request.target, tracked.request.text ?? '', focused(presence), tracked.request.length);
			}
		}
	}

	private _sendPresence(force: boolean): void {
		// Not a viewer while VS Code doesn't show suggestions: what it reported before is withdrawn, once.
		if (!this.userFacing && this._lastPresenceKey === undefined) {
			return;
		}
		const unobserved = { clientFocused: false, sessionVisible: false, inputFocused: false };
		const aggregate = this.userFacing ? aggregateNextActionPresence([...this._presence.values()]) ?? unobserved : unobserved;
		const key = JSON.stringify(aggregate);
		if (!force && key === this._lastPresenceKey) {
			return;
		}
		this._lastPresenceKey = this.userFacing ? key : undefined;
		void this._session.rpc.nextActionPrediction.updatePresence(aggregate)
			.catch(error => this._logService.trace('[NAP] updatePresence dropped', error));
	}

	/** A client's unsent text in this chat's composer or one of its answer boxes, from its AHP actions. */
	updateInput(clientId: string, input: AgentHostNextActionPredictionInput): void {
		if (input.kind === 'composer') {
			const presence = this._presence.get(clientId)?.presence;
			this._sendInput(clientId, 'composer', input.text, !!presence?.clientFocused && !!presence.inputFocused);
			return;
		}
		const runtimeRequestId = this._ahpToRuntime.get(input.requestId);
		if (runtimeRequestId) {
			// Typing in an answer box focuses it.
			this._sendInput(clientId, { requestId: runtimeRequestId, questionId: input.questionId }, input.text, input.text.length > 0);
		}
	}

	private _sendInput(clientId: string, target: NextActionPredictionUpdateInputRequest['target'], text: string, focused: boolean, length = text.length): void {
		const inputId = target === 'composer' ? composerInputId(clientId) : answerInputId(clientId, target.requestId, target.questionId);
		// Versions only grow for the connection's life, across bridges: a relaunched session's start below the old one's would be ignored.
		this._lastVersion = Math.max(this._lastVersion + 1, Date.now());
		const request: NextActionPredictionUpdateInputRequest = {
			inputId,
			version: this._lastVersion,
			target,
			length,
			focused,
			...(this._sendsText && length > 0 ? { text } : {}),
		};
		if (length > 0) {
			this._inputs.set(inputId, { clientId, request: { ...request, ...(text ? { text } : {}) } });
		} else {
			this._inputs.delete(inputId);
		}
		if (!this._consumesInput) {
			// Nothing may be sent now, but the runtime keeps the last text it got until a newer update: withdrawn once.
			if (this._textHeld.delete(inputId)) {
				this._updateInput({ inputId, version: this._lastVersion, target, length: 0, focused: false });
			}
			return;
		}
		if (request.text !== undefined) {
			this._textHeld.add(inputId);
		} else {
			this._textHeld.delete(inputId);
		}
		this._updateInput(request);
	}

	private _updateInput(request: NextActionPredictionUpdateInputRequest): void {
		void this._session.rpc.nextActionPrediction.updateInput(request)
			.catch(error => this._logService.trace('[NAP] updateInput dropped', error));
	}

	/**
	 * The request was answered or ended, which closes its answer boxes: what was typed in them is no longer unsent input
	 * (`length: 0`), and the input that counts is the composer again, as 0.6.7 read the chat input once an answer box
	 * closed (nap-seams `chatSessionObserverService.ts` `watchAnswerBox`).
	 */
	settleRequest(runtimeRequestId: string | undefined): void {
		if (!runtimeRequestId) {
			return;
		}
		for (const tracked of [...this._inputs.values()]) {
			const target = tracked.request.target;
			if (target !== 'composer' && target.requestId === runtimeRequestId) {
				this._sendInput(tracked.clientId, target, '', false, 0);
			}
		}
	}

	/** Drops a disconnected client's inputs (`length: 0`) and presence. */
	clientDisconnected(clientId: string): void {
		for (const tracked of [...this._inputs.values()]) {
			if (tracked.clientId === clientId) {
				this._sendInput(clientId, tracked.request.target, '', false, 0);
			}
		}
		this.updatePresence(clientId, undefined);
	}

	/**
	 * After the state or VS Code's settings changed: presence and inputs as they now may be sent. An input whose text
	 * may no longer be sent goes again without it (CLIENTS.md 3.13).
	 */
	private _resendPresenceAndInputs(): void {
		this._sendPresence(true);
		for (const tracked of [...this._inputs.values()]) {
			this._sendInput(tracked.clientId, tracked.request.target, tracked.request.text ?? '', tracked.request.focused, tracked.request.length);
		}
	}

	reportActivity(events: ReportActivityRequest['events']): void {
		if (!this.takesClientData) {
			return;
		}
		void this._session.rpc.nextActionPrediction.reportActivity({ events })
			.catch(error => this._logService.trace('[NAP] reportActivity dropped', error));
	}

	/**
	 * The user kept, undid or modified the agent's edits of `uris`. Each fact names the request whose edits it is about,
	 * the turn that last edited the file, as 0.6.7's transcript put an edit's events in the turn that made the edit
	 * (CLIENTS.md 3.12). Where the host can't tell which request it was, the fact goes without one, and the runtime
	 * places it in the transcript at its time.
	 */
	reportEditDecision(uris: readonly string[], decision: NextActionEditDecision): Promise<void> {
		if (!uris.length || !this.takesClientData) {
			return this._editDecisions;
		}
		this._editDecisions = this._editDecisions.then(async () => {
			const byRequest = new Map<string | undefined, string[]>();
			for (const uri of uris) {
				const requestId = await this._editRequestOf(uri).catch(error => {
					this._logService.trace('[NAP] the request of an edit decision is unknown', error);
					return undefined;
				});
				byRequest.set(requestId, [...byRequest.get(requestId) ?? [], uri]);
			}
			if (this._store.isDisposed) {
				return;
			}
			this.reportActivity([...byRequest].map(([requestId, group]): Extract<NextActionActivityEvent, { kind: 'editDecision' }> => ({
				kind: 'editDecision', uris: group, decision, ...(requestId ? { requestId } : {}),
			})));
		});
		return this._editDecisions;
	}

	async reportSessions(request: IAgentHostNextActionPredictionSessionsRequest): Promise<IAgentHostNextActionPredictionSessionsResult> {
		if (!this.takesClientData) {
			return { wanted: [] };
		}
		const result = await this._session.rpc.nextActionPrediction.reportSessions(request as ReportSessionsRequest);
		return { wanted: result.wanted.map(w => ({ resource: w.resource, from: w.from })) };
	}
}

/**
 * The provider's Next Action Prediction: routes the host's calls to each chat's bridge, keeps what the clients
 * reported so a bridge created later (a relaunch, a resume) starts from it, and sends the user's moves once to each
 * runtime.
 */
export class CopilotNextActionPredictionHub extends Disposable implements IAgentNextActionPrediction {
	private readonly _bridges = new ResourceMap<CopilotNextActionPredictionBridge>();
	private readonly _presenceByClient = new Map<string, readonly IAgentHostNextActionPredictionPresence[]>();
	private readonly _focusedAt = new Map<string, number>();
	/** A served chat whose SDK session was released: still served, nothing on offer, until it resumes. */
	private readonly _released = new ResourceMap<IAgentNextActionPredictionChange>();
	private readonly _inputs = new ResourceMap<Map<string, AgentHostNextActionPredictionInput>>();

	private readonly _onDidChange = this._register(new Emitter<IAgentNextActionPredictionChange>());
	readonly onDidChange = this._onDidChange.event;

	register(bridge: CopilotNextActionPredictionBridge): IDisposable {
		const chat = bridge.chat;
		this._bridges.set(chat, bridge);
		bridge.setFocusTimes(clientId => this._focusedAt.get(clientId));
		this._released.delete(chat);
		const listener = bridge.onDidChange(change => this._onDidChange.fire(change));
		for (const [clientId, presence] of this._presenceByClient) {
			const p = presence.find(x => x.chat === chat.toString());
			if (p) {
				bridge.updatePresence(clientId, p);
			}
		}
		for (const [clientId, input] of this._inputs.get(chat) ?? []) {
			bridge.updateInput(clientId, input);
		}
		return toDisposable(() => {
			listener.dispose();
			if (this._bridges.get(chat) === bridge) {
				this._bridges.delete(chat);
				// Nothing is on offer while no runtime session runs the chat; it still counts as served, so the
				// extension doesn't take it up between a release and the next resume.
				const state = bridge.state;
				const released: IAgentNextActionPredictionChange = { chat: chat.toString(), epoch: 0, revision: 0, suggestions: [], state: { ...state, active: false, userFacing: false }, seq: ++publishSeq };
				if (state.owned) {
					this._released.set(chat, released);
				}
				this._onDidChange.fire(released);
			}
		});
	}

	bridgeFor(chat: URI): CopilotNextActionPredictionBridge | undefined {
		return this._bridges.get(chat);
	}

	/** Every served chat's snapshot, for a window that just connected: live ones and released ones. */
	snapshots(): IAgentNextActionPredictionChange[] {
		return [...[...this._bridges.values()].flatMap(bridge => bridge.snapshot() ?? []), ...this._released.values()];
	}

	clientSettingsChanged(): void {
		for (const bridge of this._bridges.values()) {
			bridge.clientSettingsChanged();
		}
	}

	/** The chat was deleted: it isn't served any more, and a bridge still registered for it leaves no released entry. */
	forgetChat(chat: URI): void {
		this._bridges.delete(chat);
		this._released.delete(chat);
		this._inputs.delete(chat);
	}

	reportEditDecision(chat: URI, uris: readonly string[], decision: NextActionEditDecision): void {
		void this._bridges.get(chat)?.reportEditDecision(uris, decision);
	}

	async get(chat: URI): Promise<IAgentNextActionPredictionChange | undefined> {
		return this._bridges.get(chat)?.snapshot() ?? this._released.get(chat);
	}

	async suggest(chat: URI, request: IAgentHostNextActionPredictionSuggestRequest): Promise<IAgentHostNextActionPredictionSuggestResult | undefined> {
		return this._bridges.get(chat)?.suggest(request);
	}

	report(chat: URI, report: IAgentHostNextActionPredictionReport): void {
		this._bridges.get(chat)?.report(report);
	}

	updatePresence(clientId: string, presence: readonly IAgentHostNextActionPredictionPresence[]): void {
		this._presenceByClient.set(clientId, presence);
		if (presence.some(p => p.clientFocused)) {
			this._focusedAt.set(clientId, Date.now());
		}
		for (const [chat, bridge] of this._bridges) {
			bridge.updatePresence(clientId, presence.find(p => p.chat === chat.toString()));
		}
		// A window that (re)connects sends its drafts with its presence: the host dropped them when it disconnected.
		for (const p of presence) {
			if (p.draft) {
				this.updateInput(URI.parse(p.chat), clientId, { kind: 'composer', text: p.draft });
			}
		}
	}

	updateInput(chat: URI, clientId: string, input: AgentHostNextActionPredictionInput): void {
		if (input.kind === 'composer') {
			let inputs = this._inputs.get(chat);
			if (input.text) {
				if (!inputs) {
					inputs = new Map();
					this._inputs.set(chat, inputs);
				}
				inputs.set(clientId, input);
			} else if (inputs?.delete(clientId) && !inputs.size) {
				this._inputs.delete(chat);
			}
		}
		this._bridges.get(chat)?.updateInput(clientId, input);
	}

	reportActivity(events: readonly IAgentHostNextActionActivityEvent[]): void {
		if (!events.length) {
			return;
		}
		// Once per runtime: the runtime records the moves once and fans them out to its sessions (CLIENTS.md 3.12).
		const reached = new Set<object>();
		for (const bridge of this._bridges.values()) {
			if (bridge.takesClientData && !reached.has(bridge.runtime)) {
				reached.add(bridge.runtime);
				bridge.reportActivity(events as ReportActivityRequest['events']);
			}
		}
	}

	reportArchived(chat: URI, archived: boolean): void {
		this._bridges.get(chat)?.reportActivity([{ kind: 'archived', archived }]);
	}

	async reportSessions(chat: URI, request: IAgentHostNextActionPredictionSessionsRequest): Promise<IAgentHostNextActionPredictionSessionsResult> {
		return this._bridges.get(chat)?.reportSessions(request) ?? { wanted: [] };
	}

	clientDisconnected(clientId: string): void {
		this._presenceByClient.delete(clientId);
		this._focusedAt.delete(clientId);
		for (const [chat, inputs] of [...this._inputs]) {
			if (inputs.delete(clientId) && !inputs.size) {
				this._inputs.delete(chat);
			}
		}
		for (const bridge of this._bridges.values()) {
			bridge.clientDisconnected(clientId);
		}
	}
}
