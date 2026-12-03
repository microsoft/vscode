/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotSession, NextActionPredictionChangedData, NextActionPredictionOptions, NextActionPredictionReportInteractionRequest, NextActionPredictionUpdateInputRequest, NextActionSuggestion } from '@microsoft/copilot-sdk';
import { raceTimeout } from '../../../../base/common/async.js';
import { localize } from '../../../../nls.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import type { ILogService } from '../../../log/common/log.js';
import type { IAgentNextActionPrediction, IAgentNextActionPredictionChange } from '../../common/agent.js';
import { NextActionPredictionMessageSource, withNextActionPredictionSteer } from '../../common/meta/agentNextActionPredictionMeta.js';
import { MessageKind, type Message } from '../../common/state/sessionState.js';
import { AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionWorkIqConfigKey, type IAgentHostConfiguredValue } from '../../common/agentHostSchema.js';
import type { AgentHostNextActionPredictionInput, IAgentHostNextActionPredictionPresence, IAgentHostNextActionPredictionReport, IAgentHostNextActionPredictionSessionsRequest, IAgentHostNextActionPredictionSessionsResult, IAgentHostNextActionSuggestion } from '../../common/agentHostNextActionPrediction.js';

// Next Action Prediction from the Copilot runtime (CLIENTS.md 6.4): the only place in the agent host that calls
// `session.rpc.nextActionPrediction.*`. One bridge per SDK session keeps the session's snapshot, maps the runtime's
// request ids to the host's, and forwards what the host's clients report; the hub routes the clients' calls
// to the bridges by chat.

type NextActionPredictionRpc = CopilotSession['rpc']['nextActionPrediction'];
type ReportSessionsRequest = Parameters<NextActionPredictionRpc['reportSessions']>[0];

/** The parts of an SDK session the bridge uses. */
export interface ICopilotNextActionPredictionSession {
	readonly rpc: {
		readonly nextActionPrediction: Pick<NextActionPredictionRpc, 'reportInteraction' | 'updateInput' | 'reportSessions'>;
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
 * option's presence says VS Code renders it, and it carries only what the user set, no client default, so the runtime
 * applies its own defaults, flags and arms. With `enabled` unset, the runtime's experiment decides. `configured` reads
 * a root key mirrored with `configuredOnly`.
 */
export function nextActionPredictionOptions(configured: (key: NextActionPredictionOptionConfigKey) => IAgentHostConfiguredValue<unknown> | undefined): NextActionPredictionOptions {
	const options: NextActionPredictionOptions = {};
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
 * value). A removed setting is `null`, which clears it back to the runtime's experiment or default. Options that didn't
 * change aren't written: another client of the session may have set them (CLIENTS.md 3.1).
 */
export function nextActionPredictionOptionsUpdate(applied: NextActionPredictionOptions | undefined, now: NextActionPredictionOptions): NextActionPredictionOptions | undefined {
	const update: NextActionPredictionOptions = {};
	for (const { option } of nextActionPredictionOptionSettings) {
		if (applied?.[option] !== now[option]) {
			update[option] = now[option] ?? null;
		}
	}
	return Object.keys(update).length ? update : undefined;
}

/**
 * Whether a session asks for Next Action Prediction, as the runtime reads its options: when they mention it, unless the
 * user turned it off, or for the autopilot harness. VS Code sends its own data for the session only then (CLIENTS.md
 * 3.10, 3.19).
 */
export function asksForNextActionPrediction(options: NextActionPredictionOptions | undefined): boolean {
	return !!options && (options.enabled !== false || options.answerQuestions === true || options.applySteers === true);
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
	readonly request: NextActionPredictionUpdateInputRequest;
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
	private readonly _runtimeToAhp = new Map<string, IRequestLink>();
	private readonly _ahpToRuntime = new Map<string, string>();

	private readonly _presence = new Map<string, IPresenceEntry>();
	private readonly _inputs = new Map<string, ITrackedInput>();
	/** Inputs whose last update the runtime got carried text. */
	private readonly _textHeld = new Set<string>();
	private _lastVersion = 0;

	private readonly _onDidChange = this._register(new Emitter<IAgentNextActionPredictionChange>());
	readonly onDidChange: Event<IAgentNextActionPredictionChange> = this._onDidChange.event;

	constructor(
		readonly chat: URI,
		private readonly _session: ICopilotNextActionPredictionSession,
		onChanged: Event<NextActionPredictionChangedData>,
		/** What the session asks of Next Action Prediction, as the host last applied it; undefined when it asked nothing. */
		private _options: NextActionPredictionOptions | undefined,
		private readonly _logService: ILogService,
	) {
		super();
		this._register(onChanged(data => {
			if (this._snapshot.accept(data)) {
				this._lastSuggestionId = data.suggestionId;
				this._publish(data.suggestionId, data.notify);
			}
		}));
	}

	/** Whether the session asks for Next Action Prediction: VS Code sends the runtime its own data for it only then. */
	get served(): boolean {
		return asksForNextActionPrediction(this._options);
	}

	/**
	 * Publishes the chat once, so the windows learn the host serves it while nothing is on offer (CLIENTS.md 6.10), with
	 * what the runtime published before the bridge listened, while its session launched (a resume's restored offers).
	 */
	start(launched?: NextActionPredictionChangedData): void {
		if (launched && this._snapshot.accept(launched)) {
			this._lastSuggestionId = launched.suggestionId;
		}
		this._publish(undefined);
	}

	/** Applies a change of the user's settings to the live session (CLIENTS.md 3.1). Resolves whether it applied. */
	async updateOptions(nextActionPrediction: NextActionPredictionOptions): Promise<boolean> {
		try {
			await this._session.rpc.options.update({ execution: { nextActionPrediction } });
		} catch (error) {
			this._logService.warn('[NAP] options.update failed', error);
			return false;
		}
		if (this._store.isDisposed) {
			return true;
		}
		const served = this.served;
		const options: NextActionPredictionOptions = { ...this._options };
		for (const [option, value] of Object.entries(nextActionPrediction) as [keyof NextActionPredictionOptions, boolean | null][]) {
			if (value === null) {
				delete options[option];
			} else {
				options[option] = value;
			}
		}
		this._options = options;
		if (this.served !== served) {
			this._publish(undefined);
			this._resendInputs();
		}
		return true;
	}

	/** The chat's snapshot with the host's ids. */
	snapshot(): IAgentNextActionPredictionChange {
		return this._project(undefined);
	}

	/** When each window last had focus, for picking the notifier among the windows that show this chat. */
	setFocusTimes(focusedAt: (clientId: string) => number | undefined): void {
		this._focusedAt = focusedAt;
	}

	private _publish(suggestionId: string | undefined, notify?: boolean): void {
		this._seq = ++publishSeq;
		const change = this._project(suggestionId);
		// The runtime's one call to notify of a steer it offers, passed on only with that change (CLIENTS.md 3.7).
		const notifies = notify && change.suggestions.some(s => s.id === suggestionId && s.kind === 'steer');
		this._onDidChange.fire(notifies ? { ...change, notify: true } : change);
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
			...(s.mark ? { mark: s.mark } : {}),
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

	report(r: IAgentHostNextActionPredictionReport): void {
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
			...(r.afterMs !== undefined ? { afterMs: r.afterMs } : {}),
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
		// The composer's focus is part of its input (CLIENTS.md 3.10): re-sent at once on a change.
		const focused = (p: IAgentHostNextActionPredictionPresence | undefined) => !!p?.clientFocused && !!p.inputFocused;
		if (focused(previous?.presence) !== focused(presence)) {
			const tracked = this._inputs.get(composerInputId(clientId));
			if (tracked) {
				this._sendInput(clientId, tracked.box, tracked.request.text ?? '', focused(presence), tracked.request.length);
			}
		}
	}

	/** A client's unsent text in this chat's composer or one of its answer boxes, from its AHP actions. */
	updateInput(clientId: string, input: AgentHostNextActionPredictionInput): void {
		if (input.kind === 'composer') {
			const presence = this._presence.get(clientId)?.presence;
			this._sendInput(clientId, undefined, input.text, !!presence?.clientFocused && !!presence.inputFocused);
			return;
		}
		const runtimeRequestId = this._ahpToRuntime.get(input.requestId);
		if (runtimeRequestId) {
			// Typing in an answer box focuses it.
			this._sendInput(clientId, { requestId: runtimeRequestId, questionId: input.questionId }, input.text, input.text.length > 0);
		}
	}

	/** Sends the composer's input, or with `box` an answer box's, with its text. */
	private _sendInput(clientId: string, box: IAnswerBox | undefined, text: string, focused: boolean, length = text.length): void {
		const inputId = box ? answerInputId(clientId, box.requestId, box.questionId) : composerInputId(clientId);
		// Versions only grow for the connection's life, across bridges: a relaunched session's start below the old one's would be ignored.
		this._lastVersion = Math.max(this._lastVersion + 1, Date.now());
		const where = box ? { requestId: box.requestId, questionId: box.questionId } : {};
		const request: NextActionPredictionUpdateInputRequest = {
			inputId,
			version: this._lastVersion,
			...where,
			length,
			focused,
			...(length > 0 ? { text } : {}),
		};
		if (length > 0) {
			this._inputs.set(inputId, { clientId, box, request: { ...request, ...(text ? { text } : {}) } });
		} else {
			this._inputs.delete(inputId);
		}
		if (!this.served) {
			// Nothing may be sent now, but the runtime keeps the last text it got until a newer update: withdrawn once.
			if (this._textHeld.delete(inputId)) {
				this._updateInput({ inputId, version: this._lastVersion, ...where, length: 0, focused: false });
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
			if (tracked.box?.requestId === runtimeRequestId) {
				this._sendInput(tracked.clientId, tracked.box, '', false, 0);
			}
		}
	}

	/** Drops a disconnected client's inputs (`length: 0`) and presence. */
	clientDisconnected(clientId: string): void {
		for (const tracked of [...this._inputs.values()]) {
			if (tracked.clientId === clientId) {
				this._sendInput(clientId, tracked.box, '', false, 0);
			}
		}
		this.updatePresence(clientId, undefined);
	}

	/** After the state changed: the inputs as they now may be sent. */
	private _resendInputs(): void {
		for (const tracked of [...this._inputs.values()]) {
			this._sendInput(tracked.clientId, tracked.box, tracked.request.text ?? '', tracked.request.focused, tracked.request.length);
		}
	}

	async reportSessions(request: IAgentHostNextActionPredictionSessionsRequest): Promise<IAgentHostNextActionPredictionSessionsResult> {
		if (!this.served) {
			return { wanted: [] };
		}
		const result = await this._session.rpc.nextActionPrediction.reportSessions(request as ReportSessionsRequest);
		return { wanted: result.wanted.map(w => ({ resource: w.resource, from: w.from })) };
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
