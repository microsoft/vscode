/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { SessionEvent, SessionEventPayload } from '@microsoft/copilot-sdk';
import { getDurationString } from '../../../../base/common/date.js';
import { escapeMarkdownSyntaxTokens, MarkdownString } from '../../../../base/common/htmlContent.js';
import { hasKey, isObject } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
import { AgentSystemNotificationKind, toAgentSystemNotificationMeta, type AgentFusionProgressStatus } from '../../common/meta/agentSystemNotificationMeta.js';
import { readToolCallMeta, toToolCallMeta, type FusionPassVerdict, type IFusionPhaseMeta } from '../../common/meta/agentToolCallMeta.js';
import { ResponsePartKind, ToolCallStatus, ToolCallConfirmationReason, ToolResultContentType, type ToolCallRunningState, type ToolCallCompletedState } from '../../common/state/sessionState.js';
import type { SystemNotificationResponsePart } from '../../common/state/protocol/state.js';

export const copilotFusionEventTypes = [
	'session.fusion_route_started', 'session.fusion_resolved', 'session.fusion_route_failed',
	'assistant.fusion_phase_started', 'assistant.fusion_phase_activity',
	'assistant.fusion_phase_completed', 'assistant.fusion_phase_failed', 'session.fusion_completed',
] as const;
export type CopilotFusionEvent = SessionEventPayload<typeof copilotFusionEventTypes[number]>;
const fusionEventTypes: ReadonlySet<string> = new Set(copilotFusionEventTypes);

export function isCopilotFusionEvent(event: SessionEvent): event is CopilotFusionEvent {
	return fusionEventTypes.has(event.type);
}

/** The id of the tool call that presents a Fusion phase, and of that phase's child chat. */
export function getFusionPhaseToolCallId(fusionId: string, phaseId: string): string {
	return `fusion:${fusionId}:${phaseId}`;
}

/** A pass row without its saved output, for the pass whose output the response already shows as its answer. */
export function withoutFusionPassSavedOutput<T extends ToolCallRunningState | ToolCallCompletedState>(toolCall: T): T {
	const phase = readToolCallMeta(toolCall).fusionPhase;
	if (!phase?.outputSaved) {
		return toolCall;
	}
	const fusionPhase = Object.fromEntries(Object.entries(phase).filter(([key]) => key !== 'output' && key !== 'outputSaved'));
	return { ...toolCall, _meta: { ...toolCall._meta, fusionPhase } };
}

export const COPILOT_FUSION_PHASE_AGENT_NAME = 'hydrafusion-phase';

/**
 * Where a phase's output shows: `inline` phases stream into the response with no row of their own, `childChat` phases
 * show a pill that opens their own chat, and a `pass` (`chat.experimental.fusionInlinePasses.enabled`) is a row in the
 * response with all of its output streaming under it, like any chat response.
 */
export type FusionPhasePresentation = 'inline' | 'childChat' | 'pass';

export function getFusionPhasePresentation(phaseKind: FusionPhase['phaseKind']): Exclude<FusionPhasePresentation, 'pass'> {
	switch (phaseKind) {
		case 'primary':
		case 'draft':
		case 'follow_up':
			return 'inline';
		case 'judge':
		case 'critic':
		case 'repair':
		case 'revision':
		default:
			return 'childChat';
	}
}

/** Renders a review phase's structured output (critic or judge) as markdown, falling back to its raw text. */
export function formatFusionReviewContent(content: string): string | undefined {
	const text = content.trim();
	if (!text) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return text;
	}
	if (!isObject(parsed)) {
		return text;
	}
	const review = parsed as { assessment?: unknown; score?: unknown; feedback?: unknown; rationale?: unknown; defect?: unknown };
	const paragraphs: string[] = [];
	const bold = (text: string) => `**${escapeMarkdownSyntaxTokens(text)}**`;
	if (review.assessment === 'approve') {
		paragraphs.push(bold(localize('copilot.fusion.review.approved', "Approved")));
	} else if (review.assessment === 'revise') {
		paragraphs.push(bold(localize('copilot.fusion.review.revise', "Changes requested")));
	}
	if (typeof review.score === 'number') {
		paragraphs.push(bold(localize('copilot.fusion.review.score', "Score: {0}/5", review.score)));
	}
	const explanation = typeof review.feedback === 'string' ? review.feedback : typeof review.rationale === 'string' ? review.rationale : undefined;
	if (explanation) {
		paragraphs.push(escapeMarkdownSyntaxTokens(explanation));
	}
	if (isObject(review.defect)) {
		const defect = review.defect as { target?: unknown; evidence?: unknown };
		const details = [defect.target, defect.evidence].filter((value): value is string => typeof value === 'string' && value.length > 0).join(' — ');
		if (details) {
			paragraphs.push(`${bold(localize('copilot.fusion.review.issue', "Issue:"))} ${escapeMarkdownSyntaxTokens(details)}`);
		}
	}
	return paragraphs.length ? paragraphs.join('\n\n') : text;
}

/** Reads a review's outcome and score from its structured output, falling back to the runtime's verdict. */
export function readFusionReviewVerdict(content: string | undefined, verdict: string | null | undefined): { readonly verdict?: FusionPassVerdict; readonly score?: number } {
	let review: { assessment?: unknown; score?: unknown } | undefined;
	try {
		const parsed: unknown = content ? JSON.parse(content.trim()) : undefined;
		review = isObject(parsed) ? parsed as { assessment?: unknown; score?: unknown } : undefined;
	} catch {
		review = undefined;
	}
	const assessment = review?.assessment ?? verdict;
	const result: { verdict?: FusionPassVerdict; score?: number } = {};
	if (assessment === 'approve' || assessment === 'accept') {
		result.verdict = 'approved';
	} else if (assessment === 'revise' || assessment === 'reject') {
		result.verdict = 'changesRequested';
	}
	if (typeof review?.score === 'number' && Number.isFinite(review.score)) {
		result.score = review.score;
	}
	return result;
}

/**
 * A review pass's output as its row shows it, in the GitHub Copilot app's order: the outcome with the score on one
 * line, the explanation, then the issue's target and its evidence. The reviewer's own text stays Markdown, like any
 * model output in the chat, so its inline code renders. Raw text that is not a structured review is kept.
 */
export function formatFusionPassReviewOutput(content: string, verdict: FusionPassVerdict | undefined): string | undefined {
	const text = content.trim();
	if (!text) {
		return undefined;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return text;
	}
	if (!isObject(parsed)) {
		return text;
	}
	const review = parsed as { score?: unknown; feedback?: unknown; rationale?: unknown; defect?: unknown };
	const paragraphs: string[] = [];
	const outcome = verdict === 'approved' ? localize('copilot.fusion.pass.review.approved', "Approved")
		: verdict === 'changesRequested' ? localize('copilot.fusion.pass.review.changesRequested', "Changes requested") : undefined;
	const score = typeof review.score === 'number' && Number.isFinite(review.score) ? localize('copilot.fusion.pass.review.score', "Score: {0}/5", review.score) : undefined;
	if (outcome || score) {
		paragraphs.push([outcome && `**${escapeMarkdownSyntaxTokens(outcome)}**`, score && escapeMarkdownSyntaxTokens(score)].filter(Boolean).join(' \u00b7 '));
	}
	const explanation = typeof review.feedback === 'string' ? review.feedback.trim() : typeof review.rationale === 'string' ? review.rationale.trim() : undefined;
	if (explanation) {
		paragraphs.push(explanation);
	}
	if (isObject(review.defect)) {
		const defect = review.defect as { target?: unknown; evidence?: unknown };
		const target = typeof defect.target === 'string' ? defect.target.trim() : '';
		const evidence = typeof defect.evidence === 'string' ? defect.evidence.trim() : '';
		if (target || evidence) {
			paragraphs.push(`**${escapeMarkdownSyntaxTokens(localize('copilot.fusion.pass.review.issue', "Issue:"))}** ${target || evidence}`);
		}
		if (target && evidence) {
			paragraphs.push(evidence);
		}
	}
	return paragraphs.length ? paragraphs.join('\n\n') : text;
}

/** The reason a pass failed, as text, from the runtime's machine-readable reason. */
export function formatFusionPassFailureReason(reason: string | undefined): string | undefined {
	const value = reason?.trim();
	if (!value) {
		return undefined;
	}
	switch (value) {
		case 'timeout':
		case 'timed_out':
			return localize('copilot.fusion.failure.timeout', "Timed out");
		case 'rate_limited':
			return localize('copilot.fusion.failure.rateLimited', "Rate limited");
		case 'model_unavailable':
			return localize('copilot.fusion.failure.modelUnavailable', "Model unavailable");
		case 'model_error':
		case 'provider_error':
			return localize('copilot.fusion.failure.modelError', "The model returned an error");
		case 'context_length_exceeded':
			return localize('copilot.fusion.failure.contextLength', "The conversation is too long for this model");
		case 'invalid_output':
			return localize('copilot.fusion.failure.invalidOutput', "The model returned output that could not be used");
		default: {
			const words = value.replace(/[_-]+/g, ' ').trim();
			return words.charAt(0).toUpperCase() + words.slice(1);
		}
	}
}

function isUncommittedFusionOutput(ephemeral: boolean | undefined, fusion: { readonly commitId?: string | null } | undefined): boolean {
	return ephemeral === true && fusion !== undefined && (fusion.commitId === undefined || fusion.commitId === null);
}

/**
 * Provisional phase conversations are not the authoritative parent transcript.
 *
 * Besides whole messages and tool rows, a staged root phase streams its model
 * output as provisional copies of the ordinary stream events. `assistant.tool_call_delta`
 * is left to the ordinary tool-input stream, which already handles provisional tools.
 */
export function isProvisionalFusionConversationEvent(event: SessionEvent): boolean {
	switch (event.type) {
		case 'assistant.message':
		case 'tool.execution_start':
		case 'tool.execution_complete':
			return isUncommittedFusionOutput(event.ephemeral, event.data.fusion);
		case 'assistant.message_start':
		case 'assistant.message_delta':
		case 'assistant.reasoning_delta':
		case 'assistant.reasoning':
			// Only a root phase's output is staged; a subagent keeps its own stream.
			return !event.agentId && isUncommittedFusionOutput(event.ephemeral, event.data.fusion);
		default:
			return false;
	}
}

export interface ICopilotFusionProgressUpdate {
	readonly activity: string | undefined;
	readonly part?: SystemNotificationResponsePart;
	readonly phase?: {
		readonly toolCall: ToolCallRunningState | ToolCallCompletedState;
		readonly isNew: boolean;
		readonly presentation: FusionPhasePresentation;
		readonly outcome?: SystemNotificationResponsePart;
	};
}

type FusionPhase = SessionEventPayload<'assistant.fusion_phase_started'>['data'];

function patternLabel(pattern: SessionEventPayload<'session.fusion_resolved'>['data']['pattern']): string {
	switch (pattern) {
		case 'single': return localize('copilot.fusion.single', "Single");
		case 'cascade': return localize('copilot.fusion.cascade', "Cascade");
		case 'critique': return localize('copilot.fusion.critique', "Critique");
	}
}

function phaseLabel(kind: FusionPhase['phaseKind'], pattern: FusionPhase['pattern'] | undefined, passWording = false): string {
	if (passWording) {
		// The GitHub Copilot app's names for each step.
		switch (kind) {
			case 'primary': return localize('copilot.fusion.pass.primary', "Main pass");
			case 'judge': return localize('copilot.fusion.pass.judge', "Review pass");
			case 'repair': return localize('copilot.fusion.pass.repair', "Fix pass");
			case 'draft': return localize('copilot.fusion.pass.draft', "Draft pass");
			case 'critic': return localize('copilot.fusion.pass.critic', "Critique pass");
			case 'revision': return localize('copilot.fusion.pass.revision', "Revision pass");
			case 'follow_up': return localize('copilot.fusion.pass.followUp', "Follow-up pass");
		}
	}
	switch (kind) {
		case 'primary': return localize('copilot.fusion.primary', "Main pass");
		case 'judge': return localize('copilot.fusion.judge', "Review pass");
		case 'repair': return localize('copilot.fusion.repair', "Fix-up pass");
		case 'draft': return pattern === 'critique' ? localize('copilot.fusion.draft', "First pass") : localize('copilot.fusion.primary', "Main pass");
		case 'critic': return localize('copilot.fusion.critic', "Critique pass");
		case 'revision': return localize('copilot.fusion.revision', "Revision pass");
		case 'follow_up': return localize('copilot.fusion.followUp', "Follow-up pass");
	}
}

function milestone(summary: string, status: AgentFusionProgressStatus, fusionModel: string | undefined, details?: string, fusionFallbackModel?: string): SystemNotificationResponsePart {
	const content = new MarkdownString().appendText(summary);
	if (details) {
		content.appendMarkdown('\n\n').appendText(details);
	}
	return {
		kind: ResponsePartKind.SystemNotification,
		content: { markdown: content.value },
		_meta: toAgentSystemNotificationMeta({
			kind: AgentSystemNotificationKind.FusionProgress,
			fusionStatus: status,
			fusionModel,
			fusionFallbackModel,
		}),
	};
}

/** Shared live/history projection. Never copies phase content, prompts, or tool arguments. */
export class CopilotFusionProgress {
	private readonly _milestones = new Set<string>();
	private readonly _finishedFusions = new Set<string>();
	private _attemptId: string | undefined;
	private _fusionId: string | undefined;
	/** The HydraFusion model the runtime routed with, kept for milestones whose event doesn't name it. */
	private _syntheticModel: string | undefined;
	private _phase: FusionPhase | undefined;
	private _activity: string | undefined;
	private _inFlight = false;
	private _interrupted = false;
	private readonly _phaseTools = new Map<string, ToolCallRunningState | ToolCallCompletedState>();
	private readonly _patterns = new Map<string, FusionPhase['pattern']>();
	private _inlinePassesRequested = false;
	private _inlinePasses = false;
	private _savedOutput = false;

	/** The HydraFusion model the runtime is routing the current turn with, when it has named one. */
	get syntheticModel(): string | undefined {
		return this._syntheticModel;
	}

	/** Whether the current run shows its passes inline, as `chat.experimental.fusionInlinePasses.enabled` was when it started. */
	get inlinePasses(): boolean {
		return this._inlinePasses;
	}

	/** Whether a pass is running. History cannot tell on its own, as the runtime does not keep the event for a pass starting. */
	get hasRunningPhase(): boolean {
		return !!this._phase;
	}

	/** Sets how runs that start from now on show their passes; a run keeps the presentation it started with. */
	setInlinePasses(enabled: boolean): void {
		this._inlinePassesRequested = enabled;
	}

	/**
	 * Shows each pass's saved final output under its row, for runs rebuilt from history, where the
	 * live output of passes other than the answer is not kept.
	 */
	setSavedOutput(enabled: boolean): void {
		this._savedOutput = enabled;
	}

	private _getPresentation(phaseKind: FusionPhase['phaseKind']): FusionPhasePresentation {
		return this._inlinePasses ? 'pass' : getFusionPhasePresentation(phaseKind);
	}

	get runningPhaseToolCallId(): string | undefined {
		return this._phase ? getFusionPhaseToolCallId(this._phase.fusionId, this._phase.phaseId) : undefined;
	}

	getPhaseModel(toolCallId: string): string | undefined {
		const toolCall = this._phaseTools.get(toolCallId);
		return toolCall ? readToolCallMeta(toolCall).fusionPhase?.model : undefined;
	}

	/** The workflow pattern the runtime resolved for a Fusion run in this turn. */
	getPattern(fusionId: string): FusionPhase['pattern'] | undefined {
		return this._patterns.get(fusionId);
	}

	reset(): void {
		this._milestones.clear();
		this._finishedFusions.clear();
		this._attemptId = this._fusionId = this._syntheticModel = undefined;
		this._phase = undefined;
		this._activity = undefined;
		this._inFlight = false;
		this._interrupted = false;
		this._inlinePasses = false;
		this._phaseTools.clear();
		this._patterns.clear();
	}

	/** Reports the running phase again as new, for a turn that takes over its in-flight workflow. */
	resumeRunningPhase(): ICopilotFusionProgressUpdate | undefined {
		const toolCall = this._phase && this._phaseTools.get(getFusionPhaseToolCallId(this._phase.fusionId, this._phase.phaseId));
		if (!this._phase || !toolCall) {
			return undefined;
		}
		return { activity: this._activity, phase: { toolCall, isNew: true, presentation: this._getPresentation(this._phase.phaseKind) } };
	}

	interrupt(timestamp?: string): ICopilotFusionProgressUpdate | undefined {
		if (!this._inFlight) {
			return undefined;
		}
		this._inFlight = false;
		this._interrupted = true;
		const phase = this._phase ? this._updatePhase(this._phase, 'cancelled', timestamp) : undefined;
		this._activity = undefined;
		this._phase = undefined;
		if (this._fusionId) {
			this._finishedFusions.add(this._fusionId);
		}
		return {
			activity: undefined,
			phase,
			part: phase ? phase.outcome : milestone(localize('copilot.fusion.interrupted', "Copilot Fusion workflow interrupted"), 'cancelled', this._syntheticModel),
		};
	}

	accept(event: CopilotFusionEvent): ICopilotFusionProgressUpdate | undefined {
		if (event.agentId || this._interrupted) {
			return undefined;
		}
		const data = event.data;
		if (hasKey(data, { fusionId: true }) && typeof data.fusionId === 'string' && this._finishedFusions.has(data.fusionId)) {
			return undefined;
		}
		let part: SystemNotificationResponsePart | undefined;
		let phase: ICopilotFusionProgressUpdate['phase'];
		switch (event.type) {
			case 'session.fusion_route_started':
				this._inFlight = true;
				this._attemptId = event.data.attemptId;
				this._syntheticModel = event.data.syntheticModel ?? this._syntheticModel;
				this._fusionId = undefined;
				this._phase = undefined;
				this._inlinePasses = this._inlinePassesRequested;
				this._activity = localize('copilot.fusion.routing', "Choosing a Copilot Fusion workflow...");
				break;
			case 'session.fusion_resolved': {
				const d = event.data;
				if (!this._record(`route:${d.fusionId}`)) {
					return undefined;
				}
				this._inFlight = true;
				this._fusionId = d.fusionId;
				this._syntheticModel = d.syntheticModel;
				this._patterns.set(d.fusionId, d.pattern);
				this._inlinePasses = this._inlinePassesRequested;
				// The runtime's workflow hint (e.g. "Using Single: ...") is not shown; the milestone only names the HydraFusion model.
				part = milestone(localize('copilot.fusion.selected', "Selected {0} workflow", patternLabel(d.pattern)), 'selected', d.syntheticModel);
				const streamsAsOrdinaryTurn = d.pattern === 'single' && Array.isArray(d.phasePlan) && d.phasePlan.length === 0;
				this._activity = streamsAsOrdinaryTurn ? undefined : localize('copilot.fusion.preparing', "Preparing the {0} workflow...", patternLabel(d.pattern));
				break;
			}
			case 'assistant.fusion_phase_started': {
				const d = event.data;
				if (this._phase?.phaseId === d.phaseId && this._phase.fusionId === d.fusionId && this._phase.model === d.model) {
					return undefined;
				}
				if (this._phaseTools.size === 0 && !this._inFlight) {
					// A run observed from its first pass, such as one whose routing an earlier turn saw.
					this._inlinePasses = this._inlinePassesRequested;
				}
				this._inFlight = true;
				this._fusionId = d.fusionId;
				this._patterns.set(d.fusionId, d.pattern);
				this._phase = d;
				this._activity = localize('copilot.fusion.phaseRunning', "{0} running", phaseLabel(d.phaseKind, d.pattern, this._inlinePasses));
				phase = this._updatePhase(d, 'running', event.timestamp, undefined, undefined, { scope: d.conversationScope });
				break;
			}
			case 'assistant.fusion_phase_activity': {
				const d = event.data;
				if (d.fusionId !== this._fusionId || d.phaseId !== this._phase?.phaseId) {
					return undefined;
				}
				const activity = d.activity === 'tool_started'
					? localize('copilot.fusion.toolRunning', "{0}: running a tool", phaseLabel(d.phaseKind, d.pattern, this._inlinePasses))
					: localize('copilot.fusion.phaseRunning', "{0} running", phaseLabel(d.phaseKind, d.pattern, this._inlinePasses));
				if (activity !== this._activity) {
					this._activity = activity;
					phase = this._updatePhase(this._phase, 'running', event.timestamp);
				}
				break;
			}
			case 'assistant.fusion_phase_completed': {
				const d = event.data;
				if (!this._record(`phase:${d.fusionId}:${d.phaseId}`)) {
					return undefined;
				}
				this._inFlight = true;
				this._fusionId = d.fusionId;
				phase = this._updatePhase(d, d.status, event.timestamp, d.durationMs, d.verdict, { scope: d.conversationScope, nanoAiu: d.usage?.totalNanoAiu, content: d.content });
				part = phase.outcome;
				this._phase = undefined;
				this._activity = d.status === 'succeeded' ? localize('copilot.fusion.continuing', "Continuing the Copilot Fusion workflow...") : undefined;
				break;
			}
			case 'assistant.fusion_phase_failed': {
				const d = event.data;
				if (!this._record(`phase:${d.fusionId}:${d.phaseId}`)) {
					return undefined;
				}
				this._inFlight = true;
				this._fusionId = d.fusionId;
				phase = this._updatePhase(d, d.status, event.timestamp, d.durationMs, undefined, { scope: d.conversationScope, nanoAiu: d.usage?.totalNanoAiu, failureReason: d.reason });
				part = phase.outcome;
				this._phase = undefined;
				this._activity = d.degradedToPhaseId ? localize('copilot.fusion.fallback', "Continuing with a fallback phase...") : undefined;
				break;
			}
			case 'session.fusion_route_failed':
				if ((this._attemptId !== undefined && this._attemptId !== event.data.attemptId) || !this._record(`routeFailed:${event.data.attemptId}`)) {
					return undefined;
				}
				this._inFlight = true;
				part = milestone(localize('copilot.fusion.routeFailed', "Copilot Fusion routing failed; continuing with {0}", event.data.fallbackModel), 'degraded', event.data.syntheticModel, undefined, event.data.fallbackModel);
				this._activity = undefined;
				break;
			case 'session.fusion_completed': {
				const d = event.data;
				this._finishedFusions.add(d.fusionId);
				this._inFlight = false;
				// The phase pills already show a clean run; only a fallback or an abnormal ending needs a row.
				const degraded = d.outcome === 'degraded' || (d.degradedReason !== null && d.degradedReason !== undefined);
				if (degraded) {
					part = milestone(localize('copilot.fusion.completedDegraded', "Copilot Fusion workflow completed with a fallback"), 'degraded', d.syntheticModel);
				} else if (d.outcome !== 'completed') {
					part = milestone(localize('copilot.fusion.ended', "Copilot Fusion workflow ended: {0}", d.outcome), 'degraded', d.syntheticModel);
				}
				this._phase = undefined;
				this._activity = undefined;
				break;
			}
		}
		return { part, phase, activity: this._activity };
	}

	private _updatePhase(data: Pick<FusionPhase, 'fusionId' | 'phaseId' | 'phaseKind' | 'model'>, status: IFusionPhaseMeta['status'], timestamp: string | undefined, duration?: number, verdict?: string | null, pass?: { readonly scope?: string; readonly nanoAiu?: number; readonly content?: string; readonly failureReason?: string }): NonNullable<ICopilotFusionProgressUpdate['phase']> {
		const toolCallId = getFusionPhaseToolCallId(data.fusionId, data.phaseId);
		const previous = this._phaseTools.get(toolCallId);
		const previousPhase = previous && readToolCallMeta(previous).fusionPhase;
		const parsedTime = timestamp ? Date.parse(timestamp) : Date.now();
		const startedAt = previousPhase?.startedAt ?? (Number.isFinite(parsedTime) ? parsedTime - (duration ?? 0) : Date.now());
		if (status === 'cancelled' && duration === undefined && previousPhase?.status === 'running') {
			const interruptedAt = Number.isFinite(parsedTime) ? parsedTime : Date.now();
			duration = Math.max(0, interruptedAt - startedAt);
		}
		const presentation = this._getPresentation(data.phaseKind);
		const passMeta: Partial<IFusionPhaseMeta> = {};
		if (presentation === 'pass') {
			const scope = pass?.scope ?? previousPhase?.scope;
			const review = scope === 'review' && pass?.content !== undefined ? readFusionReviewVerdict(pass.content, verdict) : undefined;
			const reviewOutput = scope === 'review' && pass?.content !== undefined ? formatFusionPassReviewOutput(pass.content, review?.verdict) : undefined;
			const savedOutput = this._savedOutput && scope !== 'review' && pass?.content?.trim() ? pass.content : undefined;
			const output = reviewOutput ?? savedOutput;
			Object.assign(passMeta, {
				presentation: 'pass',
				phaseKind: data.phaseKind,
				pattern: this._patterns.get(data.fusionId) ?? previousPhase?.pattern,
				...(scope === 'root' || scope === 'review' ? { scope } : {}),
				...(review?.verdict ? { verdict: review.verdict } : !review && (verdict === 'accept' || verdict === 'reject') ? { verdict: verdict === 'accept' ? 'approved' : 'changesRequested' } : {}),
				...(review?.score !== undefined ? { score: review.score } : {}),
				...(pass?.failureReason ? { failureReason: formatFusionPassFailureReason(pass.failureReason) } : {}),
				...(typeof pass?.nanoAiu === 'number' && Number.isFinite(pass.nanoAiu) && pass.nanoAiu >= 0 ? { nanoAiu: pass.nanoAiu } : {}),
				...(output ? { output, ...(output === savedOutput ? { outputSaved: true } : {}) } : {}),
			} satisfies Partial<IFusionPhaseMeta>);
		}
		const phase: IFusionPhaseMeta = { fusionId: data.fusionId, phaseId: data.phaseId, model: data.model, status, startedAt, duration, ...passMeta };
		const label = phaseLabel(data.phaseKind, this._patterns.get(data.fusionId), presentation === 'pass');
		const base = {
			toolCallId,
			toolName: 'hydrafusion_phase',
			displayName: label,
			invocationMessage: label,
			confirmed: ToolCallConfirmationReason.NotNeeded,
			_meta: toToolCallMeta({ toolKind: 'fusionPhase', subagentDescription: label, fusionPhase: phase, progressMessage: status === 'running' ? this._activity : undefined }),
		};
		let toolCall: ToolCallRunningState | ToolCallCompletedState;
		let outcome: SystemNotificationResponsePart | undefined;
		if (status === 'running') {
			toolCall = { ...base, status: ToolCallStatus.Running };
		} else if (presentation === 'pass') {
			// The row says the outcome; its content is the pass's own output, for a review its verdict.
			const summary = status === 'succeeded'
				? localize('copilot.fusion.passCompleted', "{0} completed", label)
				: status === 'cancelled'
					? localize('copilot.fusion.passStopped', "{0} stopped", label)
					: passMeta.failureReason
						? localize('copilot.fusion.passFailedReason', "{0} failed: {1}", label, passMeta.failureReason)
						: localize('copilot.fusion.passFailed', "{0} failed", label);
			toolCall = {
				...base, status: ToolCallStatus.Completed, success: status === 'succeeded', pastTenseMessage: summary,
				content: [{ type: ToolResultContentType.Text, text: passMeta.output ?? new MarkdownString().appendText(summary).value }],
			};
		} else {
			const summary = status === 'succeeded'
				? localize('copilot.fusion.phaseCompleted', "{0} completed", label)
				: status === 'cancelled'
					? localize('copilot.fusion.phaseCancelled', "{0} cancelled", label)
					: localize('copilot.fusion.phaseFailed', "{0} failed", label);
			const durationText = duration !== undefined ? localize('copilot.fusion.duration', "Duration: {0}", getDurationString(duration)) : undefined;
			const details = new MarkdownString().appendText(summary);
			if (durationText) {
				details.appendMarkdown('\n\n').appendText(durationText);
			}
			if (verdict === 'accept') {
				details.appendMarkdown('\n\n').appendText(localize('copilot.fusion.accepted', "Review accepted the result."));
			} else if (verdict === 'reject') {
				details.appendMarkdown('\n\n').appendText(localize('copilot.fusion.rejected', "Review requested changes."));
			}
			toolCall = {
				...base, status: ToolCallStatus.Completed, success: status === 'succeeded', pastTenseMessage: summary,
				content: [{ type: ToolResultContentType.Text, text: details.value }],
			};
			if (presentation === 'inline' && status !== 'succeeded') {
				outcome = milestone(summary, status, this._syntheticModel, durationText);
			}
		}
		this._phaseTools.set(toolCallId, toolCall);
		return { toolCall, isNew: previous === undefined, presentation, outcome };
	}

	private _record(key: string): boolean {
		if (this._milestones.has(key)) {
			return false;
		}
		this._milestones.add(key);
		return true;
	}
}
