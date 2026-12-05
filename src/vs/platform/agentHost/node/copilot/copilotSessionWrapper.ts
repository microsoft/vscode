/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotSession, ElicitationCompletedData, NamedProviderConfig, ProviderModelConfig, CreateSessionOptions, SessionEvent, SessionEventPayload, SessionEventType, UserInputCompletedData } from '@microsoft/copilot-sdk';
import { NextActionPredictionChangedEventType, nextActionPredictionChangedData, type NextActionPredictionChangedData, type NextActionPredictionOptions } from './copilotNextActionPredictionContract.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ILogService } from '../../../log/common/log.js';
import type { AgentTurnProviderSessionState } from '../../common/agent.js';
import { copilotFusionEventTypes, isProvisionalFusionConversationEvent, type CopilotFusionEvent } from './copilotFusionProgress.js';

export type CopilotModelCallFinishedOutcome = 'success' | 'error' | 'cancelled' | 'rejected';

/** Streamed model output of a provisional (not yet committed) Fusion phase. */
export type CopilotProvisionalFusionStreamEvent = SessionEventPayload<'assistant.message_delta'> | SessionEventPayload<'assistant.reasoning_delta'>;

/** Conversation events emitted by a provisional (not yet committed) Fusion phase. */
export type CopilotProvisionalFusionEvent = SessionEventPayload<'tool.execution_start'> | SessionEventPayload<'tool.execution_complete'> | SessionEventPayload<'assistant.message'> | CopilotProvisionalFusionStreamEvent;

const mcpServerToolsLoadedEventType = 'session.mcp_server_tools_loaded' as SessionEventType;

/**
 * `session.mcp_server_tools_loaded` marks the current connection's tools loaded, also reflected by
 * inventory `live.toolsLoaded`. It can precede `connected` when tools come from a cached snapshot.
 */
export interface ICopilotMcpServerToolsLoadedEvent {
	readonly id: string;
	readonly data: {
		readonly serverName: string;
		readonly toolCount: number;
	};
}

export interface ICopilotModelCallFinishedEvent {
	readonly id: string;
	readonly agentId?: string;
	readonly data: {
		readonly turnId: string;
		readonly interactionId?: string;
		readonly dispatchDurationMs: number;
		readonly outcome: CopilotModelCallFinishedOutcome;
		readonly containsBuiltInFileEditRequest?: boolean;
		readonly editClassifierVersion: number;
	};
}

/** BYOK provider connections and models registered on an SDK session. */
export interface ICopilotByokSessionConfig {
	providers?: NamedProviderConfig[];
	models?: ProviderModelConfig[];
}

/**
 * Thin wrapper around {@link CopilotSession} that exposes each SDK event as a
 * proper VS Code `Event<T>`. All subscriptions and the underlying SDK session
 * are cleaned up on dispose.
 */
export class CopilotSessionWrapper extends Disposable {

	private readonly _onEvent = this._register(new Emitter<SessionEvent>());
	readonly onEvent = this._onEvent.event;
	private readonly _handledEventTypes = new Set<SessionEventType>();
	private readonly _onUnhandledEvent = this._register(new Emitter<SessionEvent>());
	readonly onUnhandledEvent = this._onUnhandledEvent.event;
	private readonly _onModelCallFinished = this._register(new Emitter<ICopilotModelCallFinishedEvent>());
	readonly onModelCallFinished = this._onModelCallFinished.event;
	private readonly _onProvisionalFusionEvent = this._register(new Emitter<CopilotProvisionalFusionEvent>());
	/**
	 * Conversation from provisional Fusion phases. These never reach the typed
	 * events because the phase output is not yet part of the parent transcript;
	 * the session decides what to show live and what waits for the commit.
	 */
	readonly onProvisionalFusionEvent = this._onProvisionalFusionEvent.event;
	private readonly _shutdown = new DeferredPromise<void>();
	private _disconnectPromise: Promise<void> | undefined;
	private _disconnectRpcState: 'notStarted' | 'pending' | 'completed' | 'failed' = 'notStarted';
	private readonly _instanceId = generateUuid();
	private readonly _lifetime = new StopWatch();
	private _beforeDisconnect: (() => Promise<void>) | undefined;
	/** What the launch's `options.update` asked of Next Action Prediction; undefined when the runtime didn't take it. */
	launchNextActionPrediction: NextActionPredictionOptions | undefined;

	constructor(
		readonly session: CopilotSession,
		readonly canvasRuntimeEnabled: boolean,
		/** BYOK providers and models the SDK session was launched with. */
		readonly launchByokConfig: ICopilotByokSessionConfig,
		readonly launchImageGenerationEnabled: boolean,
		readonly launchImageGenerationWatermark: boolean,
		/** The trust the SDK session was created with for its working directory; `undefined` for a resume or no grant. */
		readonly launchWorkingDirectoryTrust: NonNullable<CreateSessionOptions['filesystem']>['trustWorkingDirectory'],
		/** Whether the SDK session was launched with the hooks of custom agents, which requires every session folder to be trusted. */
		readonly launchCustomAgentHooksEnabled: boolean,
		/** Whether VS Code's `chat.useHooks` setting allowed hooks when the SDK session was launched. */
		readonly launchHooksEnabled: boolean,
		/** Whether the SDK session was created with session telemetry, which carries its restricted telemetry. */
		readonly launchSessionTelemetryEnabled: boolean,
		readonly launchMcpSkillsEnabled: boolean,
		/** Whether the SDK session was launched with Copilot Connectors, which the runtime decides when a session opens. */
		readonly launchConnectorsEnabled: boolean,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._logService.info(this._lifecycleLogMessage('attached'));
		const unsubscribeAll = session.on(event => {
			this._onEvent.fire(event);
			if (isProvisionalFusionConversationEvent(event)) {
				// A phase's message start and whole reasoning add nothing to its deltas and complete message.
				switch (event.type) {
					case 'tool.execution_start':
					case 'tool.execution_complete':
					case 'assistant.message':
					case 'assistant.message_delta':
					case 'assistant.reasoning_delta':
						this._onProvisionalFusionEvent.fire(event);
				}
				return;
			}
			if (event.type === 'session.shutdown') {
				void this._shutdown.complete();
				this._logService.info(this._lifecycleLogMessage(`shutdown received (${event.data.shutdownType})`));
			}
			const modelCallFinished = parseModelCallFinishedEvent(event);
			if (modelCallFinished) {
				this._onModelCallFinished.fire(modelCallFinished);
			} else if (!this._handledEventTypes.has(event.type)) {
				this._onUnhandledEvent.fire(event);
			}
		});
		this._register(toDisposable(unsubscribeAll));
		this._register(toDisposable(() => {
			void this.disconnect().catch(() => { /* best-effort */ });
		}));
	}

	get sessionId(): string { return this.session.sessionId; }
	get lifecycleState(): AgentTurnProviderSessionState {
		return this._shutdown.isSettled
			? 'shutdown'
			: this._disconnectRpcState === 'completed'
				? 'disconnected'
				: this._disconnectPromise
					? 'disconnecting'
					: 'active';
	}

	/** Sets bounded, best-effort cleanup to run once before disconnecting the SDK session. */
	setBeforeDisconnect(beforeDisconnect: () => Promise<void>): void {
		this._beforeDisconnect = beforeDisconnect;
	}

	/** Runs pre-disconnect cleanup, then waits for the disconnect response or SDK shutdown. */
	disconnect(): Promise<void> {
		if (this._shutdown.isSettled) {
			this._logService.info(this._lifecycleLogMessage('disconnect skipped after shutdown'));
			return this._shutdown.p;
		}
		if (!this._disconnectPromise) {
			const disconnectPromise = this._disconnect()
				.catch(error => {
					this._disconnectRpcState = 'failed';
					this._logService.warn(this._lifecycleLogMessage('disconnect RPC failed'), error);
					if (!this._shutdown.isSettled) {
						if (this._disconnectPromise === disconnectPromise) {
							this._disconnectPromise = undefined;
						}
						throw error;
					}
				});
			this._disconnectPromise = disconnectPromise;
		}
		const result = Promise.race([this._disconnectPromise, this._shutdown.p]);
		// Observe settlement without delaying the promise returned to the caller.
		void result.then(
			() => this._logService.info(this._lifecycleLogMessage('disconnect wait completed')),
			() => this._logService.info(this._lifecycleLogMessage('disconnect wait failed')),
		);
		return result;
	}

	private _lifecycleLogMessage(event: string): string {
		return `[Copilot:${this.sessionId}] SDK session ${event}: instanceId=${this._instanceId}, disconnectRpc=${this._disconnectRpcState}, shutdownReceived=${this._shutdown.isSettled}, disposed=${this._store.isDisposed}, lifetimeMs=${Math.round(this._lifetime.elapsed())}`;
	}

	private async _disconnect(): Promise<void> {
		const beforeDisconnect = this._beforeDisconnect;
		this._beforeDisconnect = undefined;
		if (beforeDisconnect) {
			await beforeDisconnect();
		}
		if (!this._shutdown.isSettled) {
			this._disconnectRpcState = 'pending';
			this._logService.info(this._lifecycleLogMessage('disconnect RPC started'));
			await this.session.disconnect();
			this._disconnectRpcState = 'completed';
			this._logService.info(this._lifecycleLogMessage('disconnect RPC completed'));
		}
	}

	private _onMessageDelta: Event<SessionEventPayload<'assistant.message_delta'>> | undefined;
	get onMessageDelta(): Event<SessionEventPayload<'assistant.message_delta'>> {
		return this._onMessageDelta ??= this._sdkEvent('assistant.message_delta');
	}

	private _onFusionEvent: Event<CopilotFusionEvent> | undefined;
	get onFusionEvent(): Event<CopilotFusionEvent> {
		return this._onFusionEvent ??= Event.any(...copilotFusionEventTypes.map(type => this._sdkEvent(type)));
	}

	private _onMessage: Event<SessionEventPayload<'assistant.message'>> | undefined;
	get onMessage(): Event<SessionEventPayload<'assistant.message'>> {
		return this._onMessage ??= this._sdkEvent('assistant.message');
	}

	private _onToolCallDelta: Event<SessionEventPayload<'assistant.tool_call_delta'>> | undefined;
	get onToolCallDelta(): Event<SessionEventPayload<'assistant.tool_call_delta'>> {
		return this._onToolCallDelta ??= this._sdkEvent('assistant.tool_call_delta');
	}

	private _onToolStart: Event<SessionEventPayload<'tool.execution_start'>> | undefined;
	get onToolStart(): Event<SessionEventPayload<'tool.execution_start'>> {
		return this._onToolStart ??= this._sdkEvent('tool.execution_start');
	}

	private _onToolComplete: Event<SessionEventPayload<'tool.execution_complete'>> | undefined;
	get onToolComplete(): Event<SessionEventPayload<'tool.execution_complete'>> {
		return this._onToolComplete ??= this._sdkEvent('tool.execution_complete');
	}

	private _onPermissionRequested: Event<SessionEventPayload<'permission.requested'>> | undefined;
	get onPermissionRequested(): Event<SessionEventPayload<'permission.requested'>> {
		return this._onPermissionRequested ??= this._sdkEvent('permission.requested');
	}

	private _onPermissionCompleted: Event<SessionEventPayload<'permission.completed'>> | undefined;
	get onPermissionCompleted(): Event<SessionEventPayload<'permission.completed'>> {
		return this._onPermissionCompleted ??= this._sdkEvent('permission.completed');
	}

	private _onSamplingRequested: Event<SessionEventPayload<'sampling.requested'>> | undefined;
	get onSamplingRequested(): Event<SessionEventPayload<'sampling.requested'>> {
		return this._onSamplingRequested ??= this._sdkEvent('sampling.requested');
	}

	private _onSamplingCompleted: Event<SessionEventPayload<'sampling.completed'>> | undefined;
	get onSamplingCompleted(): Event<SessionEventPayload<'sampling.completed'>> {
		return this._onSamplingCompleted ??= this._sdkEvent('sampling.completed');
	}

	private _onIdle: Event<SessionEventPayload<'session.idle'>> | undefined;
	get onIdle(): Event<SessionEventPayload<'session.idle'>> {
		return this._onIdle ??= this._sdkEvent('session.idle');
	}

	private _onSessionStart: Event<SessionEventPayload<'session.start'>> | undefined;
	get onSessionStart(): Event<SessionEventPayload<'session.start'>> {
		return this._onSessionStart ??= this._sdkEvent('session.start');
	}

	private _onSessionResume: Event<SessionEventPayload<'session.resume'>> | undefined;
	get onSessionResume(): Event<SessionEventPayload<'session.resume'>> {
		return this._onSessionResume ??= this._sdkEvent('session.resume');
	}

	private _onSessionError: Event<SessionEventPayload<'session.error'>> | undefined;
	get onSessionError(): Event<SessionEventPayload<'session.error'>> {
		return this._onSessionError ??= this._sdkEvent('session.error');
	}

	private _onSessionInfo: Event<SessionEventPayload<'session.info'>> | undefined;
	get onSessionInfo(): Event<SessionEventPayload<'session.info'>> {
		return this._onSessionInfo ??= this._sdkEvent('session.info');
	}

	private _onIndexedSearch: Event<SessionEventPayload<'session.indexed_search'>> | undefined;
	get onIndexedSearch(): Event<SessionEventPayload<'session.indexed_search'>> {
		return this._onIndexedSearch ??= this._sdkEvent('session.indexed_search');
	}

	private _onSessionWarning: Event<SessionEventPayload<'session.warning'>> | undefined;
	get onSessionWarning(): Event<SessionEventPayload<'session.warning'>> {
		return this._onSessionWarning ??= this._sdkEvent('session.warning');
	}

	private _onSessionModelChange: Event<SessionEventPayload<'session.model_change'>> | undefined;
	get onSessionModelChange(): Event<SessionEventPayload<'session.model_change'>> {
		return this._onSessionModelChange ??= this._sdkEvent('session.model_change');
	}

	private _onSessionModelDeselected: Event<SessionEventPayload<'session.model_deselected'>> | undefined;
	get onSessionModelDeselected(): Event<SessionEventPayload<'session.model_deselected'>> {
		return this._onSessionModelDeselected ??= this._sdkEvent('session.model_deselected');
	}

	private _onAutoModeResolved: Event<SessionEventPayload<'session.auto_mode_resolved'>> | undefined;
	get onAutoModeResolved(): Event<SessionEventPayload<'session.auto_mode_resolved'>> {
		return this._onAutoModeResolved ??= this._sdkEvent('session.auto_mode_resolved');
	}

	private _onManagedSettingsResolved: Event<SessionEventPayload<'session.managed_settings_resolved'>> | undefined;
	get onManagedSettingsResolved(): Event<SessionEventPayload<'session.managed_settings_resolved'>> {
		return this._onManagedSettingsResolved ??= this._sdkEvent('session.managed_settings_resolved');
	}

	private _onManagedSettingsEnforced: Event<SessionEventPayload<'session.managed_settings_enforced'>> | undefined;
	get onManagedSettingsEnforced(): Event<SessionEventPayload<'session.managed_settings_enforced'>> {
		return this._onManagedSettingsEnforced ??= this._sdkEvent('session.managed_settings_enforced');
	}

	private _onSessionHandoff: Event<SessionEventPayload<'session.handoff'>> | undefined;
	get onSessionHandoff(): Event<SessionEventPayload<'session.handoff'>> {
		return this._onSessionHandoff ??= this._sdkEvent('session.handoff');
	}

	private _onSessionTruncation: Event<SessionEventPayload<'session.truncation'>> | undefined;
	get onSessionTruncation(): Event<SessionEventPayload<'session.truncation'>> {
		return this._onSessionTruncation ??= this._sdkEvent('session.truncation');
	}

	private _onSessionSnapshotRewind: Event<SessionEventPayload<'session.snapshot_rewind'>> | undefined;
	get onSessionSnapshotRewind(): Event<SessionEventPayload<'session.snapshot_rewind'>> {
		return this._onSessionSnapshotRewind ??= this._sdkEvent('session.snapshot_rewind');
	}

	private _onSessionShutdown: Event<SessionEventPayload<'session.shutdown'>> | undefined;
	get onSessionShutdown(): Event<SessionEventPayload<'session.shutdown'>> {
		return this._onSessionShutdown ??= this._sdkEvent('session.shutdown');
	}

	private _onSessionUsageInfo: Event<SessionEventPayload<'session.usage_info'>> | undefined;
	get onSessionUsageInfo(): Event<SessionEventPayload<'session.usage_info'>> {
		return this._onSessionUsageInfo ??= this._sdkEvent('session.usage_info');
	}

	private _onSessionCompactionStart: Event<SessionEventPayload<'session.compaction_start'>> | undefined;
	get onSessionCompactionStart(): Event<SessionEventPayload<'session.compaction_start'>> {
		return this._onSessionCompactionStart ??= this._sdkEvent('session.compaction_start');
	}

	private _onSessionCompactionComplete: Event<SessionEventPayload<'session.compaction_complete'>> | undefined;
	get onSessionCompactionComplete(): Event<SessionEventPayload<'session.compaction_complete'>> {
		return this._onSessionCompactionComplete ??= this._sdkEvent('session.compaction_complete');
	}

	private _onUserMessage: Event<SessionEventPayload<'user.message'>> | undefined;
	get onUserMessage(): Event<SessionEventPayload<'user.message'>> {
		return this._onUserMessage ??= this._sdkEvent('user.message');
	}

	private _onPendingMessagesModified: Event<SessionEventPayload<'pending_messages.modified'>> | undefined;
	get onPendingMessagesModified(): Event<SessionEventPayload<'pending_messages.modified'>> {
		return this._onPendingMessagesModified ??= this._sdkEvent('pending_messages.modified');
	}

	private _onTurnStart: Event<SessionEventPayload<'assistant.turn_start'>> | undefined;
	get onTurnStart(): Event<SessionEventPayload<'assistant.turn_start'>> {
		return this._onTurnStart ??= this._sdkEvent('assistant.turn_start');
	}

	private _onIntent: Event<SessionEventPayload<'assistant.intent'>> | undefined;
	get onIntent(): Event<SessionEventPayload<'assistant.intent'>> {
		return this._onIntent ??= this._sdkEvent('assistant.intent');
	}

	private _onReasoning: Event<SessionEventPayload<'assistant.reasoning'>> | undefined;
	get onReasoning(): Event<SessionEventPayload<'assistant.reasoning'>> {
		return this._onReasoning ??= this._sdkEvent('assistant.reasoning');
	}

	private _onReasoningDelta: Event<SessionEventPayload<'assistant.reasoning_delta'>> | undefined;
	get onReasoningDelta(): Event<SessionEventPayload<'assistant.reasoning_delta'>> {
		return this._onReasoningDelta ??= this._sdkEvent('assistant.reasoning_delta');
	}

	private _onTurnEnd: Event<SessionEventPayload<'assistant.turn_end'>> | undefined;
	get onTurnEnd(): Event<SessionEventPayload<'assistant.turn_end'>> {
		return this._onTurnEnd ??= this._sdkEvent('assistant.turn_end');
	}

	private _onTaskComplete: Event<SessionEventPayload<'session.task_complete'>> | undefined;
	get onTaskComplete(): Event<SessionEventPayload<'session.task_complete'>> {
		return this._onTaskComplete ??= this._sdkEvent('session.task_complete');
	}

	private _onUsage: Event<SessionEventPayload<'assistant.usage'>> | undefined;
	get onUsage(): Event<SessionEventPayload<'assistant.usage'>> {
		return this._onUsage ??= this._sdkEvent('assistant.usage');
	}

	private _onModelCallFailure: Event<SessionEventPayload<'model.call_failure'>> | undefined;
	get onModelCallFailure(): Event<SessionEventPayload<'model.call_failure'>> {
		return this._onModelCallFailure ??= this._sdkEvent('model.call_failure');
	}

	private _onAbort: Event<SessionEventPayload<'abort'>> | undefined;
	get onAbort(): Event<SessionEventPayload<'abort'>> {
		return this._onAbort ??= this._sdkEvent('abort');
	}

	private _onToolUserRequested: Event<SessionEventPayload<'tool.user_requested'>> | undefined;
	get onToolUserRequested(): Event<SessionEventPayload<'tool.user_requested'>> {
		return this._onToolUserRequested ??= this._sdkEvent('tool.user_requested');
	}

	private _onToolShellOutput: Event<SessionEventPayload<'tool.shell_output'>> | undefined;
	get onToolShellOutput(): Event<SessionEventPayload<'tool.shell_output'>> {
		return this._onToolShellOutput ??= this._sdkEvent('tool.shell_output');
	}

	private _onToolProgress: Event<SessionEventPayload<'tool.execution_progress'>> | undefined;
	get onToolProgress(): Event<SessionEventPayload<'tool.execution_progress'>> {
		return this._onToolProgress ??= this._sdkEvent('tool.execution_progress');
	}

	private _onSkillInvoked: Event<SessionEventPayload<'skill.invoked'>> | undefined;
	get onSkillInvoked(): Event<SessionEventPayload<'skill.invoked'>> {
		return this._onSkillInvoked ??= this._sdkEvent('skill.invoked');
	}

	private _onSubagentStarted: Event<SessionEventPayload<'subagent.started'>> | undefined;
	get onSubagentStarted(): Event<SessionEventPayload<'subagent.started'>> {
		return this._onSubagentStarted ??= this._sdkEvent('subagent.started');
	}

	private _onSubagentConfigured: Event<SessionEventPayload<'subagent.configured'>> | undefined;
	get onSubagentConfigured(): Event<SessionEventPayload<'subagent.configured'>> {
		return this._onSubagentConfigured ??= this._sdkEvent('subagent.configured');
	}

	private _onSubagentCompleted: Event<SessionEventPayload<'subagent.completed'>> | undefined;
	get onSubagentCompleted(): Event<SessionEventPayload<'subagent.completed'>> {
		return this._onSubagentCompleted ??= this._sdkEvent('subagent.completed');
	}

	private _onSubagentFailed: Event<SessionEventPayload<'subagent.failed'>> | undefined;
	get onSubagentFailed(): Event<SessionEventPayload<'subagent.failed'>> {
		return this._onSubagentFailed ??= this._sdkEvent('subagent.failed');
	}

	private _onSubagentSelected: Event<SessionEventPayload<'subagent.selected'>> | undefined;
	get onSubagentSelected(): Event<SessionEventPayload<'subagent.selected'>> {
		return this._onSubagentSelected ??= this._sdkEvent('subagent.selected');
	}

	private _onHookStart: Event<SessionEventPayload<'hook.start'>> | undefined;
	get onHookStart(): Event<SessionEventPayload<'hook.start'>> {
		return this._onHookStart ??= this._sdkEvent('hook.start');
	}

	private _onHookEnd: Event<SessionEventPayload<'hook.end'>> | undefined;
	get onHookEnd(): Event<SessionEventPayload<'hook.end'>> {
		return this._onHookEnd ??= this._sdkEvent('hook.end');
	}

	private _onSystemMessage: Event<SessionEventPayload<'system.message'>> | undefined;
	get onSystemMessage(): Event<SessionEventPayload<'system.message'>> {
		return this._onSystemMessage ??= this._sdkEvent('system.message');
	}

	private _onSystemNotification: Event<SessionEventPayload<'system.notification'>> | undefined;
	get onSystemNotification(): Event<SessionEventPayload<'system.notification'>> {
		return this._onSystemNotification ??= this._sdkEvent('system.notification');
	}

	private _onSessionModeChanged: Event<SessionEventPayload<'session.mode_changed'>> | undefined;
	get onSessionModeChanged(): Event<SessionEventPayload<'session.mode_changed'>> {
		return this._onSessionModeChanged ??= this._sdkEvent('session.mode_changed');
	}

	private _onSkillsLoaded: Event<SessionEventPayload<'session.skills_loaded'>> | undefined;
	get onSkillsLoaded(): Event<SessionEventPayload<'session.skills_loaded'>> {
		return this._onSkillsLoaded ??= this._sdkEvent('session.skills_loaded');
	}

	private _onMcpServersLoaded: Event<SessionEventPayload<'session.mcp_servers_loaded'>> | undefined;
	get onMcpServersLoaded(): Event<SessionEventPayload<'session.mcp_servers_loaded'>> {
		return this._onMcpServersLoaded ??= this._sdkEvent('session.mcp_servers_loaded');
	}

	private _onCustomAgentsUpdated: Event<SessionEventPayload<'session.custom_agents_updated'>> | undefined;
	get onCustomAgentsUpdated(): Event<SessionEventPayload<'session.custom_agents_updated'>> {
		return this._onCustomAgentsUpdated ??= this._sdkEvent('session.custom_agents_updated');
	}

	private _onMcpServerStatusChanged: Event<SessionEventPayload<'session.mcp_server_status_changed'>> | undefined;
	get onMcpServerStatusChanged(): Event<SessionEventPayload<'session.mcp_server_status_changed'>> {
		return this._onMcpServerStatusChanged ??= this._sdkEvent('session.mcp_server_status_changed');
	}

	private _onMcpServerToolsLoaded: Event<ICopilotMcpServerToolsLoadedEvent> | undefined;
	/** Fires once per connection when the server's tools become available. */
	get onMcpServerToolsLoaded(): Event<ICopilotMcpServerToolsLoadedEvent> {
		// Newer runtimes emit this before the bundled SDK types know about it.
		return this._onMcpServerToolsLoaded ??= this._sdkEvent(mcpServerToolsLoadedEventType) as unknown as Event<ICopilotMcpServerToolsLoadedEvent>;
	}

	private _onMcpOAuthCompleted: Event<SessionEventPayload<'mcp.oauth_completed'>> | undefined;
	get onMcpOAuthCompleted(): Event<SessionEventPayload<'mcp.oauth_completed'>> {
		return this._onMcpOAuthCompleted ??= this._sdkEvent('mcp.oauth_completed');
	}

	private _onToolsUpdated: Event<SessionEventPayload<'session.tools_updated'>> | undefined;
	get onToolsUpdated(): Event<SessionEventPayload<'session.tools_updated'>> {
		return this._onToolsUpdated ??= this._sdkEvent('session.tools_updated');
	}

	private _onBackgroundTasksChanged: Event<SessionEventPayload<'session.background_tasks_changed'>> | undefined;
	get onBackgroundTasksChanged(): Event<SessionEventPayload<'session.background_tasks_changed'>> {
		return this._onBackgroundTasksChanged ??= this._sdkEvent('session.background_tasks_changed');
	}

	private _onExtensionsLoaded: Event<SessionEventPayload<'session.extensions_loaded'>> | undefined;
	get onExtensionsLoaded(): Event<SessionEventPayload<'session.extensions_loaded'>> {
		return this._onExtensionsLoaded ??= this._sdkEvent('session.extensions_loaded');
	}

	private _onCanvasRegistryChanged: Event<SessionEventPayload<'session.canvas.registry_changed'>> | undefined;
	get onCanvasRegistryChanged(): Event<SessionEventPayload<'session.canvas.registry_changed'>> {
		return this._onCanvasRegistryChanged ??= this._sdkEvent('session.canvas.registry_changed');
	}

	private _onCanvasOpened: Event<SessionEventPayload<'session.canvas.opened'>> | undefined;
	get onCanvasOpened(): Event<SessionEventPayload<'session.canvas.opened'>> {
		return this._onCanvasOpened ??= this._sdkEvent('session.canvas.opened');
	}

	private _onCanvasRecorded: Event<SessionEventPayload<'session.canvas.recorded'>> | undefined;
	get onCanvasRecorded(): Event<SessionEventPayload<'session.canvas.recorded'>> {
		return this._onCanvasRecorded ??= this._sdkEvent('session.canvas.recorded');
	}

	private _onCanvasClosed: Event<SessionEventPayload<'session.canvas.closed'>> | undefined;
	get onCanvasClosed(): Event<SessionEventPayload<'session.canvas.closed'>> {
		return this._onCanvasClosed ??= this._sdkEvent('session.canvas.closed');
	}

	private _onCanvasUnavailable: Event<SessionEventPayload<'session.canvas.unavailable'>> | undefined;
	get onCanvasUnavailable(): Event<SessionEventPayload<'session.canvas.unavailable'>> {
		return this._onCanvasUnavailable ??= this._sdkEvent('session.canvas.unavailable');
	}

	private _onCommandsChanged: Event<SessionEventPayload<'commands.changed'>> | undefined;
	get onCommandsChanged(): Event<SessionEventPayload<'commands.changed'>> {
		return this._onCommandsChanged ??= this._sdkEvent('commands.changed');
	}

	private _onNextActionPredictionChanged: Event<NextActionPredictionChangedData> | undefined;
	/** The runtime's Next Action Prediction snapshots (ephemeral, never replayed). */
	get onNextActionPredictionChanged(): Event<NextActionPredictionChangedData> {
		// Published SDKs don't type the event (see copilotNextActionPredictionContract.ts); their sessions never fire it.
		return this._onNextActionPredictionChanged ??= Event.map(this._sdkEvent(NextActionPredictionChangedEventType as SessionEventType), e => nextActionPredictionChangedData(e)!);
	}

	private _onQuestionRequested: Event<{ readonly requestId: string; readonly toolCallId?: string }> | undefined;
	/** A question the runtime asked (`user_input.requested`, `elicitation.requested`), with the tool call it came from. */
	get onQuestionRequested(): Event<{ readonly requestId: string; readonly toolCallId?: string }> {
		return this._onQuestionRequested ??= Event.any<{ readonly requestId: string; readonly toolCallId?: string }>(
			Event.map(this._sdkEvent('user_input.requested'), e => e.data),
			Event.map(this._sdkEvent('elicitation.requested'), e => e.data),
		);
	}

	private _onUserInputCompleted: Event<UserInputCompletedData> | undefined;
	get onUserInputCompleted(): Event<UserInputCompletedData> {
		return this._onUserInputCompleted ??= Event.map(this._sdkEvent('user_input.completed'), e => e.data);
	}

	private _onElicitationCompleted: Event<ElicitationCompletedData> | undefined;
	get onElicitationCompleted(): Event<ElicitationCompletedData> {
		return this._onElicitationCompleted ??= Event.map(this._sdkEvent('elicitation.completed'), e => e.data);
	}

	private _sdkEvent<K extends SessionEventType>(eventType: K): Event<SessionEventPayload<K>> {
		const emitter = this._register(new Emitter<SessionEventPayload<K>>({
			onDidAddFirstListener: () => this._handledEventTypes.add(eventType),
			onDidRemoveLastListener: () => this._handledEventTypes.delete(eventType),
		}));
		const unsubscribe = this.session.on(eventType, (data: SessionEventPayload<K>) => {
			if (!isProvisionalFusionConversationEvent(data)) {
				emitter.fire(data);
			}
		});
		this._register(toDisposable(unsubscribe));
		return emitter.event;
	}
}

function parseModelCallFinishedEvent(event: unknown): ICopilotModelCallFinishedEvent | undefined {
	if (!isRecord(event) || event.type !== 'model.call_finished' || event.ephemeral !== true || typeof event.id !== 'string' || !isRecord(event.data)) {
		return undefined;
	}
	const data = event.data;
	if (
		typeof data.turnId !== 'string'
		|| (data.interactionId !== undefined && typeof data.interactionId !== 'string')
		|| typeof data.dispatchDurationMs !== 'number'
		|| !Number.isFinite(data.dispatchDurationMs)
		|| data.dispatchDurationMs < 0
		|| !isModelCallFinishedOutcome(data.outcome)
		|| typeof data.editClassifierVersion !== 'number'
		|| !Number.isInteger(data.editClassifierVersion)
		|| data.editClassifierVersion < 1
		|| (data.containsBuiltInFileEditRequest !== undefined && typeof data.containsBuiltInFileEditRequest !== 'boolean')
		|| (event.agentId !== undefined && typeof event.agentId !== 'string')
	) {
		return undefined;
	}
	return {
		id: event.id,
		agentId: event.agentId,
		data: {
			turnId: data.turnId,
			interactionId: data.interactionId,
			dispatchDurationMs: data.dispatchDurationMs,
			outcome: data.outcome,
			containsBuiltInFileEditRequest: data.containsBuiltInFileEditRequest,
			editClassifierVersion: data.editClassifierVersion,
		},
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function isModelCallFinishedOutcome(value: unknown): value is CopilotModelCallFinishedOutcome {
	return value === 'success' || value === 'error' || value === 'cancelled' || value === 'rejected';
}
