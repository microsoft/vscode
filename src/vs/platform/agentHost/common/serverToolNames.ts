/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Single source of truth for the names of the session server tools (the tools
 * that let an agent list, create, message, inspect, archive, and delete sessions/chats).
 *
 * These names are shared across layers: `common/` code surfaces them (e.g. the
 * open-session link and chat-attachment pointer) but cannot import from `node/`,
 * while the actual tool implementations live under `node/`. Keeping the names
 * here — the lowest common layer — lets both sides reference the same literals
 * instead of duplicating string constants that must be manually kept in sync.
 *
 * This is a `const enum`: it is only ever referenced member-by-member and is
 * never iterated at runtime, so its members inline to plain string literals.
 */
export const enum SessionServerToolName {
	ListSessions = 'list_sessions',
	GetCurrentSession = 'get_current_session',
	SetWorkspace = 'set_workspace',
	IsolateSession = 'isolate_session',
	CreateSession = 'create_session',
	ListModels = 'list_models',
	CreateChat = 'create_chat',
	RenameChat = 'rename_chat',
	ArchiveChat = 'archive_chat',
	SendMessage = 'send_message',
	GetSessionContext = 'get_session_context',
	DeleteSession = 'delete_session',
	MoveSession = 'move_session',
	CheckoutPullRequestSession = 'checkout_pr_session',
}

/** Names of the server tools that act on a chat's changesets. */
export const enum ChangesetServerToolName {
	SetChangesBaseBranch = 'set_changes_base_branch',
}

/**
 * Whether {@link toolName} (a tool name as seen on a tool call) refers to
 * {@link SessionServerToolName.RenameChat}. Accepts both the bare name, as the
 * agent sees it under Copilot, and the Claude `mcp__<server>__<name>` prefixed
 * form — the same shape the feedback-annotation predicates accept.
 */
export function isRenameChatTool(toolName: string): boolean {
	return toolName === SessionServerToolName.RenameChat || toolName.endsWith(`__${SessionServerToolName.RenameChat}`);
}

/** Names of the artifact server tools, shared between `common/` and `node/`. */export const enum ArtifactServerToolName {
	AddArtifactOrReference = 'add_artifact_or_reference',
	RemoveArtifactOrReference = 'remove_artifact_or_reference',
	ListArtifactsAndReferences = 'list_artifacts_and_references',
}

/**
 * The names these tools were advertised under before they also recorded
 * references, mapped to their replacement. Restored history and prompts written
 * against the old names keep routing and keep their display.
 */
export const LEGACY_ARTIFACT_SERVER_TOOL_NAMES: ReadonlyMap<string, string> = new Map([
	['add_artifact', ArtifactServerToolName.AddArtifactOrReference as string],
	['remove_artifact', ArtifactServerToolName.RemoveArtifactOrReference as string],
	['list_artifacts', ArtifactServerToolName.ListArtifactsAndReferences as string],
]);

/** Names of the tools that read and operate the integrations of recorded artifacts. */
export const enum ArtifactIntegrationServerToolName {
	GetArtifactStatus = 'get_artifact_status',
	RunArtifactAction = 'run_artifact_action',
	SetArtifactAutomation = 'set_artifact_automation',
	DisableArtifactAutomation = 'disable_artifact_automation',
}

/** Name of the tool that presents finished work to the user, shared between `common/` and `node/`. */
export const enum WorkPresentationServerToolName {
	PresentWork = 'present_work',
}

/** Whether {@link toolName} (bare, or prefixed like Claude's `mcp__<server>__<name>`) refers to `present_work`. */
export function isPresentWorkTool(toolName: string): boolean {
	return toolName === WorkPresentationServerToolName.PresentWork || toolName.endsWith(`__${WorkPresentationServerToolName.PresentWork}`);
}

/** Name of the tool that offers the user to hand the chat off to another agent with a new prompt. */
export const enum HandoffServerToolName {
	Handoff = 'request_agent_handoff',
}
