/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { INextActionPredictionSessionRpc, NextActionPredictionChangedData, NextActionPredictionOptions, NextActionPredictionReportInteractionRequest, NextActionPredictionUpdateInputRequest, NextActionSuggestion } from './copilotNextActionPredictionContract.js';
import { DeferredPromise, raceTimeout } from '../../../../base/common/async.js';
import { localize } from '../../../../nls.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import type { ILogService } from '../../../log/common/log.js';
import type { IAgentNextActionPrediction, IAgentNextActionPredictionChange } from '../../common/agent.js';
import { NextActionPredictionMessageSource, withNextActionPredictionSteer, type INextActionSuggestionTake } from '../../common/meta/agentNextActionPredictionMeta.js';
import { MessageKind, type Message } from '../../common/state/sessionState.js';
import { AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionEnabledDefault, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionWorkIqConfigKey, type IAgentHostConfiguredValue } from '../../common/agentHostSchema.js';
import type { AgentHostNextActionPredictionInput, IAgentHostNextActionPredictionPresence, IAgentHostNextActionPredictionReport, IAgentHostNextActionReportedSession, IAgentHostNextActionSuggestion } from '../../common/agentHostNextActionPrediction.js';

// Next Action Prediction from the Copilot runtime (CLIENTS.md 6.4): the only place in the agent host that calls
// `session.rpc.nextActionPrediction.*`. One bridge per SDK session keeps the session's snapshot, maps the runtime's
// request ids to the host's, and forwards what the host's clients report; the hub routes the clients' calls
// to the bridges by chat.

/** The parts of an SDK session the bridge uses. */
export interface ICopilotNextActionPredictionSession {
	readonly rpc: INextActionPredictionSessionRpc;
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

/** How long a send or an answer waits for the `taken` or `used` report that links it to its suggestion (CLIENTS.md 3.9). */
export const ATTRIBUTION_REPORT_TIMEOUT_MS = 1000;

/** Each of the user's settings that writes a Next Action Prediction option: its root config key and the option. */
const nextActionPredictionOptionSettings = [
	{ key: AgentHostNextActionPredictionEnabledConfigKey, option: 'enabled' },
	{ key: AgentHostNextActionPredictionWorkIqConfigKey, option: 'workIq' },
	{ key: AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, option: 'answerQuestions' },
	{ key: AgentHostNextActionPredictionHarnessApplySteersConfigKey, option: 'applySteers' },
] as const satisfies readonly { readonly key: string; readonly option: keyof NextActionPredictionOptions }[];

/** A root config key the user's settings write a Next Action Prediction option through. */
export type NextActionPredictionOptionConfigKey = typeof nextActionPredictionOptionSettings[number]['key'];

/**
 * What a Copilot session the user sees asks of Next Action Prediction on create and resume (CLIENTS.md 3.1): the
 * option's presence says VS Code renders it. Enablement defaults to false; the other options carry only what the user
 * set. `configured` reads a root key mirrored with `configuredOnly`.
 */
export function nextActionPredictionOptions(configured: (key: NextActionPredictionOptionConfigKey) => IAgentHostConfiguredValue<unknown> | undefined): NextActionPredictionOptions {
	const options: NextActionPredictionOptions = { enabled: AgentHostNextActionPredictionEnabledDefault };
	for (const { key, option } of nextActionPredictionOptionSettings) {
		const value = configured(key)?.value;
		if (typeof value === 'boolean') {
			options[option] = value;
		}
	}
	return options;
}

/**
 * The `options.update` patch for a change of the user's settings: each option whose setting changed since the host
 * last applied them, with its value, false included, since the runtime merges the patch (an absent field keeps its
 * value). A removed optional setting is `null`, which returns it to the runtime's default; enablement resets to false. Options that didn't
 * change aren't written: another client of the session may have set them (CLIENTS.md 3.1). With nothing applied yet,
 * all of them, as launch asks.
 */
export function nextActionPredictionOptionsUpdate(applied: NextActionPredictionOptions | undefined, now: NextActionPredictionOptions): NextActionPredictionOptions | undefined {
	if (!applied) {
		return now;
	}
	const update: NextActionPredictionOptions = {};
	for (const { option } of nextActionPredictionOptionSettings) {
		if (applied[option] !== now[option]) {
			update[option] = now[option] ?? null;
		}
	}
	return Object.keys(update).length ? update : undefined;
}

/** Orders every publish of this host process, so a window takes a republish of the same `(epoch, revision)`. */
let publishSeq = 0;

/**
 * One session's open suggestions, as the host last accepted them (CLIENTS.md 3.2): a snapshot replaces the current one
 * only when its `(epoch, revision)` is greater, compared as a pair, so a late change never resurrects a withdrawn
 * suggestion and a resume's higher epoch wins over any revision of the old one.
 */
export class NextActionPredictionSnapshot {
	epoch = -1;
	revision = -1;
	suggestions: readonly NextActionSuggestion[] = [];

	/** True when what to render changed. */
	accept(next: Pick<NextActionPredictionChangedData, 'epoch' | 'revision' | 'suggestions'>): boolean {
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

export function composerInputId(clientId: string): string {
	return `ahp-draft:${clientId}`;
}

export function answerInputId(clientId: string, runtimeRequestId: string, questionId: string): string {
	return `ahp-answer:${clientId}:${runtimeRequestId}:${questionId}`;
}

/** A question's answer box: the pending request, by the runtime's id, and its form field or only question. */
interface IAnswerBox {
	readonly requestId: string;
	readonly questionId: string;
}

interface ITrackedInput {
	readonly clientId: string;
	readonly box: IAnswerBox | undefined;
	readonly text: string;
	readonly focused: boolean;
}

interface IRequestLink {
	readonly ahpId: string;
	readonly questionIds?: readonly string[];
}

/**
 * One SDK session's Next Action Prediction, from its launch: the runtime decides whether it suggests for the session,
 * and says so only by what it publishes (`next_action_prediction.changed`).
 */
export class CopilotNextActionPredictionBridge extends Disposable {
	private readonly _snapshot = new NextActionPredictionSnapshot();
	private _seq = 0;
	private _lastSuggestionId: string | undefined;
	private _focusedAt: (clientId: string) => number | undefined = () => undefined;

	private readonly _used = new Map<string, Promise<unknown>>();
	/**
	 * The suggestion a client last reported `taken`, until the next send: the runtime attributes that message to it, and
	 * counts any next message as the send of a steer taken to edit.
	 */
	private _taken: { readonly id: string; readonly steer: boolean } | undefined;
	/** The agent's questions the runtime said it answers itself (`pendingAutoAnswer`), by tool call id: since when. */
	private readonly _autoAnswered = new Map<string, number>();
	private _autoAnswerTimeoutMs: number | undefined;
	/** The tool call of each question the runtime asked, by its request id, from the question's `.requested` event. */
	private readonly _questions = new Map<string, string | undefined>();
	private readonly _questionWaiters = new Map<string, DeferredPromise<void>>();
	private readonly _runtimeToAhp = new Map<string, IRequestLink>();
	private readonly _ahpToRuntime = new Map<string, string>();

	private readonly _presence = new Map<string, IPresenceEntry>();
	private readonly _inputs = new Map<string, ITrackedInput>();
	private _lastVersion = 0;
	/** Whether the runtime holds other sessions from `reportSessions`, which it keeps until it gets a new list. */
	private _reportedSessions = false;
	private _readSessions: (() => Promise<readonly IAgentHostNextActionReportedSession[]>) | undefined;
	private _sessionsRead = 0;

	private readonly _onDidChange = this._register(new Emitter<IAgentNextActionPredictionChange>());
	readonly onDidChange: Event<IAgentNextActionPredictionChange> = this._onDidChange.event;

	constructor(
		readonly chat: URI,
		private readonly _session: ICopilotNextActionPredictionSession,
		onChanged: Event<NextActionPredictionChangedData>,
		private _shareClientData: boolean,
		private readonly _logService: ILogService,
	) {
		super();
		this._register(onChanged(data => {
			if (this._accept(data)) {
				this._publish(data.suggestionId);
			}
		}));
		this._register(toDisposable(() => this._questionWaiters.forEach(waiter => waiter.complete())));
	}

	private _accept(data: NextActionPredictionChangedData): boolean {
		if (!this._snapshot.accept(data)) {
			return false;
		}
		this._lastSuggestionId = data.suggestionId;
		const listed = new Set(data.pendingAutoAnswer);
		for (const call of [...this._autoAnswered.keys()]) {
			if (!listed.has(call)) {
				this._autoAnswered.delete(call);
			}
		}
		for (const call of listed) {
			if (!this._autoAnswered.has(call)) {
				this._autoAnswered.set(call, Date.now());
			}
		}
		this._autoAnswerTimeoutMs = data.autoAnswerTimeoutMs;
		return true;
	}

	/** Permission to share drafts and other sessions, independent of the runtime's prediction rollout. */
	get served(): boolean {
		return this._shareClientData;
	}

	setShareClientData(enabled: boolean): void {
		if (enabled === this._shareClientData) {
			return;
		}
		this._shareClientData = enabled;
		if (!enabled) {
			for (const { clientId, box } of this._inputs.values()) {
				this._sendInput(clientId, box, '', false);
			}
			if (this._reportedSessions) {
				this._reportedSessions = false;
				void this._session.rpc.nextActionPrediction.reportSessions({ sessions: [] })
					.catch(error => this._logService.trace('[NAP] reportSessions dropped', error));
			}
		}
		this._publish(undefined);
	}

	/**
	 * Publishes the chat once, so the windows learn the host serves it while nothing is on offer (CLIENTS.md 6.10), with
	 * what the runtime published before the bridge listened, while its session launched (a resume's restored offers).
	 */
	start(launched?: NextActionPredictionChangedData): void {
		if (launched) {
			this._accept(launched);
		}
		this._publish(undefined);
	}

	/** Applies a change of the user's settings to the live session (CLIENTS.md 3.1). Resolves whether it applied. */
	async updateOptions(nextActionPrediction: NextActionPredictionOptions): Promise<boolean> {
		try {
			const { success } = await this._session.rpc.options.update({ execution: { nextActionPrediction } });
			if (!success) {
				this._logService.warn('[NAP] runtime did not apply options.update');
			} else {
				// Turning it on starts the runtime's prediction without the reported sessions.
				void this._reportSessions();
			}
			return success;
		} catch (error) {
			this._logService.warn('[NAP] options.update failed', error);
			return false;
		}
	}

	/** The chat's snapshot with the host's ids. */
	snapshot(): IAgentNextActionPredictionChange {
		return this._project(undefined);
	}

	/** When each window last had focus, for picking the notifier among the windows that show this chat. */
	setFocusTimes(focusedAt: (clientId: string) => number | undefined): void {
		this._focusedAt = focusedAt;
	}

	private _publish(suggestionId: string | undefined): void {
		this._seq = ++publishSeq;
		this._onDidChange.fire(this._project(suggestionId));
	}

	private _project(suggestionId: string | undefined): IAgentNextActionPredictionChange {
		const notifier = pickNextActionNotifier(this._presence, this._focusedAt);
		return {
			chat: this.chat.toString(),
			epoch: Math.max(0, this._snapshot.epoch),
			revision: Math.max(0, this._snapshot.revision),
			suggestions: this._snapshot.suggestions.map(s => this._projectSuggestion(s)),
			served: this.served,
			seq: this._seq,
			...(suggestionId ? { suggestionId } : {}),
			...(notifier ? { notifier } : {}),
		};
	}

	private _projectSuggestion(s: NextActionSuggestion): IAgentHostNextActionSuggestion {
		const link = s.answers && this._runtimeToAhp.get(s.answers.requestId);
		return {
			id: s.id,
			kind: s.kind,
			text: s.text,
			trigger: s.trigger,
			createdAt: s.createdAt,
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

	/** A question the runtime asked, from its `.requested` event. */
	questionAsked(runtimeRequestId: string, toolCallId: string | undefined): void {
		this._questions.set(runtimeRequestId, toolCallId);
		this._questionWaiters.get(runtimeRequestId)?.complete();
		this._questionWaiters.delete(runtimeRequestId);
	}

	/** The tool call a question the runtime asked came from. */
	questionToolCall(runtimeRequestId: string): string | undefined {
		return this._questions.get(runtimeRequestId);
	}

	/**
	 * For a question the runtime said it answers itself (CLIENTS.md 4.2), the time after which a client answers it as
	 * autopilot does if it still waits (infinite without a timeout); undefined for any other. Undefined at once while the
	 * runtime answers none, else once the question's `.requested` event names its tool call, which may come after the
	 * handler is called.
	 */
	autoAnswerDeadline(runtimeRequestId: string | undefined): Promise<number | undefined> | undefined {
		if (!runtimeRequestId || !this._autoAnswered.size) {
			return undefined;
		}
		const deadline = () => {
			const call = this._questions.get(runtimeRequestId);
			const listedAt = call !== undefined ? this._autoAnswered.get(call) : undefined;
			return listedAt === undefined ? undefined : listedAt + (this._autoAnswerTimeoutMs ?? Number.POSITIVE_INFINITY);
		};
		if (this._questions.has(runtimeRequestId) || this._store.isDisposed) {
			return Promise.resolve(deadline());
		}
		let waiter = this._questionWaiters.get(runtimeRequestId);
		if (!waiter) {
			waiter = new DeferredPromise<void>();
			this._questionWaiters.set(runtimeRequestId, waiter);
		}
		return waiter.p.then(deadline);
	}

	/** The host's id for a runtime request, if the bridge linked it. */
	ahpRequestId(runtimeRequestId: string): string | undefined {
		return this._runtimeToAhp.get(runtimeRequestId)?.ahpId;
	}

	report(r: IAgentHostNextActionPredictionReport): void {
		const requestId = r.requestId !== undefined ? this._ahpToRuntime.get(r.requestId) ?? r.requestId : undefined;
		const request: NextActionPredictionReportInteractionRequest = {
			suggestionId: r.suggestionId,
			action: r.action,
			...(r.acceptedChars !== undefined ? { acceptedChars: r.acceptedChars } : {}),
			...(requestId !== undefined && r.action === 'used' ? { requestId } : {}),
			...(r.reason !== undefined ? { reason: r.reason } : {}),
			...(r.afterMs !== undefined ? { afterMs: r.afterMs } : {}),
		};
		const p = this._reportInteraction(request);
		if (r.action === 'used' && requestId) {
			this._used.set(requestId, p);
		} else if (r.action === 'taken') {
			this._taken = { id: r.suggestionId, steer: this._snapshot.suggestions.some(s => s.id === r.suggestionId && s.kind === 'steer') };
		} else if (r.action === 'dismissed' && r.suggestionId === this._taken?.id) {
			this._taken = undefined;
		}
	}

	private _reportInteraction(request: NextActionPredictionReportInteractionRequest): Promise<unknown> {
		return this._session.rpc.nextActionPrediction.reportInteraction(request)
			.catch(error => this._logService.trace(`[NAP] report ${request.action} dropped`, error));
	}

	/**
	 * Called right before each message the host sends the runtime. For one sent from a suggestion the user took, `taken`
	 * reaches the runtime first, unless a client reported that take since the last send (a steer taken to edit), and the
	 * runtime attributes the message to it. A message that isn't from a steer still being edited, such as one queued
	 * before it, ends that edit first: the runtime would count it as the steer's send. Resolves once reported, or after a
	 * second; undefined when there is nothing to wait for.
	 */
	beforeSend(take: INextActionSuggestionTake | undefined): Promise<void> | undefined {
		const taken = this._taken;
		this._taken = undefined;
		if (take && take.id === taken?.id) {
			return undefined;
		}
		const reports: Promise<unknown>[] = [];
		if (taken?.steer) {
			reports.push(this._reportInteraction({ suggestionId: taken.id, action: 'dismissed' }));
		}
		if (take) {
			reports.push(this._reportInteraction({ suggestionId: take.id, action: 'taken', ...(take.acceptedChars !== undefined ? { acceptedChars: take.acceptedChars } : {}) }));
		}
		return reports.length ? raceTimeout(Promise.all(reports), ATTRIBUTION_REPORT_TIMEOUT_MS).then(() => undefined) : undefined;
	}

	/** Answer handlers await this before returning, so `used` reaches the runtime first; it gives up after a second. */
	async beforeAnswer(runtimeRequestId: string | undefined): Promise<void> {
		const p = runtimeRequestId ? this._used.get(runtimeRequestId) : undefined;
		if (p && runtimeRequestId) {
			await raceTimeout(p, ATTRIBUTION_REPORT_TIMEOUT_MS);
			this._used.delete(runtimeRequestId);
		}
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
		if (!presence?.shareClientData) {
			for (const tracked of this._inputs.values()) {
				if (tracked.clientId === clientId) {
					this._sendInput(clientId, tracked.box, '', false);
				}
			}
			return;
		}
		// An input's focus is part of it (CLIENTS.md 3.10): re-sent at once on a change.
		for (const tracked of [...this._inputs.values()]) {
			if (tracked.clientId === clientId) {
				const focused = this._focused(clientId, tracked.box);
				if (focused !== tracked.focused) {
					this._sendInput(clientId, tracked.box, tracked.text, focused);
				}
			}
		}
	}

	/** Whether a client's composer, or with `box` one of its answer boxes, has focus in a focused window. */
	private _focused(clientId: string, box: IAnswerBox | undefined): boolean {
		const presence = this._presence.get(clientId)?.presence;
		if (!presence?.clientFocused) {
			return false;
		}
		if (!box) {
			return presence.inputFocused;
		}
		const answer = presence.focusedAnswer;
		const runtimeRequestId = answer && this._ahpToRuntime.get(answer.requestId);
		return !!answer && runtimeRequestId === box.requestId && this._runtimeToAhp.get(runtimeRequestId)?.questionIds?.[answer.question] === box.questionId;
	}

	/** A client's unsent text in this chat's composer or one of its answer boxes, from its AHP actions. */
	updateInput(clientId: string, input: AgentHostNextActionPredictionInput): void {
		const presence = this._presence.get(clientId)?.presence;
		if (!this.served || !presence?.shareClientData) {
			return;
		}
		if (input.kind === 'composer') {
			this._sendInput(clientId, undefined, input.text, this._focused(clientId, undefined));
			return;
		}
		const runtimeRequestId = this._ahpToRuntime.get(input.requestId);
		if (runtimeRequestId) {
			const box = { requestId: runtimeRequestId, questionId: input.questionId };
			this._sendInput(clientId, box, input.text, this._focused(clientId, box));
		}
	}

	/** Sends the composer's input, or with `box` an answer box's: its text only while it has focus, the input NAP reads. */
	private _sendInput(clientId: string, box: IAnswerBox | undefined, text: string, focused: boolean): void {
		const inputId = box ? answerInputId(clientId, box.requestId, box.questionId) : composerInputId(clientId);
		// Versions only grow for the connection's life, across bridges: a relaunched session's start below the old one's would be ignored.
		this._lastVersion = Math.max(this._lastVersion + 1, Date.now());
		const where = box ? { requestId: box.requestId, questionId: box.questionId } : {};
		const request: NextActionPredictionUpdateInputRequest = {
			inputId,
			version: this._lastVersion,
			...where,
			length: text.length,
			focused,
			...(text && focused ? { text } : {}),
		};
		if (text) {
			this._inputs.set(inputId, { clientId, box, text, focused });
		} else {
			this._inputs.delete(inputId);
		}
		this._updateInput(request);
	}

	private _updateInput(request: NextActionPredictionUpdateInputRequest): void {
		void this._session.rpc.nextActionPrediction.updateInput(request)
			.catch(error => this._logService.trace('[NAP] updateInput dropped', error));
	}

	/** The request was answered or ended: the runtime drops its answer boxes itself, and its question is done with. */
	settleRequest(runtimeRequestId: string | undefined): void {
		if (!runtimeRequestId) {
			return;
		}
		const link = this._runtimeToAhp.get(runtimeRequestId);
		this._runtimeToAhp.delete(runtimeRequestId);
		if (link && this._ahpToRuntime.get(link.ahpId) === runtimeRequestId) {
			this._ahpToRuntime.delete(link.ahpId);
		}
		this._questions.delete(runtimeRequestId);
		this._questionWaiters.get(runtimeRequestId)?.complete();
		this._questionWaiters.delete(runtimeRequestId);
		for (const [inputId, tracked] of [...this._inputs]) {
			if (tracked.box?.requestId === runtimeRequestId) {
				this._inputs.delete(inputId);
			}
		}
	}

	/** Drops a disconnected client's inputs (`length: 0`) and presence. */
	clientDisconnected(clientId: string): void {
		this.updatePresence(clientId, undefined);
	}

	/** The user's sessions the runtime doesn't run, which it keeps in memory, replacing the last list (CLIENTS.md 3.19). */
	reportSessions(read: () => Promise<readonly IAgentHostNextActionReportedSession[]>): void {
		this._readSessions = read;
		void this._reportSessions();
	}

	private async _reportSessions(): Promise<void> {
		const read = ++this._sessionsRead;
		const sessions = this.served ? await this._readSessions?.().catch(() => undefined) : undefined;
		if (sessions && read === this._sessionsRead && this.served) {
			this._reportedSessions = sessions.length > 0;
			await this._session.rpc.nextActionPrediction.reportSessions({ sessions: [...sessions] })
				.catch(error => this._logService.trace('[NAP] reportSessions dropped', error));
		}
	}

}

/**
 * The provider's Next Action Prediction: routes the host's calls to each chat's bridge, and keeps what the clients
 * reported so a bridge created later (a relaunch, a resume) starts from it.
 */
export class CopilotNextActionPredictionHub extends Disposable implements IAgentNextActionPrediction {
	private readonly _bridges = new ResourceMap<CopilotNextActionPredictionBridge>();
	private readonly _presenceByClient = new Map<string, readonly IAgentHostNextActionPredictionPresence[]>();
	private readonly _focusedAt = new Map<string, number>();
	/** A served chat whose SDK session was released: still served, nothing on offer, until it resumes. */
	private readonly _released = new ResourceMap<IAgentNextActionPredictionChange>();
	private readonly _inputs = new ResourceMap<Map<string, AgentHostNextActionPredictionInput>>();
	private _readSessions: (() => Promise<readonly IAgentHostNextActionReportedSession[]>) | undefined;

	private readonly _onDidChange = this._register(new Emitter<IAgentNextActionPredictionChange>());
	readonly onDidChange = this._onDidChange.event;

	register(bridge: CopilotNextActionPredictionBridge): IDisposable {
		const chat = bridge.chat;
		this._bridges.set(chat, bridge);
		bridge.setFocusTimes(clientId => this._focusedAt.get(clientId));
		if (this._readSessions) {
			bridge.reportSessions(this._readSessions);
		}
		this._released.delete(chat);
		if (!bridge.served) {
			this._inputs.delete(chat);
		}
		const listener = bridge.onDidChange(change => {
			if (!change.served) {
				this._inputs.delete(chat);
			}
			this._onDidChange.fire(change);
		});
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
				// Nothing is on offer while no runtime session runs the chat: its last (epoch, revision), published again
				// empty. It still counts as served until it resumes.
				const { epoch, revision, served } = bridge.snapshot();
				const released: IAgentNextActionPredictionChange = { chat: chat.toString(), epoch, revision, suggestions: [], served, seq: ++publishSeq };
				if (served) {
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
		return [...[...this._bridges.values()].map(bridge => bridge.snapshot()), ...this._released.values()];
	}

	/** The user turned Next Action Prediction off: a released chat no longer asks for it, as its resume won't. */
	stopServingReleased(): void {
		for (const [chat, released] of [...this._released]) {
			this._released.delete(chat);
			this._inputs.delete(chat);
			this._onDidChange.fire({ ...released, served: false, seq: ++publishSeq });
		}
	}

	/** The chat was deleted: it isn't served any more, and a bridge still registered for it leaves no released entry. */
	forgetChat(chat: URI): void {
		this._bridges.delete(chat);
		this._released.delete(chat);
		this._inputs.delete(chat);
	}

	async get(chat: URI): Promise<IAgentNextActionPredictionChange | undefined> {
		return this._bridges.get(chat)?.snapshot() ?? this._released.get(chat);
	}

	report(chat: URI, report: IAgentHostNextActionPredictionReport): void {
		this._bridges.get(chat)?.report(report);
	}

	updatePresence(clientId: string, presence: readonly IAgentHostNextActionPredictionPresence[]): void {
		const presenceOnly = presence.map(({ draft: _draft, ...p }) => p);
		this._presenceByClient.set(clientId, presenceOnly);
		for (const [chat, inputs] of this._inputs) {
			if (!this._canShareClientData(chat, clientId) && inputs.delete(clientId) && !inputs.size) {
				this._inputs.delete(chat);
			}
		}
		if (presence.some(p => p.clientFocused)) {
			this._focusedAt.set(clientId, Date.now());
		}
		for (const [chat, bridge] of this._bridges) {
			bridge.updatePresence(clientId, presenceOnly.find(p => p.chat === chat.toString()));
		}
		// A window that (re)connects sends its drafts with its presence: the host dropped them when it disconnected.
		for (const p of presence) {
			if (p.draft) {
				this.updateInput(URI.parse(p.chat), clientId, { kind: 'composer', text: p.draft });
			}
		}
	}

	updateInput(chat: URI, clientId: string, input: AgentHostNextActionPredictionInput): void {
		const bridge = this._bridges.get(chat);
		if (!(bridge?.served ?? this._released.has(chat)) || !this._canShareClientData(chat, clientId)) {
			return;
		}
		// The composer's draft is the chat's, which every client showing the chat shows: a client that typed into it before
		// now holds this text too, not what it last typed itself.
		const others = input.kind === 'composer' ? [...this._inputs.get(chat)?.keys() ?? []].filter(other => other !== clientId && this._canShareClientData(chat, other)) : [];
		if (input.kind === 'composer') {
			let inputs = this._inputs.get(chat);
			for (const id of [clientId, ...others]) {
				if (input.text) {
					if (!inputs) {
						inputs = new Map();
						this._inputs.set(chat, inputs);
					}
					inputs.set(id, input);
				} else if (inputs?.delete(id) && !inputs.size) {
					this._inputs.delete(chat);
				}
			}
		}
		for (const other of others) {
			bridge?.updateInput(other, input);
		}
		bridge?.updateInput(clientId, input);
	}

	private _canShareClientData(chat: URI, clientId: string): boolean {
		return this._presenceByClient.get(clientId)?.some(p => p.chat === chat.toString() && p.shareClientData === true) ?? false;
	}

	reportSessions(read: () => Promise<readonly IAgentHostNextActionReportedSession[]>): void {
		this._readSessions = read;
		for (const bridge of this._bridges.values()) {
			bridge.reportSessions(read);
		}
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
