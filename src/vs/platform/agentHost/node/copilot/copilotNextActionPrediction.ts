/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotSession, NextActionPredictionOptions, NextActionPredictionReportInteractionRequest, NextActionPredictionSnapshot as NextActionPredictionChangedData, NextActionPredictionUpdateInputRequest, NextActionSuggestion, SessionEventPayload } from '@microsoft/copilot-sdk';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { ILogService } from '../../../log/common/log.js';
import type { IAgentNextActionPrediction, IAgentNextActionPredictionChange } from '../../common/agent.js';
import { withNextActionPredictionSteer, type INextActionSuggestionTake } from '../../common/meta/agentNextActionPredictionMeta.js';
import { AgentSystemNotificationKind, toAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { MessageKind, ResponsePartKind, type Message, type ResponsePart } from '../../common/state/sessionState.js';
import { AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostNextActionPredictionWorkIqConfigKey, AgentHostNextActionPredictionSuggestRepliesConfigKey, AgentHostNextActionPredictionSuggestSteersConfigKey, AgentHostNextActionPredictionSuggestRedraftsConfigKey, AgentHostNextActionPredictionSuggestAnswersConfigKey, AgentHostNextActionPredictionSuggestPlanReviewsConfigKey } from '../../common/agentHostSchema.js';
import type { AgentHostNextActionPredictionInput, IAgentHostNextActionPredictionPresence, IAgentHostNextActionPredictionReport, IAgentHostNextActionPredictionSuggestOutcome, IAgentHostNextActionReportedSession, IAgentHostNextActionSuggestion, IAgentHostNextActionSuggestionAnswerRequest } from '../../common/agentHostNextActionPrediction.js';

/** A root `user.message` that is a steer Next Action Prediction applied: the runtime's only agent-authored `autopilot` message. */
export function isNextActionPredictionSteer(event: { readonly type: string; readonly agentId?: string; readonly data?: unknown }): boolean {
	const data = event.type === 'user.message' ? event.data as { readonly source?: unknown; readonly agentAuthored?: unknown } | undefined : undefined;
	return !event.agentId && data?.source === 'autopilot' && data.agentAuthored === true;
}

export function withoutModelNote(text: string): string {
	return text.replace(/\s*<system_reminder>[\s\S]*?<\/system_reminder>\s*$/, '');
}

export function appliedSteerMessage(text: string): Message {
	return { text: withoutModelNote(text), origin: { kind: MessageKind.Agent }, _meta: withNextActionPredictionSteer(undefined) };
}

/** Sets `key`, keeping only the latest entries: one whose event never comes is dropped in time. */
function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
	map.set(key, value);
	if (map.size > 16) {
		map.delete(map.keys().next().value!);
	}
}

/** The note for the model that ends the tool result of an answer Next Action Prediction gave, and no other. */
const automaticAnswerNote = '\n\n<system_reminder>\nThe user is away, so this answer was predicted on their behalf. Treat it as the user\'s likely preference, not as their own words or approval.\n</system_reminder>';

/** `text` without the note of an answer Next Action Prediction gave. Any other answer is kept whole. */
export function withoutAutomaticAnswerNote(text: string): string {
	return text.endsWith(automaticAnswerNote) ? text.slice(0, -automaticAnswerNote.length) : text;
}

function answeredByAssistant(answer: string): ResponsePart {
	return {
		kind: ResponsePartKind.SystemNotification,
		content: localize('copilot.answeredByAssistant', "Answered by your assistant: {0}", answer),
		_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.AutomaticAnswer }),
	};
}

/**
 * Labels the answers Next Action Prediction gave as the assistant's, by their tool result's `predicted` marker, with the
 * answer their record holds. Its actor, host automation, is other host automation's too. A record marked `predicted` whose
 * call has no tool events here, as in a staged Fusion pass that is never committed, is labeled by itself.
 */
export class AutomaticAnswers {
	private readonly _answers = new Map<string, string>();

	recorded(e: SessionEventPayload<'human_response.recorded'>, hasToolCall: (toolCallId: string) => boolean): ResponsePart | undefined {
		const r = e.data.response;
		if (e.agentId || !e.data.toolCallId) {
			return undefined;
		}
		const answer = r.responseKind === 'user_input' ? r.answer : r.responseKind === 'ask_user' ? Object.values(r.content).flat().join(', ') : '';
		if (e.data.predicted && !hasToolCall(e.data.toolCallId)) {
			return answeredByAssistant(answer);
		}
		setBounded(this._answers, e.data.toolCallId, answer);
		return undefined;
	}

	completed(e: SessionEventPayload<'tool.execution_complete'>): ResponsePart | undefined {
		const answer = this._answers.get(e.data.toolCallId);
		this._answers.delete(e.data.toolCallId);
		return answer !== undefined && (e.data.toolTelemetry?.properties as Record<string, unknown> | undefined)?.predicted === 'true' ? answeredByAssistant(answer) : undefined;
	}
}

const nextActionPredictionOptionSettings = [
	{ key: AgentHostNextActionPredictionEnabledConfigKey, option: 'enabled', default: false },
	{ key: AgentHostNextActionPredictionWorkIqConfigKey, option: 'workIq', default: false },
	{ key: AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, option: 'answerQuestions', default: false },
	{ key: AgentHostNextActionPredictionHarnessApplySteersConfigKey, option: 'applySteers', default: false },
	// Each kind of automatic suggestion is on unless the user turned it off, as in the runtime.
	{ key: AgentHostNextActionPredictionSuggestRepliesConfigKey, option: 'suggestReplies', default: true },
	{ key: AgentHostNextActionPredictionSuggestSteersConfigKey, option: 'suggestSteers', default: true },
	{ key: AgentHostNextActionPredictionSuggestRedraftsConfigKey, option: 'suggestRedrafts', default: true },
	{ key: AgentHostNextActionPredictionSuggestAnswersConfigKey, option: 'suggestAnswers', default: true },
	{ key: AgentHostNextActionPredictionSuggestPlanReviewsConfigKey, option: 'suggestPlanReviews', default: true },
] as const satisfies readonly { readonly key: string; readonly option: keyof NextActionPredictionOptions; readonly default: boolean }[];

export type NextActionPredictionOptionConfigKey = typeof nextActionPredictionOptionSettings[number]['key'];

export function nextActionPredictionOptions(configured: (key: NextActionPredictionOptionConfigKey) => unknown): NextActionPredictionOptions {
	const options: NextActionPredictionOptions = {};
	for (const { key, option, default: fallback } of nextActionPredictionOptionSettings) {
		options[option] = (configured(key) ?? fallback) === true;
	}
	return options;
}

export function nextActionPredictionOptionsUpdate(applied: NextActionPredictionOptions | undefined, now: NextActionPredictionOptions): NextActionPredictionOptions | undefined {
	if (!applied) {
		return now;
	}
	const update: NextActionPredictionOptions = {};
	for (const { option, default: fallback } of nextActionPredictionOptionSettings) {
		if ((applied[option] ?? fallback) !== (now[option] ?? fallback)) {
			update[option] = now[option] ?? fallback;
		}
	}
	return Object.keys(update).length ? update : undefined;
}

export class NextActionPredictionSnapshot {
	epoch = -1;
	revision = -1;
	suggestions: readonly NextActionSuggestion[] = [];

	accept(next: NextActionPredictionChangedData): boolean {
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
	readonly focusedWithChatAt: number;
	readonly reportedAt: number;
}

/** The window that last had the chat in focus, else the one focused last, else the one that reported last. */
function pickNextActionNotifier(entries: ReadonlyMap<string, IPresenceEntry>, focusedAt: (clientId: string) => number | undefined): string | undefined {
	const ranked = [...entries].map(([clientId, entry]) => ({ clientId, rank: [entry.focusedWithChatAt, focusedAt(clientId) ?? -1, entry.reportedAt] }));
	return ranked.sort((a, b) => b.rank[0] - a.rank[0] || b.rank[1] - a.rank[1] || b.rank[2] - a.rank[2])[0]?.clientId;
}

function composerInputId(clientId: string): string {
	return `ahp-draft:${clientId}`;
}

function answerInputId(clientId: string, runtimeRequestId: string, questionId: string): string {
	return `ahp-answer:${clientId}:${runtimeRequestId}:${questionId}`;
}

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
	readonly request: IAgentHostNextActionSuggestionAnswerRequest;
	readonly questionIds?: readonly string[];
}

export class CopilotNextActionPredictionBridge extends Disposable {
	private readonly _snapshot = new NextActionPredictionSnapshot();
	private _focusedAt: (clientId: string) => number | undefined = () => undefined;

	private readonly _answeredWith = new Map<string, string>();
	private readonly _sentFrom = new Map<string, string>();
	/** The text of each suggestion lately offered, which an `applied` report carries: the runtime may no longer hold it. */
	private readonly _texts = new Map<string, string>();
	/** The latest `user.message` ids: a send's event can come before its id. */
	private readonly _recorded: string[] = [];
	private _taken: { readonly id: string } | undefined;
	get taken() {
		return this._taken;
	}
	/** What a released runtime session of the chat last offered: shown until this one offers its own or the chat moves on. */
	private _kept: readonly IAgentHostNextActionSuggestion[] = [];
	private readonly _runtimeToAhp = new Map<string, IRequestLink>();
	private readonly _ahpToRuntime = new Map<string, string>();

	private readonly _presence = new Map<string, IPresenceEntry>();
	private readonly _inputs = new Map<string, ITrackedInput>();
	/** Whether the runtime session took the options, before which it is sent no input or report. */
	private _installed = false;
	private readonly _unsentRequests: NextActionPredictionReportInteractionRequest[] = [];
	private _lastVersion = 0;
	/** The runtime's answers to the inputs sent: it may handle a later call first, so a request for a suggestion waits for them all. */
	private _inputSent: Promise<unknown> = Promise.resolve();
	private _reportedSessions = false;
	private _readSessions: (() => Promise<readonly IAgentHostNextActionReportedSession[]>) | undefined;
	private _sessionsRead = 0;

	private readonly _onDidChange = this._register(new Emitter<IAgentNextActionPredictionChange>());
	readonly onDidChange: Event<IAgentNextActionPredictionChange> = this._onDidChange.event;

	constructor(
		readonly chat: URI,
		private readonly _rpc: Pick<CopilotSession['rpc'], 'nextActionPrediction' | 'options'>,
		onChanged: Event<NextActionPredictionChangedData>,
		private _shareClientData: boolean,
		private readonly _logService: ILogService,
		/** The session's pending options updates, such as the one that turns Next Action Prediction on. */
		private readonly _optionsApplied: () => Promise<unknown> = () => Promise.resolve(),
	) {
		super();
		this._register(onChanged(data => {
			if (this._snapshot.accept(data)) {
				this._publish();
			}
		}));
	}

	get served(): boolean {
		return this._shareClientData;
	}

	setShareClientData(enabled: boolean): void {
		if (enabled === this._shareClientData) {
			return;
		}
		this._shareClientData = enabled;
		if (!enabled) {
			this._kept = [];
			for (const { clientId, box } of this._inputs.values()) {
				this._sendInput(clientId, box, '', false);
			}
			if (this._reportedSessions) {
				this._reportedSessions = false;
				void this._rpc.nextActionPrediction.reportSessions({ sessions: [] })
					.catch(error => this._logService.trace('[NAP] reportSessions dropped', error));
			}
		}
		this._publish();
	}

	start(launched?: NextActionPredictionChangedData): void {
		if (launched) {
			this._snapshot.accept(launched);
		}
		this._publish();
	}

	/** Takes on what the chat's released runtime session showed, as of its last publish, and what the user took there. */
	adopt(released: IAgentNextActionPredictionChange, taken: CopilotNextActionPredictionBridge['taken']): void {
		this._snapshot.epoch = released.epoch;
		this._snapshot.revision = released.revision;
		this._kept = released.suggestions;
		this._taken = taken ?? released.suggestions.filter(s => s.taken).map(s => ({ id: s.id }))[0];
	}

	private _moveOn(): void {
		if (this._kept.length) {
			this._kept = [];
			this._publish();
		}
	}

	async updateOptions(nextActionPrediction: NextActionPredictionOptions): Promise<boolean> {
		try {
			const { success } = await this._rpc.options.update({ execution: { nextActionPrediction } });
			if (this._store.isDisposed) {
				return false;
			}
			if (!success) {
				this._logService.warn('[Next Action Prediction] runtime did not apply options.update');
			} else {
				this._installed = true;
				for (const request of this.takeUnsentRequests()) {
					this.sendInteraction(request);
				}
				// Turning it on starts the runtime's prediction without the reported sessions, or the input sent before then. The
				// input reaches the runtime before the update counts as applied, so a suggestion waiting for the update follows it.
				void this._reportSessions();
				if (nextActionPrediction.enabled) {
					await Promise.all([...this._inputs.values()].map(({ clientId, box, text, focused }) => this._sendInput(clientId, box, text, focused)));
				}
			}
			return success;
		} catch (error) {
			this._logService.warn('[Next Action Prediction] options.update failed', error);
			return false;
		}
	}

	setFocusTimes(focusedAt: (clientId: string) => number | undefined): void {
		this._focusedAt = focusedAt;
	}

	private _publish(): void {
		if (this._snapshot.suggestions.length) {
			this._kept = [];
		}
		const change = this.snapshot();
		change.suggestions.forEach(s => setBounded(this._texts, s.id, s.text));
		this._onDidChange.fire(change);
	}

	snapshot(): IAgentNextActionPredictionChange {
		const notifier = pickNextActionNotifier(this._presence, this._focusedAt);
		return {
			chat: this.chat.toString(),
			epoch: Math.max(0, this._snapshot.epoch),
			revision: Math.max(0, this._snapshot.revision),
			suggestions: (this._kept.length ? this._kept : this._snapshot.suggestions.map(s => this._projectSuggestion(s))).map(s => s.id === this._taken?.id ? { ...s, taken: true } : s),
			served: this.served,
			...(notifier ? { notifier } : {}),
		};
	}

	private _projectSuggestion(s: NextActionSuggestion): IAgentHostNextActionSuggestion {
		const link = s.answers && this._runtimeToAhp.get(s.answers.requestId);
		return {
			id: s.id,
			kind: s.kind,
			text: s.text,
			...(s.answers ? {
				answers: {
					request: link?.request ?? 'user_input',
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
			...(s.externalInstruction ? { externalInstruction: true } : {}),
		};
	}

	linkRequest(runtimeRequestId: string | undefined, ahpRequestId: string, request: IAgentHostNextActionSuggestionAnswerRequest, questionIds?: readonly string[]): void {
		if (!runtimeRequestId) {
			return;
		}
		this._runtimeToAhp.set(runtimeRequestId, { ahpId: ahpRequestId, request, ...(questionIds ? { questionIds } : {}) });
		this._ahpToRuntime.set(ahpRequestId, runtimeRequestId);
		if (this._snapshot.suggestions.some(s => s.answers?.requestId === runtimeRequestId)) {
			this._publish();
		}
	}

	report(r: IAgentHostNextActionPredictionReport): void {
		// A kept reply the user dismisses is gone, as one the runtime offers is.
		if (r.action === 'dismissed' && this._kept.some(s => s.id === r.suggestionId)) {
			this._kept = [];
			this._publish();
		}
		if (r.action === 'applied') {
			const requestId = r.requestId !== undefined ? this._ahpToRuntime.get(r.requestId) ?? r.requestId : undefined;
			if (requestId) {
				setBounded(this._answeredWith, requestId, r.suggestionId);
			}
			return;
		}
		void this._reportInteraction({ suggestionId: r.suggestionId, action: r.action, ...(r.reason !== undefined ? { reason: r.reason } : {}) });
		if (r.action === 'accepted') {
			const changed = this._taken?.id !== r.suggestionId;
			this._taken = { id: r.suggestionId };
			if (changed && this._snapshot.suggestions.some(s => s.id === r.suggestionId)) {
				this._publish();
			}
		} else if (r.action === 'dismissed' && r.suggestionId === this._taken?.id) {
			this._taken = undefined;
		}
	}

	async suggest(): Promise<IAgentHostNextActionPredictionSuggestOutcome> {
		try {
			await Promise.all([this._inputSent, this._optionsApplied()]);
			return await this._rpc.nextActionPrediction.suggest();
		} catch (error) {
			this._logService.warn('[Next Action Prediction] suggest failed', error);
			return { reason: 'failed' };
		}
	}

	private _reportInteraction(request: NextActionPredictionReportInteractionRequest): void {
		const suggestedText = request.action === 'applied' ? this._texts.get(request.suggestionId) : undefined;
		this.sendInteraction(suggestedText !== undefined ? { ...request, suggestedText } : request);
	}

	sendInteraction(request: NextActionPredictionReportInteractionRequest): void {
		if (!this._installed) {
			this._unsentRequests.push(request);
			return;
		}
		void this._rpc.nextActionPrediction.reportInteraction(request)
			.catch(error => this._logService.trace(`[NAP] report ${request.action} dropped`, error));
	}

	takeUnsentRequests(): NextActionPredictionReportInteractionRequest[] {
		return this._unsentRequests.splice(0);
	}

	/** Reports a take before its send, which doesn't wait for it: the runtime credits an accept that comes after the send. */
	beforeSend(take: INextActionSuggestionTake | undefined): void {
		const taken = this._taken;
		this._taken = undefined;
		if (take && take.id === taken?.id) {
			return;
		}
		if (take) {
			void this._reportInteraction({ suggestionId: take.id, action: 'accepted' });
		}
	}

	sent(take: INextActionSuggestionTake | undefined, messageId: string): void {
		if (take && this._recorded.includes(messageId)) {
			void this._reportInteraction({ suggestionId: take.id, action: 'applied', messageId });
		} else if (take) {
			setBounded(this._sentFrom, messageId, take.id);
		}
	}

	messageRecorded(messageId: string | undefined): void {
		this._moveOn();
		const suggestionId = messageId !== undefined ? this._sentFrom.get(messageId) : undefined;
		if (suggestionId !== undefined && messageId !== undefined) {
			this._sentFrom.delete(messageId);
			void this._reportInteraction({ suggestionId, action: 'applied', messageId });
		} else if (messageId !== undefined) {
			this._recorded.push(messageId);
			this._recorded.splice(0, this._recorded.length - 8);
		}
	}

	answerRecorded(runtimeRequestId: string): void {
		this._moveOn();
		const suggestionId = this._answeredWith.get(runtimeRequestId);
		if (suggestionId !== undefined) {
			this._answeredWith.delete(runtimeRequestId);
			void this._reportInteraction({ suggestionId, action: 'applied', requestId: runtimeRequestId });
		}
	}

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
		for (const tracked of [...this._inputs.values()]) {
			if (tracked.clientId === clientId) {
				const focused = this._focused(clientId, tracked.box, tracked.text);
				if (focused !== tracked.focused) {
					this._sendInput(clientId, tracked.box, tracked.text, focused);
				}
			}
		}
	}

	private _focused(clientId: string, box: IAnswerBox | undefined, text: string): boolean {
		const presence = this._presence.get(clientId)?.presence;
		if (!presence?.clientFocused) {
			return false;
		}
		if (!box) {
			// A slash command or a shell line is never read for a prediction, as in the CLI: it counts as unfocused.
			return presence.inputFocused && !/^\s*[/!]/.test(text);
		}
		const answer = presence.focusedAnswer;
		const runtimeRequestId = answer && this._ahpToRuntime.get(answer.requestId);
		return !!answer && runtimeRequestId === box.requestId && this._runtimeToAhp.get(runtimeRequestId)?.questionIds?.[answer.question] === box.questionId;
	}

	updateInput(clientId: string, input: AgentHostNextActionPredictionInput): void {
		const presence = this._presence.get(clientId)?.presence;
		if (!this.served || !presence?.shareClientData) {
			return;
		}
		if (input.kind === 'composer') {
			this._sendInput(clientId, undefined, input.text, this._focused(clientId, undefined, input.text));
			return;
		}
		const runtimeRequestId = this._ahpToRuntime.get(input.requestId);
		if (runtimeRequestId) {
			const box = { requestId: runtimeRequestId, questionId: input.questionId };
			this._sendInput(clientId, box, input.text, this._focused(clientId, box, input.text));
		}
	}

	private _sendInput(clientId: string, box: IAnswerBox | undefined, text: string, focused: boolean): Promise<unknown> {
		const inputId = box ? answerInputId(clientId, box.requestId, box.questionId) : composerInputId(clientId);
		// Versions only grow for the connection's life, across bridges: a relaunched session's start below the old one's would be ignored.
		this._lastVersion = Math.max(this._lastVersion + 1, Date.now());
		// Only a form's fields are in its request's schema: the runtime would hide another box's words as a secret's.
		const where = box ? { requestId: box.requestId, ...(this._runtimeToAhp.get(box.requestId)?.request === 'elicitation' ? { questionId: box.questionId } : {}) } : {};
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
		if (!this._installed) {
			return Promise.resolve();
		}
		const sent = this._rpc.nextActionPrediction.updateInput(request)
			.catch(error => this._logService.trace('[NAP] updateInput dropped', error));
		this._inputSent = this._inputSent.then(() => sent);
		return sent;
	}

	settleRequest(runtimeRequestId: string | undefined): void {
		if (!runtimeRequestId) {
			return;
		}
		const link = this._runtimeToAhp.get(runtimeRequestId);
		this._runtimeToAhp.delete(runtimeRequestId);
		if (link && this._ahpToRuntime.get(link.ahpId) === runtimeRequestId) {
			this._ahpToRuntime.delete(link.ahpId);
		}
		for (const [inputId, tracked] of [...this._inputs]) {
			if (tracked.box?.requestId === runtimeRequestId) {
				this._inputs.delete(inputId);
			}
		}
	}

	reportSessions(read: () => Promise<readonly IAgentHostNextActionReportedSession[]>): void {
		this._readSessions = read;
		void this._reportSessions();
	}

	private async _reportSessions(): Promise<void> {
		const read = ++this._sessionsRead;
		const sessions = this.served ? await this._readSessions?.().catch(() => undefined) : undefined;
		if (sessions && read === this._sessionsRead && this.served) {
			this._reportedSessions = sessions.length > 0;
			await this._rpc.nextActionPrediction.reportSessions({ sessions: [...sessions] })
				.catch(error => this._logService.trace('[NAP] reportSessions dropped', error));
		}
	}

}

export class CopilotNextActionPredictionHub extends Disposable implements IAgentNextActionPrediction {
	private readonly _bridges = new ResourceMap<CopilotNextActionPredictionBridge>();
	private readonly _presenceByClient = new Map<string, readonly IAgentHostNextActionPredictionPresence[]>();
	private readonly _focusedAt = new Map<string, number>();
	private readonly _released = new ResourceMap<IAgentNextActionPredictionChange>();
	/** The kept replies restored while Next Action Prediction is off on this host, offered once it is on. */
	private readonly _dormant = new ResourceMap<IAgentNextActionPredictionChange>();
	private _enabled = true;
	/** What the user took of a released chat's suggestions, and did with them until the chat resumes. */
	private readonly _carried = new ResourceMap<{ readonly taken: CopilotNextActionPredictionBridge['taken']; readonly reports: IAgentHostNextActionPredictionReport[]; readonly requests: NextActionPredictionReportInteractionRequest[] }>();
	private readonly _inputs = new ResourceMap<Map<string, AgentHostNextActionPredictionInput>>();
	/** The take of each turn the host is about to send, until the turn's session sends it. */
	private readonly _takes = new Map<string, INextActionSuggestionTake>();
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
		const released = this._released.get(chat);
		const carried = this._carried.get(chat);
		this._released.delete(chat);
		this._carried.delete(chat);
		this._dormant.delete(chat);
		if (released && bridge.served) {
			bridge.adopt(released, carried?.taken);
		}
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
		for (const request of bridge.served ? carried?.requests ?? [] : []) {
			bridge.sendInteraction(request);
		}
		for (const report of bridge.served ? carried?.reports ?? [] : []) {
			bridge.report(report);
		}
		return toDisposable(() => {
			listener.dispose();
			if (this._bridges.get(chat) === bridge) {
				this._bridges.delete(chat);
				// The last reply stays on offer while no runtime session runs the chat, until a resumed one offers its own or
				// the chat moves on. It still counts as served until it resumes.
				const { epoch, revision, served, suggestions } = bridge.snapshot();
				const released: IAgentNextActionPredictionChange = { chat: chat.toString(), epoch, revision, suggestions: suggestions.filter(s => s.kind === 'reply' && !s.answers), served, kept: true };
				if (served) {
					this._released.set(chat, released);
					const taken = bridge.taken;
					const requests = bridge.takeUnsentRequests();
					if (released.suggestions.length || taken || requests.length) {
						this._carried.set(chat, { taken, reports: [], requests });
					}
				}
				this._onDidChange.fire(released);
			}
		});
	}

	restoreKept(kept: IAgentNextActionPredictionChange): void {
		const chat = URI.parse(kept.chat);
		if (!this._enabled) {
			this._dormant.set(chat, kept);
		} else if (!this._bridges.has(chat) && !this._released.has(chat)) {
			this._released.set(chat, kept);
			this._onDidChange.fire(kept);
		}
	}

	/** Follows whether Next Action Prediction is on for this host: off, it stops serving released chats. */
	setEnabled(enabled: boolean): void {
		this._enabled = enabled;
		if (!enabled) {
			this.stopServingReleased();
			return;
		}
		for (const [chat, kept] of [...this._dormant]) {
			this._dormant.delete(chat);
			this.restoreKept(kept);
		}
	}

	snapshots(): IAgentNextActionPredictionChange[] {
		return [...[...this._bridges.values()].map(bridge => bridge.snapshot()), ...this._released.values()];
	}

	stopServingReleased(): void {
		for (const [chat, released] of [...this._released]) {
			this._released.delete(chat);
			this._carried.delete(chat);
			this._inputs.delete(chat);
			this._onDidChange.fire({ ...released, suggestions: [], served: false });
		}
	}

	attribute(turnId: string, take: INextActionSuggestionTake): void {
		setBounded(this._takes, turnId, take);
	}

	async suggest(chat: URI): Promise<IAgentHostNextActionPredictionSuggestOutcome> {
		return await this._bridges.get(chat)?.suggest() ?? { reason: 'ineligible' };
	}

	takeFor(turnId: string): INextActionSuggestionTake | undefined {
		const take = this._takes.get(turnId);
		this._takes.delete(turnId);
		return take;
	}

	forgetReleased(chat: URI): void {
		if (!this._bridges.has(chat)) {
			this._dormant.delete(chat);
			this._released.delete(chat);
			this._carried.delete(chat);
			this._inputs.delete(chat);
		}
	}

	forgetChat(chat: URI): void {
		this._bridges.delete(chat);
		this._dormant.delete(chat);
		this._released.delete(chat);
		this._carried.delete(chat);
		this._inputs.delete(chat);
	}

	report(chat: URI, report: IAgentHostNextActionPredictionReport): void {
		const bridge = this._bridges.get(chat);
		if (bridge) {
			bridge.report(report);
		} else {
			this._carried.get(chat)?.reports.push(report);
			const released = this._released.get(chat);
			if (released && report.action === 'dismissed' && released.suggestions.some(s => s.id === report.suggestionId)) {
				const change = { ...released, suggestions: [] };
				this._released.set(chat, change);
				this._onDidChange.fire(change);
			} else if (released && report.action === 'accepted' && released.suggestions.some(s => s.id === report.suggestionId && !s.taken)) {
				const change = { ...released, suggestions: released.suggestions.map(s => s.id === report.suggestionId ? { ...s, taken: true } : s) };
				this._released.set(chat, change);
				this._onDidChange.fire(change);
			}
		}
	}

	updatePresence(clientId: string, presence: readonly IAgentHostNextActionPredictionPresence[]): void {
		this._presenceByClient.set(clientId, presence);
		for (const [chat, inputs] of this._inputs) {
			if (!this._canShareClientData(chat, clientId) && inputs.delete(clientId) && !inputs.size) {
				this._inputs.delete(chat);
			}
		}
		if (presence.some(p => p.clientFocused)) {
			this._focusedAt.set(clientId, Date.now());
		}
		for (const [chat, bridge] of this._bridges) {
			bridge.updatePresence(clientId, presence.find(p => p.chat === chat.toString()));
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
			bridge.updatePresence(clientId, undefined);
		}
	}
}
