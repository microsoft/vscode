/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { vEnum } from '../../../base/common/validation.js';
import { TelemetryConfiguration, TelemetryLevel } from '../../telemetry/common/telemetry.js';
import type { AgentHostClientType } from './agentHostClientInfo.js';
import { withAgentHostClientAssignmentContext } from './meta/agentHostClientAssignmentContextMeta.js';
import type { AgentHostProviderMilestone, AgentHostProviderOperation, IAgentProviderOperationTiming } from './agentHostProviderTiming.js';

export const enum AgentHostLaunchKind {
	VSCodeMainProcess = 'vscode_main_process',
	VSCodeCLI = 'vscode_cli',
	Unknown = 'unknown',
}

export const AgentHostLaunchKindEnvVar = 'VSCODE_AGENT_HOST_LAUNCH_KIND';

export const enum AgentHostClientConnectionKind {
	Local = 'local',
	DirectWebSocket = 'direct_websocket',
	DevTunnel = 'dev_tunnel',
	DevContainer = 'dev_container',
	SSH = 'ssh',
	WSL = 'wsl',
	RemoteExtensionHost = 'remote_extension_host',
	WebPubSub = 'web_pub_sub',
	MissionControl = 'mission_control',
	Unknown = 'unknown',
}

export const agentHostClientConnectionKindValidator = vEnum(
	AgentHostClientConnectionKind.Local,
	AgentHostClientConnectionKind.DirectWebSocket,
	AgentHostClientConnectionKind.DevTunnel,
	AgentHostClientConnectionKind.DevContainer,
	AgentHostClientConnectionKind.SSH,
	AgentHostClientConnectionKind.WSL,
	AgentHostClientConnectionKind.RemoteExtensionHost,
	AgentHostClientConnectionKind.WebPubSub,
	AgentHostClientConnectionKind.MissionControl,
	AgentHostClientConnectionKind.Unknown,
);

export const enum AgentHostTransportKind {
	MessagePort = 'message_port',
	WebSocket = 'websocket',
	Unknown = 'unknown',
}

/**
 * The stage a turn reached before it failed. Declared here rather than beside the
 * telemetry reporter so `common` consumers (such as the chat contribution
 * admission hook) can name a failure stage without importing from `node`.
 */
export type AgentHostTurnFailureStage = 'validation' | 'workingDirectory' | 'modelSelection' | 'sendMessage' | 'provider';

/**
 * A bounded host-owned step that a turn passes through after it is admitted and
 * before it is dispatched to the provider. Each step is timed separately so the
 * host's share of time-to-first-progress can be attributed to a specific piece
 * of work rather than reported as one opaque number.
 *
 * This is deliberately finer-grained than {@link AgentHostTurnFailureStage} and
 * is not a substitute for it: the failure stage answers "where did the turn
 * break", these answer "where did the turn spend its time". Keep the two
 * vocabularies independent so neither can be changed for the other's benefit.
 */
export type AgentHostTurnSendStage =
	/** Resolving the session's working directory, including first-send worktree creation. */
	| 'workingDirectory'
	/** Applying the turn's model and agent selection on the provider. */
	| 'modelSelection'
	/** Resolving chat attachments referenced by the message. */
	| 'attachments'
	/** Running the outgoing-turn chat contributions. */
	| 'contributions'
	/**
	 * Waiting for the provider's turn preparation (`IAgentChats.prepareTurn`).
	 * Preparation is started earlier and runs alongside the stages above and
	 * the checkpoint capture, so this measures only the time it still costs
	 * the critical path — not the preparation's total cost.
	 */
	| 'providerPreparation'
	/**
	 * Waiting for the turn-start checkpoint. The capture is started earlier and
	 * runs alongside the stages above, so this measures only the time it still
	 * costs the critical path — not the capture's total cost.
	 */
	| 'checkpoint';

/**
 * A bounded provider-owned step between host dispatch (`timeToProviderDispatch`)
 * and the turn's first visible progress. Stages are sequential: marking one
 * closes the previous one, and the open stage closes at first progress, so
 * their durations partition the provider's share of time-to-first-progress.
 *
 * Providers mark only the stages they actually run; an absent stage did not
 * run, while an observed `0` ran within the clock's resolution.
 */
export type AgentHostProviderSendStage =
	/** Waiting behind earlier operations queued on the same chat. */
	| 'queue'
	/** Acquiring (and, when cold, starting) the provider's SDK client. */
	| 'client'
	/** Resolving customization, agent and MCP state for a session launch. */
	| 'snapshot'
	/** Building the provider session configuration. */
	| 'config'
	/** The provider SDK create/resume session call. */
	| 'create'
	/** Post-create session setup required before the session can be used. */
	| 'finalize'
	/** Registering and persisting a newly launched session. */
	| 'persist'
	/** Refreshing an existing live session whose configuration changed. */
	| 'refresh'
	/** Per-turn preparation after the session is ready and before the SDK send. */
	| 'turnPrepare'
	/** From the SDK send until the first visible progress, including runtime and model waiting. */
	| 'modelResponse';

/**
 * Receives provider stage transitions for one turn. Implementations must be
 * cheap and must never throw; providers call it on the hot send path.
 */
export interface IAgentProviderSendStageRecorder {
	mark(stage: AgentHostProviderSendStage): void;
	startOperation?(operation: AgentHostProviderOperation): IAgentProviderOperationTiming | undefined;
	markMilestone?(milestone: AgentHostProviderMilestone): void;
}

export interface IAgentHostClientTelemetryContext {
	readonly clientType: AgentHostClientType;
	readonly connectionKind: AgentHostClientConnectionKind;
	readonly transportKind: AgentHostTransportKind;
	readonly hostLaunchKind: AgentHostLaunchKind;
	readonly machineId?: string;
	readonly devDeviceId?: string;
	/** The client's experiment assignment context, which the events it initiates carry instead of the host's. */
	readonly assignmentContext?: string;
}

export interface IAgentHostSessionSubscribeTelemetryContext extends IAgentHostClientTelemetryContext {
	readonly clientId: string;
	readonly isReconnect: boolean;
}

/** Bounded account context at Codex turn admission, independent of the turn's model provider. */
export interface ICodexAccountTelemetryContext {
	readonly chatgptAccountState: 'signedIn' | 'signedOut' | 'unknown';
	readonly chatgptPlanTier?: 'free' | 'go' | 'plus' | 'pro' | 'business' | 'enterprise' | 'edu' | 'unknown';
	readonly chatgptWeeklyQuotaState: 'available' | 'unavailable' | 'missing' | 'nonWeekly' | 'stale' | 'expired' | 'invalid';
	readonly chatgptWeeklyUsedPercentBucket?: number;
	readonly chatgptFiveHourQuotaState: 'available' | 'unavailable' | 'missing' | 'stale' | 'expired' | 'invalid';
	readonly chatgptFiveHourUsedPercentBucket?: number;
}

export type CodexModelProvider = 'openai' | 'copilot' | 'other' | 'unknown';

export interface IAgentTurnTelemetryCorrelation {
	readonly agentSessionId: string;
	readonly chatSessionId: string;
	readonly turnId: string;
}

/** Provider-owned, immutable context captured without I/O when a turn starts. */
export interface IAgentProviderTurnTelemetryContext {
	readonly codex?: ICodexAccountTelemetryContext;
	/**
	 * Whether this turn used a pre-warmed provider session instead of
	 * launching one. Captured as unknown at turn start and set by the provider
	 * through {@link IAgentChatContext.reportPrewarmedSession}; absent
	 * otherwise.
	 */
	readonly usedPrewarmedSession?: boolean;
	/**
	 * Why this turn's send discarded a pre-warmed provider session and
	 * launched one instead, reported through
	 * {@link IAgentChatContext.reportPrewarmedSession}; absent otherwise.
	 */
	readonly prewarmedSessionDiscardReason?: string;
	/**
	 * For a turn that used a pre-warmed session: how long after the turn
	 * started the session became ready (0 when it was ready before), which
	 * is time the send spent waiting for it.
	 */
	readonly prewarmReadyAfterTurnStartMs?: number;
	/**
	 * For a turn that used a pre-warmed session: how long the session had
	 * been ready before the turn started (0 when it became ready during the turn).
	 */
	readonly prewarmReadyBeforeTurnStartMs?: number;
	/** For a turn that used a pre-warmed session: the draft's warm launches, including the used one. */
	readonly prewarmLaunchCount?: number;
	/** For a turn that used a pre-warmed session: whether its background warm-up had finished. */
	readonly prewarmWarmUpComplete?: boolean;
	/**
	 * Why this turn's send materialized a deferred provider session without a
	 * pre-warmed one to claim or discard, reported through
	 * {@link IAgentChatContext.reportPrewarmSkipped}; absent otherwise.
	 */
	readonly prewarmSkipReason?: AgentHostPrewarmSkipReason;
}

/**
 * Why a draft had no pre-warmed provider session when its first send
 * materialized it:
 * - `notRequested`: the host never considered warming the draft;
 * - `awaitingModels`: the send arrived while the warm gate still waited for
 *   the provider to list a model, as while signed out without a BYOK model;
 * - `awaitingActiveClient`, `customizationsPending`: the send arrived while
 *   the warm gate still waited for the client's tools or the customization
 *   enablement, or enablement stayed pending (as for a worktree draft);
 * - `untrustedFolder`: one of the draft's folders is not trusted;
 * - `disabled`: the prewarm experiment setting is off;
 * - `warmFailed`: the warm launch failed;
 * - `expired`: the warm launch stayed unclaimed for its lifetime;
 * - `released`: the runtime that held the warm launch was torn down.
 */
export type AgentHostPrewarmSkipReason = 'notRequested' | 'awaitingModels' | 'awaitingActiveClient' | 'customizationsPending' | 'untrustedFolder' | 'disabled' | 'warmFailed' | 'expired' | 'released';

/**
 * Tool call `error.code` for a call naming a tool the session does not offer,
 * usually a name the model invented. Tool invocation telemetry reports such a
 * call apart from a tool that ran and failed.
 */
export const TOOL_NOT_FOUND_ERROR_CODE = 'toolNotFound';

export function createUnknownAgentHostClientTelemetryContext(clientType: AgentHostClientType): IAgentHostClientTelemetryContext {
	return {
		clientType,
		connectionKind: AgentHostClientConnectionKind.Unknown,
		transportKind: AgentHostTransportKind.Unknown,
		hostLaunchKind: AgentHostLaunchKind.Unknown,
	};
}

const CLIENT_CONNECTION_KIND_META_KEY = 'vscode.clientConnectionKind';
const CLIENT_TELEMETRY_LEVEL_META_KEY = 'vscode.telemetryLevel';
const CLIENT_MACHINE_ID_META_KEY = 'vscode.clientMachineId';
const CLIENT_DEV_DEVICE_ID_META_KEY = 'vscode.clientDevDeviceId';

export function toAgentHostClientMeta(connectionKind: AgentHostClientConnectionKind | undefined, telemetryLevel: TelemetryLevel, machineId: string | undefined, devDeviceId: string | undefined, assignmentContext?: string): Record<string, unknown> {
	const meta: Record<string, unknown> = {
		[CLIENT_TELEMETRY_LEVEL_META_KEY]: telemetryLevelToAgentHostValue(telemetryLevel),
	};
	if (connectionKind !== undefined && connectionKind !== AgentHostClientConnectionKind.Unknown) {
		meta[CLIENT_CONNECTION_KIND_META_KEY] = connectionKind;
	}
	if (machineId) {
		meta[CLIENT_MACHINE_ID_META_KEY] = machineId;
	}
	if (devDeviceId) {
		meta[CLIENT_DEV_DEVICE_ID_META_KEY] = devDeviceId;
	}
	return withAgentHostClientAssignmentContext(meta, assignmentContext);
}

export function readClientConnectionKind(meta: Record<string, unknown> | undefined): AgentHostClientConnectionKind {
	return agentHostClientConnectionKindValidator.validate(meta?.[CLIENT_CONNECTION_KIND_META_KEY]).content ?? AgentHostClientConnectionKind.Unknown;
}

export function readClientTelemetryLevel(meta: Record<string, unknown> | undefined): TelemetryLevel | undefined {
	const value = meta?.[CLIENT_TELEMETRY_LEVEL_META_KEY];
	switch (value) {
		case TelemetryConfiguration.OFF:
			return TelemetryLevel.NONE;
		case TelemetryConfiguration.CRASH:
			return TelemetryLevel.CRASH;
		case TelemetryConfiguration.ERROR:
			return TelemetryLevel.ERROR;
		case TelemetryConfiguration.ON:
			return TelemetryLevel.USAGE;
		default:
			return value === undefined ? undefined : TelemetryLevel.NONE;
	}
}

export function telemetryLevelToAgentHostValue(telemetryLevel: TelemetryLevel | undefined): TelemetryConfiguration {
	switch (telemetryLevel) {
		case TelemetryLevel.NONE:
			return TelemetryConfiguration.OFF;
		case TelemetryLevel.CRASH:
			return TelemetryConfiguration.CRASH;
		case TelemetryLevel.ERROR:
			return TelemetryConfiguration.ERROR;
		case TelemetryLevel.USAGE:
			return TelemetryConfiguration.ON;
		default:
			return TelemetryConfiguration.OFF;
	}
}

export function readClientMachineId(meta: Record<string, unknown> | undefined): string | undefined {
	return readClientTelemetryIdentity(meta, CLIENT_MACHINE_ID_META_KEY);
}

export function readClientDevDeviceId(meta: Record<string, unknown> | undefined): string | undefined {
	return readClientTelemetryIdentity(meta, CLIENT_DEV_DEVICE_ID_META_KEY);
}

function readClientTelemetryIdentity(meta: Record<string, unknown> | undefined, key: string): string | undefined {
	const value = meta?.[key];
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function readAgentHostLaunchKind(value: string | undefined): AgentHostLaunchKind {
	switch (value) {
		case AgentHostLaunchKind.VSCodeMainProcess:
		case AgentHostLaunchKind.VSCodeCLI:
			return value;
		default:
			return AgentHostLaunchKind.Unknown;
	}
}
