/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { feedbackServerToolGroup } from './agentFeedbackServerTools.js';
import { createSessionServerToolGroup, type ISessionServerToolAccessor } from './sessionServerTools.js';
import type { IServerToolDisplay, IServerToolDisplayResult, IServerToolDisplaySource, IServerToolGroup } from './agentServerToolHost.js';
import { createAgentMergeServerToolGroup, type IAgentMergeToolAccessor } from './agentMergeServerTools.js';
import { createArtifactIntegrationServerToolGroup, type IArtifactIntegrationToolAccessor } from './artifactIntegrationServerTools.js';
import { createArtifactServerToolGroup, type IArtifactServerToolAccessor } from './artifactServerTools.js';
import { createHandoffServerToolGroup, type IHandoffToolAccessor } from './handoffServerTools.js';
import { createSessionIsolationToolGroup, type ISessionIsolationToolAccessor } from './sessionIsolationTools.js';
import { createSessionMoveToolGroup, moveSessionToolDisplay } from './sessionMoveTools.js';
import { createPullRequestCheckoutToolGroup, type IPullRequestCheckoutToolAccessor } from './sessionPullRequestTools.js';
import { createWorkPresentationServerToolGroup, type IWorkPresentationToolAccessor } from './workPresentationServerTools.js';
import { createChangesBaseBranchServerToolGroup, type IChangesBaseBranchToolAccessor } from './changesBaseBranchServerTools.js';

/**
 * Builds the server-tool groups contributed to every agent host session, in
 * priority order. This is the single source of truth wired into the
 * {@link AgentServerToolHost} at startup (see `agentService.ts`) and — via
 * {@link getServerToolDisplay} — consulted by each provider's display layer.
 *
 * Adding a group here makes its tools available to all providers (Copilot,
 * Claude, Codex, …) and — if the group implements
 * {@link IServerToolGroup.getDisplay} — gives them nice display everywhere for
 * free.
 *
 * `sessionAccessor` is the runtime dependency of the session-management group
 * (list/create/delete sessions); it is provided by the host at construction.
 * When omitted (the pure display path) the session group's `execute` is inert,
 * but its definitions and display remain available. The `move_session` group
 * runs only with both `sessionAccessor` and `areAgentOrchestrationLimitsEnabled`,
 * as the host provides them, and is otherwise left out.
 */
export function buildServerToolGroups(sessionAccessor?: ISessionServerToolAccessor, agentMergeAccessor?: IAgentMergeToolAccessor, artifactAccessor?: IArtifactServerToolAccessor, areAgentOrchestrationLimitsEnabled?: () => boolean, isolationAccessor?: ISessionIsolationToolAccessor, artifactIntegrationAccessor?: IArtifactIntegrationToolAccessor, workPresentationAccessor?: IWorkPresentationToolAccessor, pullRequestCheckoutAccessor?: IPullRequestCheckoutToolAccessor, changesBaseBranchAccessor?: IChangesBaseBranchToolAccessor, handoffAccessor?: IHandoffToolAccessor): readonly IServerToolGroup[] {
	return [
		feedbackServerToolGroup,
		createSessionServerToolGroup(sessionAccessor, areAgentOrchestrationLimitsEnabled),
		createAgentMergeServerToolGroup(agentMergeAccessor),
		createArtifactServerToolGroup(artifactAccessor),
		createArtifactIntegrationServerToolGroup(artifactIntegrationAccessor),
		createSessionIsolationToolGroup(isolationAccessor),
		createWorkPresentationServerToolGroup(workPresentationAccessor),
		createPullRequestCheckoutToolGroup(pullRequestCheckoutAccessor),
		createChangesBaseBranchServerToolGroup(changesBaseBranchAccessor),
		createHandoffServerToolGroup(handoffAccessor),
		// Only where it can run, which takes the host's limits too: the pure display path below displays it through `moveSessionToolDisplay`.
		...(sessionAccessor && areAgentOrchestrationLimitsEnabled ? [createSessionMoveToolGroup(sessionAccessor, areAgentOrchestrationLimitsEnabled)] : []),
	];
}

/**
 * The groups used by the pure {@link getServerToolDisplay} path. Built without a
 * session accessor since display never invokes `execute`.
 */
const serverToolGroupsForDisplay: readonly IServerToolDisplaySource[] = [...buildServerToolGroups(), moveSessionToolDisplay];

/** Every server tool name, current and legacy, whether or not its tool is currently enabled. */
export const SERVER_TOOL_NAMES: readonly string[] = serverToolGroupsForDisplay.flatMap(group => [
	...group.definitions.map(definition => definition.name),
	...(group.legacyToolNames?.keys() ?? []),
]);

/**
 * Whether {@link toolName} (a tool name as seen on a tool call) refers to the
 * server tool {@link bareName}. Accepts both the bare name and a transport
 * prefix such as Claude's `mcp__<server>__<name>` (matched as a `__`-delimited
 * suffix), mirroring the convention in `agentFeedbackAnnotations.ts`.
 */
function matchesServerToolName(toolName: string, bareName: string): boolean {
	return toolName === bareName || toolName.endsWith(`__${bareName}`);
}

/**
 * Resolves the {@link IServerToolDisplay} for a server tool call, authored by
 * the group that owns the tool. Returns `undefined` when no contributed group
 * owns {@link toolName} or the owning group has no bespoke display, so each
 * provider's display layer can fall back to its generic behavior.
 *
 * Pure over the contributed groups (it does not need the constructed
 * {@link AgentServerToolHost}) so the providers' history-replay paths — which
 * build display from pure functions without a host instance — can call it too.
 *
 * @param toolName The tool name as seen on the call (bare or transport-prefixed).
 * @param args The parsed tool arguments.
 * @param result The tool result, once it has completed; absent while running.
 */
export function getServerToolDisplay(toolName: string, args: unknown, result?: IServerToolDisplayResult): IServerToolDisplay | undefined {
	for (const group of serverToolGroupsForDisplay) {
		if (!group.getDisplay) {
			continue;
		}
		for (const def of group.definitions) {
			if (matchesServerToolName(toolName, def.name)) {
				return group.getDisplay(def.name, args, result);
			}
		}
	}
	// Only once no advertised tool matched: a restored call made under a name
	// that has since been renamed still gets the display of its replacement.
	for (const group of serverToolGroupsForDisplay) {
		if (!group.getDisplay) {
			continue;
		}
		for (const [legacyName, currentName] of group.legacyToolNames ?? []) {
			if (matchesServerToolName(toolName, legacyName)) {
				return group.getDisplay(currentName, args, result);
			}
		}
	}
	return undefined;
}
