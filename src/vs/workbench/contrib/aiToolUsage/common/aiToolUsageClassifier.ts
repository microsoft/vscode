/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatEntitlement } from '../../../services/chat/common/chatEntitlementService.js';
import { AiTool, AiToolConfidence, AiToolSignal, AiToolWorkflow, allAiTools, CopilotPlan, IAiToolAssessment, IAiToolSignalScore, IAiToolUsageObservations, IAiToolUsageProfile } from './aiToolUsage.js';

interface ISignalWeight {
	/** Points for the first occurrence. */
	readonly base: number;
	/** Points for every further occurrence. */
	readonly perExtra: number;
	readonly max: number;
}

/**
 * How much each signal says about a tool. Direct evidence of running the tool
 * (launching VS Code from it, running its CLI, its sessions) outweighs traces
 * that teammates or other tools can leave (branches, config files).
 */
const signalWeights: { readonly [S in AiToolSignal]: ISignalWeight } = {
	[AiToolSignal.LaunchEnvironment]: { base: 40, perExtra: 0, max: 40 },
	[AiToolSignal.Terminal]: { base: 30, perExtra: 5, max: 45 },
	[AiToolSignal.ExternalSessions]: { base: 30, perExtra: 3, max: 45 },
	[AiToolSignal.ExternalChanges]: { base: 25, perExtra: 5, max: 40 },
	[AiToolSignal.CommitAttribution]: { base: 25, perExtra: 5, max: 40 },
	[AiToolSignal.VSCodeSessions]: { base: 15, perExtra: 2, max: 25 },
	[AiToolSignal.Worktree]: { base: 20, perExtra: 0, max: 20 },
	[AiToolSignal.Branch]: { base: 20, perExtra: 0, max: 20 },
	[AiToolSignal.PersonalConfig]: { base: 20, perExtra: 0, max: 20 },
	[AiToolSignal.Extension]: { base: 15, perExtra: 0, max: 15 },
	[AiToolSignal.ProjectConfig]: { base: 5, perExtra: 0, max: 5 },
};

/** A tool counts as used from this score on. */
export const AI_TOOL_DETECTION_THRESHOLD = 20;

/** Below this many retained characters, the authorship split is not meaningful. */
const MIN_AUTHORED_CHARACTERS = 500;

/** Without enough edits, this many external change bursts still show that code is written elsewhere. */
const MIN_EXTERNAL_CHANGE_BURSTS = 3;

const HOUR = 60 * 60 * 1000;

function getConfidence(score: number): AiToolConfidence {
	if (score >= 60) {
		return AiToolConfidence.High;
	}
	if (score >= 35) {
		return AiToolConfidence.Medium;
	}
	if (score >= AI_TOOL_DETECTION_THRESHOLD) {
		return AiToolConfidence.Low;
	}
	return AiToolConfidence.None;
}

function assessTool(tool: AiTool, observations: IAiToolUsageObservations): IAiToolAssessment | undefined {
	const evidence = observations.evidence[tool];
	if (!evidence) {
		return undefined;
	}
	const signals: IAiToolSignalScore[] = [];
	for (const [signal, strength] of Object.entries(evidence) as [AiToolSignal, number][]) {
		const weight = signalWeights[signal];
		if (!weight || !(strength >= 1)) {
			continue;
		}
		signals.push({ signal, strength, points: Math.min(weight.max, weight.base + weight.perExtra * (strength - 1)) });
	}
	if (signals.length === 0) {
		return undefined;
	}
	signals.sort((a, b) => b.points - a.points || b.strength - a.strength);
	const score = Math.min(100, signals.reduce((sum, s) => sum + s.points, 0));
	return { tool, score, confidence: getConfidence(score), signals };
}

function getWorkflow(observations: IAiToolUsageObservations): { workflow: AiToolWorkflow; externalSharePercent: number | undefined; inEditorAiSharePercent: number | undefined } {
	const { user, ai, external } = observations.authoredCharacters;
	const total = user + ai + external;
	if (total < MIN_AUTHORED_CHARACTERS) {
		const workflow = observations.externalChangeBursts >= MIN_EXTERNAL_CHANGE_BURSTS ? AiToolWorkflow.ExternalAgent : AiToolWorkflow.Unknown;
		return { workflow, externalSharePercent: undefined, inEditorAiSharePercent: undefined };
	}
	const externalShare = external / total;
	const aiShare = ai / total;
	let workflow: AiToolWorkflow;
	if (externalShare >= 0.5) {
		workflow = AiToolWorkflow.ExternalAgent;
	} else if (aiShare >= 0.5) {
		workflow = AiToolWorkflow.InEditorAi;
	} else if (user / total >= 0.6) {
		workflow = AiToolWorkflow.Manual;
	} else {
		workflow = AiToolWorkflow.Mixed;
	}
	return { workflow, externalSharePercent: Math.round(externalShare * 100), inEditorAiSharePercent: Math.round(aiShare * 100) };
}

/**
 * Scores every tool from the period's evidence and decides which one the user mainly works with.
 */
export function classifyAiToolUsage(observations: IAiToolUsageObservations, copilotPlan: CopilotPlan): IAiToolUsageProfile {
	const tools: IAiToolAssessment[] = [];
	for (const tool of allAiTools) {
		const assessment = assessTool(tool, observations);
		if (assessment) {
			tools.push(assessment);
		}
	}
	// Stable sort: ties keep the order of `allAiTools`.
	tools.sort((a, b) => b.score - a.score);
	const primary = tools[0] && tools[0].score >= AI_TOOL_DETECTION_THRESHOLD ? tools[0] : undefined;
	return {
		computedAt: observations.end,
		periodHours: Math.max(0, Math.round((observations.end - observations.start) / HOUR)),
		primaryTool: primary?.tool,
		confidence: primary?.confidence ?? AiToolConfidence.None,
		tools,
		sessions: observations.sessions,
		...getWorkflow(observations),
		externalChangeBursts: observations.externalChangeBursts,
		diffViews: observations.diffViews,
		copilotPlan,
	};
}

export function toCopilotPlan(entitlement: ChatEntitlement): CopilotPlan {
	switch (entitlement) {
		case ChatEntitlement.Unknown: return 'signedOut';
		case ChatEntitlement.Unresolved: return 'unresolved';
		case ChatEntitlement.Available: return 'notSignedUp';
		case ChatEntitlement.Unavailable: return 'unavailable';
		case ChatEntitlement.Free: return 'free';
		case ChatEntitlement.EDU: return 'edu';
		case ChatEntitlement.Pro: return 'pro';
		case ChatEntitlement.ProPlus: return 'proPlus';
		case ChatEntitlement.Max: return 'max';
		case ChatEntitlement.Business: return 'business';
		case ChatEntitlement.Enterprise: return 'enterprise';
	}
}

export function isCopilotPlanPaidByOrganization(plan: CopilotPlan): boolean {
	return plan === 'business' || plan === 'enterprise';
}

// #region Telemetry

/** Bumped whenever weights, thresholds or fields change meaning. */
export const AI_TOOL_USAGE_SCHEMA_VERSION = 1;

/** Keeps reported counts small and bounded. */
const MAX_REPORTED_COUNT = 999;

function cap(value: number): number {
	return Math.max(0, Math.min(MAX_REPORTED_COUNT, Math.round(value)));
}

export type AiToolUsageTelemetryEvent = {
	schemaVersion: number;
	periodHours: number;
	primaryTool: string;
	confidence: string;
	detectedTools: string;
	workflow: string;
	externalSharePercent: number;
	inEditorAiSharePercent: number;
	externalChangeBursts: number;
	diffViews: number;
	copilotPlan: string;
	copilotPaidByOrganization: boolean;

	claudeCodeScore: number;
	claudeCodeSignals: string;
	codexScore: number;
	codexSignals: string;
	copilotScore: number;
	copilotSignals: string;
	geminiScore: number;
	geminiSignals: string;
	cursorScore: number;
	cursorSignals: string;
	aiderScore: number;
	aiderSignals: string;

	claudeCodeSessionsCreated7d: number;
	claudeCodeSessionsActive1d: number;
	claudeCodeSessionsActive7d: number;
	claudeCodeExternalSessions7d: number;
	codexSessionsCreated7d: number;
	codexSessionsActive1d: number;
	codexSessionsActive7d: number;
	codexExternalSessions7d: number;
	copilotSessionsCreated7d: number;
	copilotSessionsActive1d: number;
	copilotSessionsActive7d: number;
	copilotExternalSessions7d: number;
};

type ToolScoreClassification = { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Evidence score (0-100) that the user works with this AI coding tool.' };
type ToolSignalsClassification = { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Comma-separated signal identifiers with their capped strength, strongest first, for example "terminal=3,commitAttribution=2". Identifiers come from a fixed list.' };
type SessionsCreatedClassification = { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of this tool\'s agent sessions known to the local agent host that were created in the last 7 days.' };
type SessionsActive1dClassification = { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of this tool\'s agent sessions known to the local agent host with activity in the last day.' };
type SessionsActive7dClassification = { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of this tool\'s agent sessions known to the local agent host with activity in the last 7 days.' };
type ExternalSessionsClassification = { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of this tool\'s agent sessions with activity in the last 7 days that were started outside VS Code and not continued in VS Code.' };

export type AiToolUsageTelemetryClassification = {
	owner: 'benibenj';
	comment: 'Daily summary of which AI coding tools the user works with, inferred from signals on this machine, and which signals led to that. Sent at most once a day. Contains only fixed identifiers and counts: no paths, names, branch names, commit text or environment values.';

	schemaVersion: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Version of the scoring and field definitions.' };
	periodHours: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Hours covered by this report, since the previous report or since observation started.' };
	primaryTool: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The AI coding tool with the most evidence (claudeCode, codex, copilot, gemini, cursor, aider), or none.' };
	confidence: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Confidence in the primary tool: none, low, medium or high.' };
	detectedTools: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Comma-separated tools that reached the detection threshold, highest score first.' };
	workflow: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where code comes from: externalAgent (written outside VS Code, reviewed in it), inEditorAi, manual, mixed or unknown.' };
	externalSharePercent: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Percentage of retained edited characters that changed outside VS Code, or -1 without enough edits.' };
	inEditorAiSharePercent: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Percentage of retained edited characters that AI wrote inside VS Code, or -1 without enough edits.' };
	externalChangeBursts: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of bursts of tracked workspace files changing outside VS Code, excluding branch switches and VS Code chat requests.' };
	diffViews: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Number of diff or multi-file diff editors the user opened.' };
	copilotPlan: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The GitHub Copilot plan of the signed-in user, or their sign-in state.' };
	copilotPaidByOrganization: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the Copilot plan is a Business or Enterprise plan.' };

	claudeCodeScore: ToolScoreClassification;
	claudeCodeSignals: ToolSignalsClassification;
	codexScore: ToolScoreClassification;
	codexSignals: ToolSignalsClassification;
	copilotScore: ToolScoreClassification;
	copilotSignals: ToolSignalsClassification;
	geminiScore: ToolScoreClassification;
	geminiSignals: ToolSignalsClassification;
	cursorScore: ToolScoreClassification;
	cursorSignals: ToolSignalsClassification;
	aiderScore: ToolScoreClassification;
	aiderSignals: ToolSignalsClassification;

	claudeCodeSessionsCreated7d: SessionsCreatedClassification;
	claudeCodeSessionsActive1d: SessionsActive1dClassification;
	claudeCodeSessionsActive7d: SessionsActive7dClassification;
	claudeCodeExternalSessions7d: ExternalSessionsClassification;
	codexSessionsCreated7d: SessionsCreatedClassification;
	codexSessionsActive1d: SessionsActive1dClassification;
	codexSessionsActive7d: SessionsActive7dClassification;
	codexExternalSessions7d: ExternalSessionsClassification;
	copilotSessionsCreated7d: SessionsCreatedClassification;
	copilotSessionsActive1d: SessionsActive1dClassification;
	copilotSessionsActive7d: SessionsActive7dClassification;
	copilotExternalSessions7d: ExternalSessionsClassification;
};

export function toAiToolUsageTelemetryEvent(profile: IAiToolUsageProfile): AiToolUsageTelemetryEvent {
	const tool = (t: AiTool) => {
		const assessment = profile.tools.find(a => a.tool === t);
		return {
			score: assessment?.score ?? 0,
			signals: assessment?.signals.map(s => `${s.signal}=${cap(s.strength)}`).join(',') ?? '',
		};
	};
	const sessions = (t: AiTool) => {
		const activity = profile.sessions[t];
		return {
			created7d: cap(activity?.created7d ?? 0),
			active1d: cap(activity?.active1d ?? 0),
			active7d: cap(activity?.active7d ?? 0),
			external7d: cap(activity?.external7d ?? 0),
		};
	};
	const claudeCode = tool(AiTool.ClaudeCode), codex = tool(AiTool.Codex), copilot = tool(AiTool.Copilot), gemini = tool(AiTool.Gemini), cursor = tool(AiTool.Cursor), aider = tool(AiTool.Aider);
	const claudeCodeSessions = sessions(AiTool.ClaudeCode), codexSessions = sessions(AiTool.Codex), copilotSessions = sessions(AiTool.Copilot);
	return {
		schemaVersion: AI_TOOL_USAGE_SCHEMA_VERSION,
		periodHours: profile.periodHours,
		primaryTool: profile.primaryTool ?? 'none',
		confidence: profile.confidence,
		detectedTools: profile.tools.filter(a => a.score >= AI_TOOL_DETECTION_THRESHOLD).map(a => a.tool).join(','),
		workflow: profile.workflow,
		externalSharePercent: profile.externalSharePercent ?? -1,
		inEditorAiSharePercent: profile.inEditorAiSharePercent ?? -1,
		externalChangeBursts: cap(profile.externalChangeBursts),
		diffViews: cap(profile.diffViews),
		copilotPlan: profile.copilotPlan,
		copilotPaidByOrganization: isCopilotPlanPaidByOrganization(profile.copilotPlan),

		claudeCodeScore: claudeCode.score,
		claudeCodeSignals: claudeCode.signals,
		codexScore: codex.score,
		codexSignals: codex.signals,
		copilotScore: copilot.score,
		copilotSignals: copilot.signals,
		geminiScore: gemini.score,
		geminiSignals: gemini.signals,
		cursorScore: cursor.score,
		cursorSignals: cursor.signals,
		aiderScore: aider.score,
		aiderSignals: aider.signals,

		claudeCodeSessionsCreated7d: claudeCodeSessions.created7d,
		claudeCodeSessionsActive1d: claudeCodeSessions.active1d,
		claudeCodeSessionsActive7d: claudeCodeSessions.active7d,
		claudeCodeExternalSessions7d: claudeCodeSessions.external7d,
		codexSessionsCreated7d: codexSessions.created7d,
		codexSessionsActive1d: codexSessions.active1d,
		codexSessionsActive7d: codexSessions.active7d,
		codexExternalSessions7d: codexSessions.external7d,
		copilotSessionsCreated7d: copilotSessions.created7d,
		copilotSessionsActive1d: copilotSessions.active1d,
		copilotSessionsActive7d: copilotSessions.active7d,
		copilotExternalSessions7d: copilotSessions.external7d,
	};
}

// #endregion
