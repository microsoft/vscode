/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { PermissionMode, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { Sequencer } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IReference } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { AgentSignal, type IAgentChatOwnerRef } from '../../common/agent.js';
import type { IAgentHostClientTelemetryContext } from '../../common/agentHostTelemetry.js';
import { ISessionDatabase } from '../../common/sessionDataService.js';
import { subagentChatUri } from '../../common/agentHostChatMinting.js';
import { ClaudeFileEditObserver } from './claudeFileEditObserver.js';
import { ClaudeMapperState, mapSDKMessageToAgentSignals } from './claudeMapSessionEvents.js';
import type { SubagentRegistry } from './claudeSubagentRegistry.js';
import { ClaudeTerminalOutputs } from './claudeTerminalOutput.js';
import type { SessionClientToolsModel } from './clientTools/claudeSessionClientToolsModel.js';

interface IClaudeSdkMessageContext {
	readonly turnDuration?: number;
	readonly mode?: PermissionMode;
	readonly clientContext?: IAgentHostClientTelemetryContext;
	/** The model that the SDK runs the main agent loop on, which the usage of a result is reported under. */
	readonly model?: string;
	/** Aborts when the turn is cancelled, before its results can be published. */
	readonly signal?: AbortSignal;
}

/**
 * Per-message router. Awaits file-edit observation and shell output
 * retention for `type: 'user'` messages so staged content lands before
 * {@link mapSDKMessageToAgentSignals} reads it via `state.takeFileEdit` and
 * `state.takeTerminalOutput`, then fires mapped signals on
 * {@link onDidProduceSignal}. Mapper failures are logged but never thrown.
 *
 * Owns the per-session {@link ClaudeFileEditObserver} (Phase 8) and
 * {@link ClaudeMapperState} (Phase 7) — both are private to the
 * message-handling pipeline and have no other consumers. Phase 12
 * subagent correlation state lives on {@link IClaudeSubagentResolver}
 * (host-singleton, keyed by parent session URI), which the router
 * forwards into every mapper invocation.
 */
export class ClaudeSdkMessageRouter extends Disposable {

	private readonly _onDidProduceSignal = this._register(new Emitter<AgentSignal>());
	readonly onDidProduceSignal: Event<AgentSignal> = this._onDidProduceSignal.event;

	private readonly _editObserver: ClaudeFileEditObserver;
	private readonly _terminalOutputs: ClaudeTerminalOutputs;
	private readonly _mapperState = new ClaudeMapperState();
	private readonly _editSequencer = new Sequencer();
	private _lastSdkTurnId: string | undefined;
	private _acceptFileEdits = true;

	constructor(
		private readonly _chatChannelUri: URI,
		/** The session that owns the chat, read at each use. */
		private readonly _owner: IAgentChatOwnerRef,
		private readonly _resource: URI,
		dbRef: IReference<ISessionDatabase>,
		private readonly _subagents: SubagentRegistry,
		private readonly _clientTools: SessionClientToolsModel | undefined = undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._editObserver = this._register(
			instantiationService.createInstance(ClaudeFileEditObserver, _resource, _chatChannelUri, _owner, dbRef),
		);
		this._terminalOutputs = instantiationService.createInstance(ClaudeTerminalOutputs);
	}

	async handle(message: SDKMessage, turnId: string | undefined, context?: IClaudeSdkMessageContext): Promise<void> {
		if (message.type === 'assistant' || message.type === 'user' || message.type === 'result') {
			await this._editSequencer.queue(async () => {
				if (!this._acceptFileEdits || this._store.isDisposed || context?.signal?.aborted) {
					return;
				}
				this._lastSdkTurnId = turnId ?? this._lastSdkTurnId;
				if (message.type === 'assistant') {
					this._editObserver.observeAssistant(message, context?.mode, context?.clientContext, {
						uri: this._getEditChatUri(message.parent_tool_use_id),
						turnId: this._lastSdkTurnId,
					});
				} else if (message.type === 'user') {
					await this._editObserver.observeUser(message, turnId, turnId === undefined ? undefined : this._mapperState, this._getEditChatUri(message.parent_tool_use_id));
				}
			});
		}
		if (turnId === undefined) {
			return;
		}
		if (message.type === 'user') {
			const retainedToolCallId = await this._terminalOutputs.capture(this._resource, this._owner.get(), this._chatChannelUri, turnId, message, this._mapperState, context?.signal);
			if (retainedToolCallId && context?.signal?.aborted) {
				await this._terminalOutputs.discard(this._resource, retainedToolCallId, this._mapperState);
				return;
			}
		}
		try {
			const signals = mapSDKMessageToAgentSignals(
				message,
				this._chatChannelUri,
				turnId,
				this._mapperState,
				this._logService,
				this._subagents,
				this._clientTools,
				context?.turnDuration,
				context?.model,
			);
			for (const signal of signals) {
				this._onDidProduceSignal.fire(signal);
			}
		} catch (mapperErr) {
			this._logService.warn(`[ClaudeSdkMessageRouter] mapper threw, skipping message: ${mapperErr}`);
		}
	}

	/** Record a workbench result for a client tool call that is awaiting its `tool_result`; `false` if not applicable or already accepted. */
	acceptClientToolResult(toolUseId: string): boolean {
		return this._mapperState.toolCalls.acceptClientResult(toolUseId);
	}

	/** Drains writes before pruning and stops observing edits on the old query. */
	pruneTurnsAfter(database: ISessionDatabase, turnId: string): Promise<void> {
		return this._editSequencer.queue(async () => {
			await database.deleteTurnsAfter(turnId);
			this._stopObservingEdits();
		});
	}

	stopEditObservation(): Promise<void> {
		return this._editSequencer.queue(async () => this._stopObservingEdits());
	}

	resumeEditObservation(): void {
		this._acceptFileEdits = true;
	}

	private _stopObservingEdits(): void {
		this._acceptFileEdits = false;
		this._lastSdkTurnId = undefined;
		this._editObserver.clearPendingEdits();
	}

	private _getEditChatUri(parentToolUseId: string | null): string {
		return parentToolUseId
			? subagentChatUri(this._owner.getSubagentChatUriFormat(), this._owner.get().toString(), this._chatChannelUri.toString(), parentToolUseId)
			: this._chatChannelUri.toString();
	}
}
