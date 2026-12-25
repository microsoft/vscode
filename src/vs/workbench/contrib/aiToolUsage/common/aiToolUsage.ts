/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../base/common/observable.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

/**
 * AI coding tools that can be recognized from local signals.
 */
export const enum AiTool {
	ClaudeCode = 'claudeCode',
	Codex = 'codex',
	/** GitHub Copilot's agents: Copilot CLI, the Copilot cloud agent and Copilot agent sessions in VS Code. */
	Copilot = 'copilot',
	Gemini = 'gemini',
	Cursor = 'cursor',
	Aider = 'aider',
}

export const allAiTools: readonly AiTool[] = [AiTool.ClaudeCode, AiTool.Codex, AiTool.Copilot, AiTool.Gemini, AiTool.Cursor, AiTool.Aider];

/**
 * Kinds of local evidence that a tool is used. Only these identifiers and their
 * strengths are reported; the evidence itself never leaves the machine.
 */
export const enum AiToolSignal {
	/** This window was opened from a process the tool spawned (it carries the tool's environment marker). */
	LaunchEnvironment = 'launchEnvironment',
	/** The tool's CLI ran in an integrated terminal. Strength: number of runs. */
	Terminal = 'terminal',
	/** Sessions started outside VS Code (the tool's own CLI or app) and not continued in VS Code, active in the last 7 days. Strength: number of sessions. */
	ExternalSessions = 'externalSessions',
	/** Sessions created or continued in VS Code with the tool's agent harness, active in the last 7 days. Strength: number of sessions. */
	VSCodeSessions = 'vscodeSessions',
	/** Workspace files changed outside VS Code while the tool's CLI ran in an integrated terminal. Strength: number of change bursts. */
	ExternalChanges = 'externalChanges',
	/** The user's own commits from the last 7 days carry the tool's attribution. Strength: number of commits. */
	CommitAttribution = 'commitAttribution',
	/** The checked out branch follows the tool's branch naming. */
	Branch = 'branch',
	/** The repository is opened from the tool's worktree folder. */
	Worktree = 'worktree',
	/** Personal tool configuration that is meant to stay out of version control. */
	PersonalConfig = 'personalConfig',
	/** Team tool configuration that is usually committed. Weak on its own: teammates may have added it. */
	ProjectConfig = 'projectConfig',
	/** The tool's VS Code extension is installed and enabled. */
	Extension = 'extension',
}

/**
 * Whether a signal counts occurrences over time (summed across windows and
 * sessions) rather than describing a state (where the strongest observation wins).
 */
export function isAccumulatedAiToolSignal(signal: AiToolSignal): boolean {
	return signal === AiToolSignal.Terminal || signal === AiToolSignal.ExternalChanges;
}

export interface IAiToolEvidence {
	readonly tool: AiTool;
	readonly signal: AiToolSignal;
	/** Signal-specific strength, for example the number of attributed commits. At least 1. */
	readonly strength: number;
}

export type AiToolEvidenceTable = { readonly [T in AiTool]?: { readonly [S in AiToolSignal]?: number } };

/**
 * Activity of one tool's agent sessions as known to the local agent host.
 */
export interface IAiToolSessionActivity {
	/** Sessions created in the last 7 days. */
	readonly created7d: number;
	/** Sessions with activity in the last day. */
	readonly active1d: number;
	/** Sessions with activity in the last 7 days. */
	readonly active7d: number;
	/** Sessions with activity in the last 7 days that were started outside VS Code and not continued in VS Code. */
	readonly external7d: number;
}

export type AiToolSessionTable = { readonly [T in AiTool]?: IAiToolSessionActivity };

/**
 * Retained characters by who wrote them, as measured by edit telemetry.
 */
export interface IAuthoredCharacters {
	/** Characters the user typed or pasted in VS Code. */
	readonly user: number;
	/** Characters AI wrote inside VS Code: completions, next edit suggestions, chat and agents. */
	readonly ai: number;
	/** Characters that arrived from disk because something outside VS Code changed the file. */
	readonly external: number;
}

/**
 * Everything observed on this machine during one reporting period.
 */
export interface IAiToolUsageObservations {
	readonly start: number;
	readonly end: number;
	readonly evidence: AiToolEvidenceTable;
	readonly sessions: AiToolSessionTable;
	readonly authoredCharacters: IAuthoredCharacters;
	/** Bursts of workspace file changes made outside VS Code, regardless of the tool. */
	readonly externalChangeBursts: number;
	/** Diff and multi-file diff editors the user opened. */
	readonly diffViews: number;
}

export const enum AiToolConfidence {
	None = 'none',
	Low = 'low',
	Medium = 'medium',
	High = 'high',
}

/**
 * Where the user's code comes from.
 */
export const enum AiToolWorkflow {
	/** Not enough edits observed. */
	Unknown = 'unknown',
	/** Code is mostly written outside VS Code (for example by an agent CLI) and reviewed in VS Code. */
	ExternalAgent = 'externalAgent',
	/** Code is mostly written by AI inside VS Code. */
	InEditorAi = 'inEditorAi',
	/** Code is mostly typed by the user. */
	Manual = 'manual',
	Mixed = 'mixed',
}

/**
 * The user's GitHub Copilot plan. `business` and `enterprise` are paid by an organization.
 */
export type CopilotPlan = 'signedOut' | 'unresolved' | 'notSignedUp' | 'unavailable' | 'free' | 'pro' | 'proPlus' | 'max' | 'edu' | 'business' | 'enterprise';

export interface IAiToolSignalScore {
	readonly signal: AiToolSignal;
	readonly strength: number;
	/** Points this signal added to the tool's score. */
	readonly points: number;
}

export interface IAiToolAssessment {
	readonly tool: AiTool;
	/** 0 to 100. */
	readonly score: number;
	readonly confidence: AiToolConfidence;
	/** Signals that contributed, strongest first. */
	readonly signals: readonly IAiToolSignalScore[];
}

export interface IAiToolUsageProfile {
	readonly computedAt: number;
	readonly periodHours: number;
	/** The tool with the most evidence, or `undefined` when no tool reached the detection threshold. */
	readonly primaryTool: AiTool | undefined;
	readonly confidence: AiToolConfidence;
	/** Every tool with evidence, highest score first. */
	readonly tools: readonly IAiToolAssessment[];
	readonly sessions: AiToolSessionTable;
	readonly workflow: AiToolWorkflow;
	/** Share of retained characters that came from outside VS Code, or `undefined` without enough edits. */
	readonly externalSharePercent: number | undefined;
	/** Share of retained characters that AI wrote inside VS Code, or `undefined` without enough edits. */
	readonly inEditorAiSharePercent: number | undefined;
	readonly externalChangeBursts: number;
	readonly diffViews: number;
	readonly copilotPlan: CopilotPlan;
}

/**
 * A source of point-in-time evidence, for example workspace files or the
 * environment that launched the window. Collected when a window starts and
 * whenever a profile is computed; the strongest observation in a period wins.
 */
export interface IAiToolSnapshotCollector {
	collect(options: IAiToolSnapshotOptions, token: CancellationToken): Promise<IAiToolSnapshot>;
}

export interface IAiToolSnapshotOptions {
	/** When usage telemetry was last turned on. Lookbacks, such as recent commits and sessions, start no earlier. */
	readonly since: number | undefined;
}

export interface IAiToolSnapshot {
	readonly evidence: readonly IAiToolEvidence[];
	readonly sessions?: AiToolSessionTable;
}

export const IAiToolUsageService = createDecorator<IAiToolUsageService>('aiToolUsageService');

/**
 * Infers which AI coding tools the user works with, from signals that stay on
 * this machine, and reports a privacy-safe summary at most once a day.
 */
export interface IAiToolUsageService {
	readonly _serviceBrand: undefined;

	/** The most recently computed profile, restored from storage on startup. */
	readonly profile: IObservable<IAiToolUsageProfile | undefined>;

	/** Computes a fresh profile from the current period without sending telemetry. */
	computeProfile(token: CancellationToken): Promise<IAiToolUsageProfile>;

	/** Adds a source of point-in-time evidence, for example a platform-specific one. */
	registerSnapshotCollector(collector: IAiToolSnapshotCollector): IDisposable;
}
