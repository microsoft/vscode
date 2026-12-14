/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { GitHubTelemetryNotification } from '@microsoft/copilot-sdk';
import type { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import type { IAgentTelemetryContext } from '../../common/agent.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { getTelemetryChatIdentity, type ITelemetryChatIdentity } from '../../common/agentTelemetryCorrelation.js';
import { AgentHostGitHubTelemetryRouter } from '../agentHostGitHubTelemetryRouter.js';
import { isAgentHostTelemetryService } from '../agentHostTelemetryService.js';
import { ICopilotApiService, resolveCopilotChatTelemetryContext } from '../shared/copilotApiService.js';
import { COMPACTION_REQUEST_KIND, isCompactionTelemetryKind, type IForwardedCompactionCorrelation } from './compactionTurnCorrelation.js';
import type { CopilotAgentSession } from './copilotAgentSession.js';
import { CopilotGitHubTelemetryForwarder, isHydraFusionTelemetryKind, type ICopilotModelCallCorrelationTelemetry } from './copilotGitHubTelemetryForwarder.js';
import { CopilotSecondaryAssignmentContext } from './copilotSecondaryAssignmentContext.js';

/** Routes SDK notifications and correlates standard responses with their executing Agent Host chat and turn. */
export class CopilotSdkTelemetry {
	private readonly _forwarder: CopilotGitHubTelemetryForwarder;
	private readonly _secondaryAssignmentContext: CopilotSecondaryAssignmentContext;
	private readonly _router: AgentHostGitHubTelemetryRouter | undefined;

	constructor(
		private readonly _findSessionBySdkId: (sdkSessionId: string) => CopilotAgentSession | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IProductService productService: IProductService,
		@ICopilotApiService private readonly _copilotApiService: ICopilotApiService,
		@ILogService private readonly _logService: ILogService,
	) {
		this._forwarder = instantiationService.createInstance(CopilotGitHubTelemetryForwarder);
		this._secondaryAssignmentContext = instantiationService.createInstance(CopilotSecondaryAssignmentContext);
		this._router = isAgentHostTelemetryService(telemetryService)
			? new AgentHostGitHubTelemetryRouter(telemetryService, productService.copilotVersions?.sdk)
			: undefined;
	}

	async route(notification: GitHubTelemetryNotification, credentials: { readonly token: string | undefined }): Promise<void> {
		this._secondaryAssignmentContext.update(notification);
		// Capture the producing session and active client before any correlation wait.
		const session = notification.sessionId ? this._findSessionBySdkId(notification.sessionId) : undefined;
		const initiatorClientType = session?.currentTurnClientType ?? AgentHostClientType.Unknown;
		if (!this._router?.isTarget(notification)) {
			if (!notification.restricted) {
				await this._forwardStandard(notification, session, initiatorClientType);
			}
			return;
		}

		if (!notification.restricted) {
			await this._router.route(notification, undefined, { initiatorClientType });
			return;
		}
		try {
			const context = await resolveCopilotChatTelemetryContext(this._copilotApiService, credentials);
			await this._router.route(notification, context, { initiatorClientType });
		} catch (error) {
			this._logService.debug(`[Copilot:${notification.sessionId}] Restricted telemetry context resolution failed; dropping ${notification.event.kind}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	recordModelCallTurnCorrelation(session: CopilotAgentSession, modelCallId: string, turnId: string, executingChat?: URI): void {
		const chatIdentity = getTelemetryChatIdentity(session.ownerSessionUri, executingChat ?? session.chatChannelUri);
		const status = session.modelCallTurnCorrelation.record(modelCallId, turnId, chatIdentity);
		if (status !== 'duplicate') {
			this._forwarder.recordModelCallTurnCorrelation(session.sessionId, modelCallId, turnId, status, session.turnInteractionCorrelation.get(turnId));
		}
	}

	private async _forwardStandard(notification: GitHubTelemetryNotification, session: CopilotAgentSession | undefined, clientType: AgentHostClientType): Promise<void> {
		const { event } = notification;
		const callId = event.properties.modelCallId ?? event.model_call_id;
		const modelCallId = typeof callId === 'string' && callId.length > 0 ? callId : undefined;
		if (event.kind === 'response.success' || event.kind === 'response.error') {
			await this._forwardResponseTelemetry(notification, session, modelCallId, clientType);
			return;
		}

		const telemetryContext = this._telemetryContextForRow(session, notification, modelCallId);
		if (isCompactionTelemetryKind(event.kind)) {
			const attemptId = event.properties.compaction_attempt_id;
			const correlation: IForwardedCompactionCorrelation = !session
				? { turnId: undefined, outcome: 'sessionNotFound' }
				: typeof attemptId !== 'string' || !attemptId
					? { turnId: undefined, outcome: 'missingAttemptId' }
					: await session.compactionTurnCorrelation.resolve(attemptId);
			this._forwarder.forwardCompaction(notification, correlation, telemetryContext, clientType);
			return;
		}

		const fusionId = isHydraFusionTelemetryKind(event.kind) ? event.properties.fusion_id : undefined;
		// A route row can arrive before the session links its workflow to a turn; it still joins through fusion_id.
		const fusionTurnId = typeof fusionId === 'string' && fusionId ? session?.getFusionTurnId(fusionId) : undefined;
		this._forwarder.forward(notification, fusionTurnId, undefined, telemetryContext, clientType);
	}

	/**
	 * Non-response rows use the named model call's account, otherwise the emitting subagent's or
	 * active turn's. Never substitute the active account for an unknown or evicted call.
	 */
	private _telemetryContextForRow(session: CopilotAgentSession | undefined, notification: GitHubTelemetryNotification, modelCallId: string | undefined): IAgentTelemetryContext | undefined {
		if (modelCallId) {
			return session?.modelCallTurnCorrelation.getTelemetryContext(modelCallId);
		}
		const agentId = notification.event.properties.agent_id;
		return session?.telemetryContextForRow(typeof agentId === 'string' && agentId ? agentId : undefined);
	}

	private async _forwardResponseTelemetry(notification: GitHubTelemetryNotification, session: CopilotAgentSession | undefined, modelCallId: string | undefined, clientType: AgentHostClientType): Promise<void> {
		const fallbackTurnId = session?.currentTurnId;
		const event = notification.event;
		// Only direct calls can use the backing chat without an exact executing-chat mapping.
		const fallbackIdentity = getTelemetryChatIdentity(session?.ownerSessionUri, event.properties.requestKind === 'conversation-agent' ? session?.chatChannelUri : undefined);
		const forward = (
			turnId: string | undefined,
			outcome: ICopilotModelCallCorrelationTelemetry['ahCorrelationOutcome'],
			waitMs?: number,
			recorded?: ITelemetryChatIdentity,
		): void => {
			// A cached owner predates the response. If we waited, keep the owner at arrival
			// even if the chat moved before the executing chat was identified.
			const identity = recorded ?? fallbackIdentity;
			const agentSessionId = waitMs !== undefined ? fallbackIdentity?.agentSessionId ?? identity?.agentSessionId : identity?.agentSessionId;
			const interactionId = event.properties.interaction_id;
			const exact = turnId && (outcome === 'mappingAvailable' || outcome === 'mappingWaited');
			if (exact && typeof interactionId === 'string' && interactionId) {
				session?.turnInteractionCorrelation.record(turnId, interactionId);
			}
			const lineage = exact ? session?.turnInteractionCorrelation.get(turnId) : undefined;
			this._forwarder.forward(notification, turnId, {
				ahCorrelationOutcome: outcome,
				ahCorrelationWaitMs: waitMs,
				ahActiveRootTurnIdAtResponse: !turnId ? fallbackTurnId : undefined,
				ahSessionDisposedDuringWait: !turnId && waitMs !== undefined ? session?.isDisposed : undefined,
				originalTurnId: lineage?.originalTurnId,
				steeredFromTurn: lineage?.steeredFromTurn,
				agentSessionId,
				chatSessionId: identity?.chatSessionId,
			}, modelCallId ? session?.modelCallTurnCorrelation.getTelemetryContext(modelCallId) : undefined, clientType);
		};
		if (!session) {
			forward(undefined, 'sessionNotFound');
			return;
		}
		// A summarization call never completes a turn's model call; it belongs to the turn that started its compaction attempt.
		if (event.properties.requestKind === COMPACTION_REQUEST_KIND) {
			const attemptId = event.properties.compaction_attempt_id;
			if (typeof attemptId !== 'string' || !attemptId) {
				forward(undefined, 'missingAttemptId');
				return;
			}
			const result = await session.compactionTurnCorrelation.resolve(attemptId);
			forward(result.turnId, result.outcome, result.waitMs, result.chatIdentity);
			return;
		}
		if (modelCallId !== undefined) {
			const correlated = session.modelCallTurnCorrelation.take(modelCallId);
			if (correlated) {
				forward(correlated.turnId, 'mappingAvailable', undefined, correlated.chatIdentity);
				return;
			}
			if (event.properties.initiatorType === 'agent' || event.properties.initiatorType === 'user') {
				const result = await session.modelCallTurnCorrelation.wait(modelCallId);
				forward(result.turnId, result.outcome, result.waitMs, result.chatIdentity);
				return;
			}
			session.modelCallTurnCorrelation.markResponseForwarded(modelCallId);
		}
		forward(fallbackTurnId, fallbackTurnId ? 'activeTurnFallback' : 'noActiveTurn');
	}
}
