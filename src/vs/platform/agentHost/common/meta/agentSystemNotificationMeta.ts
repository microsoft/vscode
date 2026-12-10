/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type { AgentFusionProgressStatus, IAgentModelRouterDecisionCard, IAgentModelRouterDecisionCardRoute, IAgentModelRouterDecisionMatch, IAgentModelRouterDecisionMeta, IAgentSystemNotificationHookMeta, IAgentSystemNotificationMeta, IAgentWorkspaceTransitionRecord, ModelRouterDecisionAction, ModelRouterDecisionReason } from './vscode/agentSystemNotificationMeta.js';
export { AgentHookOutcome, AgentSystemNotificationKind, MAX_MODEL_ROUTER_DECISION_MATCHES, AgentSystemNotificationWorkspaceKind, AgentSystemNotificationSeverity, readAgentSystemNotificationMeta, toAgentSystemNotificationMeta, serializeAgentWorkspaceTransition, parseAgentWorkspaceTransition } from './vscode/agentSystemNotificationMeta.js';
