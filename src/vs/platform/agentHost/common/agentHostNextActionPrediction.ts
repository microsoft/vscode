/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vArray, vBoolean, vEnum, vNumber, vObj, vOptionalProp, vString, vUnknown, type ValidatorType } from '../../../base/common/validation.js';

// Next Action Prediction between VS Code's agent host and its workbench windows (VS Code's extension protocol). The
// runtime decides the suggestions; the host relays its snapshots with the runtime's request ids mapped to the host's
// AHP ids, and forwards what the windows report. Shapes follow the Copilot SDK's `NextActionSuggestion` and
// `session.nextActionPrediction.*` requests, which this module mirrors so the workbench needn't import the SDK.

const answerFieldValidator = vObj({
	field: vOptionalProp(vString()),
	selectedOptions: vOptionalProp(vArray(vString())),
	text: vOptionalProp(vString()),
});

const suggestionValidator = vObj({
	id: vString(),
	kind: vEnum('reply', 'steer'),
	text: vString(),
	forTurnId: vOptionalProp(vString()),
	answers: vOptionalProp(vObj({
		request: vEnum('user_input', 'elicitation', 'exit_plan_mode'),
		/** The host's AHP input request id. */
		requestId: vString(),
		fields: vArray(answerFieldValidator),
		/** The request's question ids, in the order its question carousel shows them, when the host knows them. */
		questionIds: vOptionalProp(vArray(vString())),
	})),
	continues: vOptionalProp(vObj({ inputId: vString(), version: vNumber(), text: vString() })),
	applied: vOptionalProp(vBoolean()),
	reason: vOptionalProp(vString()),
	externalInstruction: vOptionalProp(vBoolean()),
	/** For a steer on offer: the tooltip of the mark the runtime puts on the session while it waits. */
	mark: vOptionalProp(vString()),
	trigger: vString(),
	createdAt: vString(),
});

export type IAgentHostNextActionSuggestion = ValidatorType<typeof suggestionValidator>;
export type IAgentHostNextActionSuggestionAnswerField = ValidatorType<typeof answerFieldValidator>;

const stateValidator = vObj({
	/** The runtime serves Next Action Prediction for the chat, whether or not it is active. */
	owned: vBoolean(),
	active: vBoolean(),
	userFacing: vBoolean(),
	reason: vOptionalProp(vString()),
	harness: vObj({ answerQuestions: vBoolean(), applySteers: vBoolean() }),
});

export type IAgentHostNextActionPredictionState = ValidatorType<typeof stateValidator>;

/**
 * Whether a client sends its own data for a session: the user's unsent input, moves, the other sessions it lists and
 * their transcripts, edit decisions. It follows the runtime's effective state: whenever Next Action Prediction is
 * active for the session, as the runtime applies the user's settings to what it keeps (CLIENTS.md 3.10, 3.12).
 */
export function sendsNextActionPredictionClientData(state: Pick<IAgentHostNextActionPredictionState, 'owned' | 'active'> | undefined): boolean {
	return !!state?.owned && state.active;
}

export const agentHostNextActionPredictionSnapshotValidator = vObj({
	session: vString(),
	chat: vString(),
	epoch: vNumber(),
	revision: vNumber(),
	suggestions: vArray(suggestionValidator),
	state: vOptionalProp(stateValidator),
	/** On a pushed change: the suggestion it is about. A window notifies of a steer only when a change is about it. */
	suggestionId: vOptionalProp(vString()),
	/** The client that notifies of a new steer, where several show the chat: the one that last had focus with it. */
	notifier: vOptionalProp(vString()),
	/**
	 * On the change that offers a steer the runtime notifies of, only: the notification to raise, from the notifier's
	 * window. Never in a `get` or a list, so a window that reloads doesn't notify twice.
	 */
	notification: vOptionalProp(vObj({ suggestionId: vString(), body: vString(), title: vOptionalProp(vString()) })),
	/**
	 * Orders the host's publishes: a window takes a snapshot of the same `(epoch, revision)` with a higher `seq`, a
	 * republish with the host's request ids linked or a changed state.
	 */
	seq: vOptionalProp(vNumber()),
});

/** One chat's suggestions as the runtime last published them, with the host's ids. */
export type IAgentHostNextActionPredictionSnapshot = ValidatorType<typeof agentHostNextActionPredictionSnapshotValidator>;

export const agentHostNextActionPredictionReportValidator = vObj({
	suggestionId: vString(),
	action: vEnum('shown', 'hidden', 'accepted', 'partiallyAccepted', 'dismissed', 'editing', 'cleared', 'used', 'notification'),
	acceptedChars: vOptionalProp(vNumber()),
	selectedOptions: vOptionalProp(vNumber()),
	/** For `used`: the host's AHP input request id, which the host maps to the runtime's. */
	requestId: vOptionalProp(vString()),
	field: vOptionalProp(vString()),
	reason: vOptionalProp(vString()),
	hiddenReason: vOptionalProp(vString()),
	notification: vOptionalProp(vObj({
		state: vEnum('shown', 'skipped', 'clicked', 'dismissed'),
		reason: vOptionalProp(vEnum('sessionShown', 'windowFocused', 'off')),
		afterMs: vOptionalProp(vNumber()),
	})),
});

export type IAgentHostNextActionPredictionReport = ValidatorType<typeof agentHostNextActionPredictionReportValidator>;

export const agentHostNextActionPredictionPresenceValidator = vObj({
	chat: vString(),
	clientFocused: vBoolean(),
	sessionVisible: vBoolean(),
	inputFocused: vBoolean(),
	windowKind: vOptionalProp(vEnum('editor', 'agents')),
	/** Where the window shows the chat; the runtime words it for the prompt. */
	surface: vOptionalProp(vEnum('chatView', 'chatEditor', 'quickChat', 'terminal', 'conversation')),
	/** The window's unsent composer text, sent when it (re)connects: the host dropped its input when it disconnected. */
	draft: vOptionalProp(vString()),
});

/** Where one window shows a chat. */
export type IAgentHostNextActionPredictionPresence = ValidatorType<typeof agentHostNextActionPredictionPresenceValidator>;

const activityEventValidator = vObj({
	kind: vEnum('focus', 'click', 'select', 'type', 'copy', 'cut', 'paste', 'command', 'editor', 'session', 'browser', 'terminal', 'window', 'search', 'read'),
	at: vNumber(),
	area: vString(),
	view: vOptionalProp(vString()),
	label: vOptionalProp(vString()),
	role: vOptionalProp(vString()),
	uri: vOptionalProp(vString()),
	title: vOptionalProp(vString()),
	url: vOptionalProp(vString()),
	line: vOptionalProp(vNumber()),
	text: vOptionalProp(vString()),
	context: vOptionalProp(vString()),
	detail: vOptionalProp(vUnknown()),
	window: vOptionalProp(vString()),
	count: vOptionalProp(vNumber()),
});

/** One of the user's moves in a window, as the runtime's `reportActivity` takes it. */
export type IAgentHostNextActionActivityEvent = ValidatorType<typeof activityEventValidator>;

const transcriptValidator = vObj({
	resource: vString(),
	lastActivityAt: vNumber(),
	from: vNumber(),
	events: vArray(vUnknown()),
});

export type IAgentHostNextActionOutsideTranscript = ValidatorType<typeof transcriptValidator>;

export const agentHostNextActionPredictionChatParamsValidator = vObj({ chat: vString() });
export const agentHostNextActionPredictionSuggestParamsValidator = vObj({ chat: vString(), kind: vOptionalProp(vEnum('reply', 'steer')), timeoutMs: vOptionalProp(vNumber()) });
export const agentHostNextActionPredictionReportParamsValidator = vObj({ chat: vString(), report: agentHostNextActionPredictionReportValidator });
/** Every chat a window shows that the host serves, replacing what the window reported before. */
export const agentHostNextActionPredictionPresenceParamsValidator = vObj({ presence: vArray(agentHostNextActionPredictionPresenceValidator) });
export const agentHostNextActionPredictionActivityParamsValidator = vObj({ events: vArray(activityEventValidator) });
export const agentHostNextActionPredictionListParamsValidator = vObj({});
/** The user kept, undid or modified the agent's edits of `uris` in the chat (an `editDecision` fact, CLIENTS.md 3.12). */
export const agentHostNextActionPredictionEditDecisionParamsValidator = vObj({ chat: vString(), uris: vArray(vString()), decision: vEnum('kept', 'undone', 'modifiedByUser') });

export type AgentHostNextActionPredictionEditDecision = ValidatorType<typeof agentHostNextActionPredictionEditDecisionParamsValidator>['decision'];
export const agentHostNextActionPredictionSessionsParamsValidator = vObj({
	chat: vString(),
	/** N1's `ChatSessionInfo`s, as the runtime takes them. */
	sessions: vOptionalProp(vArray(vUnknown())),
	transcripts: vOptionalProp(vArray(transcriptValidator)),
});

export type IAgentHostNextActionPredictionSuggestRequest = Omit<ValidatorType<typeof agentHostNextActionPredictionSuggestParamsValidator>, 'chat'>;
export type IAgentHostNextActionPredictionSessionsRequest = Omit<ValidatorType<typeof agentHostNextActionPredictionSessionsParamsValidator>, 'chat'>;

export interface IAgentHostNextActionPredictionSuggestResult {
	readonly epoch: number;
	readonly revision: number;
	readonly suggestion?: IAgentHostNextActionSuggestion;
	readonly abstained?: boolean;
	readonly reason?: string;
}

export interface IAgentHostNextActionPredictionSessionsResult {
	readonly wanted: readonly { readonly resource: string; readonly from: number }[];
}

/** An input box's unsent text, as a window's AHP actions carry it to the host. */
export type AgentHostNextActionPredictionInput =
	| { readonly kind: 'composer'; readonly text: string }
	| { readonly kind: 'answer'; readonly requestId: string; readonly questionId: string; readonly text: string };

/** The parts of a Next Action Prediction export, as 0.6.7's Export Logs to Share offered them. */
export const agentHostNextActionPredictionExportParts = ['decisions', 'calls', 'transcripts', 'outcomes', 'samples', 'telemetry', 'activity', 'state', 'memory', 'logs', 'cliLogs'] as const;

export type AgentHostNextActionPredictionExportPart = typeof agentHostNextActionPredictionExportParts[number];

/**
 * One of 0.6.7's commands, which the runtime now runs for a session (`session.nextActionPrediction.*`): its log, an
 * export to share, the local telemetry report, and whether it can read GitHub.
 */
export const agentHostNextActionPredictionCommandParamsValidator = vObj({
	chat: vString(),
	command: vEnum('getLog', 'exportLogs', 'getTelemetryReport', 'connectGitHub'),
	/** For `exportLogs`: how many days back; 0 exports everything. */
	days: vOptionalProp(vNumber()),
	/** For `exportLogs`: what it holds. */
	parts: vOptionalProp(vArray(vEnum(...agentHostNextActionPredictionExportParts))),
});

export type AgentHostNextActionPredictionCommandRequest = Omit<ValidatorType<typeof agentHostNextActionPredictionCommandParamsValidator>, 'chat'>;

/** What each of the runtime's commands returns, as the SDK's `getLog`, `exportLogs`, `getTelemetryReport` and `connectGitHub` do. */
export interface IAgentHostNextActionPredictionCommandResults {
	readonly getLog: { readonly path?: string; readonly text: string };
	readonly exportLogs: { readonly path: string; readonly files: number; readonly bytes: number; readonly sessions: number; readonly decisions: number; readonly counts: Readonly<Record<string, number | undefined>> };
	readonly getTelemetryReport: { readonly reports: readonly unknown[] };
	readonly connectGitHub: { readonly connected: boolean; readonly account?: string };
}

export type AgentHostNextActionPredictionCommandResult<R extends AgentHostNextActionPredictionCommandRequest = AgentHostNextActionPredictionCommandRequest> = IAgentHostNextActionPredictionCommandResults[R['command']];
