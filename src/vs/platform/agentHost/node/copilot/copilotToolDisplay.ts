/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AssistantMessageToolRequest, McpSkillOrigin, PermissionRequest, SessionEventPayload, SkillInvokedData } from '@microsoft/copilot-sdk';
import { assertNever } from '../../../../base/common/assert.js';
import { hasKey, isObject } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { appendEscapedMarkdownInlineCode, escapeMarkdownLinkLabel, escapeMarkdownLinkText, escapeMarkdownSyntaxTokens, escapeUntrustedMarkdown, MarkdownString } from '../../../../base/common/htmlContent.js';
import { hash } from '../../../../base/common/hash.js';
import { escapeIcons } from '../../../../base/common/iconLabels.js';
import { isAbsolute } from '../../../../base/common/path.js';
import { localize } from '../../../../nls.js';
import { AgentPermissionKind } from '../../common/agent.js';
import { TOOL_NOT_FOUND_ERROR_CODE } from '../../common/agentHostTelemetry.js';
import { copilotCliToolInputContract, type ToolKind, type ViewedResourceType } from '../../common/meta/agentToolCallMeta.js';
import { parseImageGenerationToolMetadata, type IImageGenerationToolMetadata } from '../../common/meta/agentImageGenerationMeta.js';
import { stripRedundantCdPrefix } from '../../common/commandLineHelpers.js';
import { parsePartialToolInput } from '../../common/partialToolInput.js';
import { ConfirmationOptionKind, StringOrMarkdown, type ToolCallPendingConfirmationState, type ToolCallResult } from '../../common/state/protocol/state.js';
import { SAVE_SANDBOX_PATH, SAVE_SESSION_SANDBOX_PATH, SAVE_WORKSPACE_SANDBOX_PATH, type ISandboxPathGrant } from '../../common/sandboxPathGrant.js';
import type { ISessionPathDisplay } from '../../common/sessionPathDisplay.js';
import { basename, dirname, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { getMcpSkillName } from '../../common/agentHostCustomizationUri.js';
import { formatToolMessageWithDescription, getStreamingCreateMessage, getStreamingInsertMessage, getStreamingPatchMessage, getStreamingReplaceMessage, streamingToolTextLineCount, type ToolPathResolver } from '../../common/streamingToolCallDisplay.js';
import { getServerToolDisplay } from '../shared/serverToolGroups.js';
import { COMPUTER_USE_ACTIVATION_TOOL_NAME } from './copilotComputerUseActivationTool.js';

// =============================================================================
// Copilot CLI built-in tool interfaces
//
// The Copilot CLI (via @microsoft/copilot-sdk) exposes these built-in tools. Tool names
// and parameter shapes are not typed in the SDK -- they come from the CLI server
// as plain strings. These interfaces are derived from observing the CLI's actual
// tool events and the Copilot Chat extension's CLI display table.
//
// Shell tool names follow a pattern per ShellConfig:
//   shellToolName, readShellToolName, writeShellToolName,
//   stopShellToolName, listShellsToolName
// For bash: bash, read_bash, write_bash, stop_bash/bash_shutdown, list_bash
// For powershell: powershell, read_powershell, write_powershell, stop_powershell/powershell_shutdown, list_powershell
// =============================================================================

/**
 * Known Copilot CLI tool names. These are the `toolName` values that appear
 * in `tool.execution_start` events from the SDK.
 */
export const enum CopilotToolName {
	StrReplaceEditor = 'str_replace_editor',
	StrReplace = 'str_replace',
	Insert = 'insert',

	Bash = 'bash',
	ReadBash = 'read_bash',
	WriteBash = 'write_bash',
	StopBash = 'stop_bash',
	BashShutdown = 'bash_shutdown',
	ListBash = 'list_bash',

	PowerShell = 'powershell',
	ReadPowerShell = 'read_powershell',
	WritePowerShell = 'write_powershell',
	StopPowerShell = 'stop_powershell',
	PowerShellShutdown = 'powershell_shutdown',
	ListPowerShell = 'list_powershell',

	View = 'view',
	Edit = 'edit',
	Create = 'create',
	Grep = 'grep',
	Rg = 'rg',
	Glob = 'glob',
	SearchCodeSubagent = 'search_code_subagent',
	LexicalCodeSearch = 'lexical_code_search',
	SemanticCodeSearch = 'semantic_code_search',
	ReplyToComment = 'reply_to_comment',
	CodeReview = 'code_review',
	ApplyPatch = 'apply_patch',
	GitApplyPatch = 'git_apply_patch',
	WebSearch = 'web_search',
	WebFetch = 'web_fetch',
	ImageGeneration = 'image_generation',
	AskUser = 'ask_user',
	ReportIntent = 'report_intent',
	Think = 'think',
	ReportProgress = 'report_progress',
	UpdateTodo = 'update_todo',
	ShowFile = 'show_file',
	FetchCopilotCliDocumentation = 'fetch_copilot_cli_documentation',
	ProposeWork = 'propose_work',
	TaskComplete = 'task_complete',
	Skill = 'skill',
	ReadResource = 'read_resource',
	Task = 'task',
	ListAgents = 'list_agents',
	ReadAgent = 'read_agent',
	ExitPlanMode = 'exit_plan_mode',
	Sql = 'sql',
	SessionStoreSql = 'session_store_sql',
	Lsp = 'lsp',
	CreatePullRequest = 'create_pull_request',
	GhAdvisoryDatabase = 'gh-advisory-database',
	StoreMemory = 'store_memory',
	VoteMemory = 'vote_memory',
	ParallelValidation = 'parallel_validation',
	WriteAgent = 'write_agent',
	McpReload = 'mcp_reload',
	McpValidate = 'mcp_validate',
	ToolSearchToolRegex = 'tool_search_tool_regex',
	CodeqlChecker = 'codeql_checker',
}

/** Identifies native input schemas understood by the tool-group summary adapter. */
export function getToolSummaryInputContract(toolName: string): typeof copilotCliToolInputContract | undefined {
	switch (toolName) {
		case CopilotToolName.View:
		case CopilotToolName.Edit:
		case CopilotToolName.Grep:
		case CopilotToolName.Rg:
		case CopilotToolName.Glob:
			return copilotCliToolInputContract;
		default:
			return undefined;
	}
}

/**
 * What the path of a completed `view` call named, from the kind the runtime records for the
 * call: the tool also lists directories, and its input does not say which it did. An image
 * is a file. It is unknown for a kind this does not recognize, such as that of a failed call,
 * and for a runtime that records none.
 */
export function getViewedResourceType(toolName: string, toolTelemetry: unknown): ViewedResourceType | undefined {
	if (toolName !== CopilotToolName.View) {
		return undefined;
	}
	const properties = isObject(toolTelemetry) ? (toolTelemetry as Record<string, unknown>).properties : undefined;
	switch (isObject(properties) ? (properties as Record<string, unknown>).viewType : undefined) {
		case 'file':
		case 'image':
			return 'file';
		case 'directory':
			return 'directory';
		default:
			return undefined;
	}
}

/**
 * The error of a failed tool call. The runtime reports a call naming a tool the
 * session does not offer with the generic `failure` code and marks it only in
 * its tool telemetry, so this gives that call its own code.
 */
export function getSdkToolCallError(data: Pick<SessionEventPayload<'tool.execution_complete'>['data'], 'success' | 'error' | 'toolTelemetry'>): ToolCallResult['error'] {
	if (data.success || !data.error) {
		return data.error;
	}
	const properties = isObject(data.toolTelemetry) ? (data.toolTelemetry as Record<string, unknown>).properties : undefined;
	return isObject(properties) && (properties as Record<string, unknown>).failure_reason === 'not_found'
		? { ...data.error, code: TOOL_NOT_FOUND_ERROR_CODE }
		: data.error;
}

/**
 * Copilot CLI tools withheld from ephemeral sessions, where subagents only add
 * latency.
 */
export const EPHEMERAL_DISABLED_COPILOT_TOOLS: readonly CopilotToolName[] = [
	CopilotToolName.Task,
];

/** Parameters for the `bash` / `powershell` shell tools. */
interface ICopilotShellToolArgs {
	command: string;
	timeout?: number;
}

/** Parameters for file tools (`view`, `edit`, `create`). */
interface ICopilotFileToolArgs {
	path: string;
}

interface ICopilotEditToolArgs extends ICopilotFileToolArgs {
	old_str?: string;
	new_str?: string;
}

interface ICopilotCreateToolArgs extends ICopilotFileToolArgs {
	file_text?: string;
}

interface ICopilotInsertToolArgs extends ICopilotFileToolArgs {
	insert_line?: number;
	new_str?: string;
}

interface ICopilotStrReplaceEditorToolArgs extends ICopilotEditToolArgs, ICopilotCreateToolArgs, ICopilotInsertToolArgs {
	command?: string;
}

/**
 * Parameters for the `view` tool. The Copilot CLI accepts an optional
 * `view_range: [startLine, endLine]` (1-based, inclusive). `endLine` may be
 * `-1` to mean "to end of file".
 */
interface ICopilotViewToolArgs extends ICopilotFileToolArgs {
	view_range?: number[];
}

/**
 * Normalizes a `view_range` array. Returns `undefined` unless the array has
 * exactly two integer elements with `startLine >= 0`. `endLine === -1` is
 * preserved as the "to end of file" sentinel; otherwise `endLine` must be
 * `>= startLine`.
 */
function formatViewRange(view_range: number[] | undefined): { startLine: number; endLine: number } | undefined {
	if (!Array.isArray(view_range) || view_range.length !== 2) {
		return undefined;
	}
	const [startLine, endLine] = view_range;
	if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) {
		return undefined;
	}
	if (startLine < 0) {
		return undefined;
	}
	if (endLine !== -1 && endLine < startLine) {
		return undefined;
	}
	return { startLine, endLine };
}

/**
 * Parameters for the `grep` tool. The Copilot CLI's `grep` accepts the same
 * rich rg-flag schema as `rg`; the older narrower shape (e.g. `include`) is
 * no longer used.
 */
interface ICopilotGrepToolArgs {
	pattern: string;
	path?: string;
	output_mode?: 'content' | 'files_with_matches' | 'count';
	glob?: string;
	type?: string;
	'-i'?: boolean;
	'-A'?: number;
	'-B'?: number;
	'-C'?: number;
	'-n'?: boolean;
	head_limit?: number;
	multiline?: boolean;
}

/**
 * Parameters for the `rg` tool. Mirrors {@link ICopilotGrepToolArgs} today but
 * is kept as a distinct interface so the two tools can drift independently if
 * the SDK ever differentiates them.
 */
interface ICopilotRgToolArgs {
	pattern: string;
	path?: string;
	output_mode?: 'content' | 'files_with_matches' | 'count';
	glob?: string;
	type?: string;
	'-i'?: boolean;
	'-A'?: number;
	'-B'?: number;
	'-C'?: number;
	'-n'?: boolean;
	head_limit?: number;
	multiline?: boolean;
}

/** Parameters for the `glob` tool. */
interface ICopilotGlobToolArgs {
	pattern: string;
	path?: string;
}

/** Parameters for the `sql` tool. */
interface ICopilotSqlToolArgs {
	description?: string;
	query?: string;
}

/** Parameters for the `web_fetch` tool. */
interface ICopilotWebFetchToolArgs {
	url: string;
}

/** Parameters for the `read_resource` tool. */
interface ICopilotReadResourceToolArgs {
	server: string;
	uri: string;
}

/** Parameters for the network and subagent search tools. */
interface ICopilotLongRunningSearchToolArgs {
	query: string;
}

export type ToolAgentNameResolver = (agentId: string) => string | undefined;
export type ToolAgentChatResolver = (agentId: string) => string | undefined;

export function formatSubagentChatLink(name: string, chat: string): string {
	return new MarkdownString().appendLink(chat, escapeMarkdownLinkText(name)).value;
}

/**
 * Resolves SDK agent ids to their subagent chat titles for presentation without changing invocation arguments.
 * Unknown ids and blank titles fall back to the raw id.
 */
function formatAgentLabel(agentId: unknown, resolveAgentName: ToolAgentNameResolver | undefined, resolveAgentChat: ToolAgentChatResolver | undefined): string | undefined {
	if (typeof agentId !== 'string' || agentId.length === 0) {
		return undefined;
	}
	const name = resolveAgentName?.(agentId)?.trim();
	const chat = name ? resolveAgentChat?.(agentId) : undefined;
	const label = name || agentId;
	return chat ? formatSubagentChatLink(label, chat) : appendEscapedMarkdownInlineCode(label);
}

/**
 * Parameters for the `apply_patch` / `git_apply_patch` tools. The patch text
 * itself lives in `input` using the V4A diff format (file headers like
 * `*** Update File: <path>`), so file paths must be parsed out of the body
 * rather than read from a top-level field.
 */
interface ICopilotApplyPatchToolArgs {
	input?: string;
	/** Some SDK callers send the patch under `patch` instead of `input`. */
	patch?: string;
	explanation?: string;
}

/**
 * Headers of the V4A patch format the `apply_patch` tool accepts. Tolerates
 * leading whitespace; trims the captured path.
 */
const APPLY_PATCH_FILE_HEADERS = [
	/^\s*\*\*\*\s+Update File:\s*(.+?)\s*$/,
	/^\s*\*\*\*\s+Add File:\s*(.+?)\s*$/,
	/^\s*\*\*\*\s+Delete File:\s*(.+?)\s*$/,
	/^\s*\*\*\*\s+Move to:\s*(.+?)\s*$/,
];

/**
 * Extracts the set of file paths affected by an `apply_patch` payload. Reads
 * the `*** Update File:` / `*** Add File:` / `*** Delete File:` / `*** Move to:`
 * headers from the V4A diff body. Returns paths in document order with
 * duplicates removed.
 *
 * Accepts either a structured args object ({@link ICopilotApplyPatchToolArgs})
 * or a bare patch string. The Copilot SDK delivers `apply_patch` with
 * `arguments` as a raw V4A patch string (custom tool format), not as a JSON
 * object, so the string fallback is the common case for apply_patch.
 */
function getApplyPatchFiles(args: string | ICopilotApplyPatchToolArgs | undefined): string[] {
	const text = typeof args === 'string' ? args : (args?.input ?? args?.patch);
	if (typeof text !== 'string' || text.length === 0) {
		return [];
	}
	const seen = new Set<string>();
	const out: string[] = [];
	for (const line of text.split('\n')) {
		for (const re of APPLY_PATCH_FILE_HEADERS) {
			const m = re.exec(line);
			if (m) {
				const path = m[1];
				if (path && !seen.has(path)) {
					seen.add(path);
					out.push(path);
				}
				break;
			}
		}
	}
	return out;
}

/** Set of tool names that perform file edits. */
const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set([
	CopilotToolName.Edit,
	CopilotToolName.StrReplace,
	CopilotToolName.Insert,
	CopilotToolName.Create,
	CopilotToolName.ApplyPatch,
	CopilotToolName.GitApplyPatch,
]);

const STR_REPLACE_EDITOR_EDIT_COMMANDS: ReadonlySet<string> = new Set([
	CopilotToolName.Edit,
	CopilotToolName.StrReplace,
	CopilotToolName.Insert,
	CopilotToolName.Create,
]);

/**
 * Returns true if the tool modifies files on disk.
 */
export function isEditTool(toolName: string, command?: string): boolean {
	if (EDIT_TOOL_NAMES.has(toolName)) {
		return true;
	}
	if (toolName === CopilotToolName.StrReplaceEditor) {
		return command !== undefined && STR_REPLACE_EDITOR_EDIT_COMMANDS.has(command);
	}
	return false;
}

/** SDK starts precede permissions; only executed outcomes establish an edit attempt. */
export function getCopilotEditToolExecution(toolName: string, command: string | undefined, success: boolean, errorCode: string | undefined): boolean | undefined {
	if (!isEditTool(toolName, command)) {
		return false;
	}
	if (success || errorCode === 'failure') {
		return true;
	}
	if (errorCode === 'denied' || errorCode === 'rejected') {
		return false;
	}
	return undefined;
}

/**
 * Extracts every file path an edit tool will touch. For `edit` / `create` this
 * is the single `path` parameter; for `apply_patch` / `git_apply_patch` this
 * is the unique set of files declared in the V4A patch body, in document
 * order. Returns an empty array if no paths can be determined.
 */
export function getEditFilePaths(parameters: unknown): string[] {
	if (typeof parameters === 'string') {
		// Could be either a JSON-encoded args object or a raw V4A patch
		// string. Copilot SDK delivers `apply_patch` arguments as a bare
		// patch string (custom tool format), so when JSON parsing fails
		// fall back to treating it as the patch body.
		try {
			parameters = JSON.parse(parameters);
		} catch {
			return getApplyPatchFiles(parameters as string);
		}
		// JSON.parse may have returned a string (e.g. a JSON-encoded patch
		// body that round-trips through tryStringify on the call site).
		if (typeof parameters === 'string') {
			return getApplyPatchFiles(parameters);
		}
	}

	if (!parameters || typeof parameters !== 'object') {
		return [];
	}

	const patchArgs = parameters as ICopilotApplyPatchToolArgs;
	if (typeof patchArgs.input === 'string' || typeof patchArgs.patch === 'string') {
		return getApplyPatchFiles(patchArgs);
	}

	const args = parameters as ICopilotFileToolArgs;
	return typeof args.path === 'string' ? [args.path] : [];
}

/** Set of tool names that execute shell commands (bash or powershell). */
const SHELL_TOOL_NAMES: ReadonlySet<string> = new Set([
	CopilotToolName.Bash,
	CopilotToolName.PowerShell,
]);

/** Set of tool names that write input to an interactive shell session. */
const WRITE_SHELL_TOOL_NAMES: ReadonlySet<string> = new Set([
	CopilotToolName.WriteBash,
	CopilotToolName.WritePowerShell,
]);

/** Set of tool names that read output from an interactive shell session. */
const READ_SHELL_TOOL_NAMES: ReadonlySet<string> = new Set([
	CopilotToolName.ReadBash,
	CopilotToolName.ReadPowerShell,
]);

/** Set of tool names that read from, write to, or stop a shell started by an earlier shell tool call. */
const SHELL_HELPER_TOOL_NAMES: ReadonlySet<string> = new Set([
	...READ_SHELL_TOOL_NAMES,
	...WRITE_SHELL_TOOL_NAMES,
	CopilotToolName.StopBash,
	CopilotToolName.BashShutdown,
	CopilotToolName.StopPowerShell,
	CopilotToolName.PowerShellShutdown,
]);

/** Set of tool names that spawn subagent sessions. */
const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set([
	'task',
]);

/** Set of tool names that perform file/text search. */
const SEARCH_TOOL_NAMES: ReadonlySet<string> = new Set([
	CopilotToolName.Grep,
	CopilotToolName.Rg,
	CopilotToolName.Glob,
	CopilotToolName.LexicalCodeSearch,
]);

/**
 * Tools that should not be shown to the user. These are internal tools
 * used by the CLI for its own purposes (e.g., reporting intent to the model).
 *
 * `skill` is hidden because the SDK already emits a richer `skill.invoked`
 * lifecycle event with the resolved skill file path; the agent session
 * synthesizes a tool-start/complete pair from that event so the UI can
 * render a clickable file link instead of just the skill name. See
 * {@link synthesizeSkillToolCall}.
 *
 * The Computer Use activation tool is hidden because its card is what the user sees.
 */
const HIDDEN_TOOL_NAMES: ReadonlySet<string> = new Set([
	CopilotToolName.ReportIntent,
	CopilotToolName.Skill,
	COMPUTER_USE_ACTIVATION_TOOL_NAME,
]);

/**
 * Returns true if the tool should be hidden from the UI.
 */
export function isHiddenTool(toolName: string): boolean {
	return HIDDEN_TOOL_NAMES.has(toolName);
}

/**
 * Returns true for the auto-approved agent-coordination tools (list/read/write
 * agents). These are client-contributed tools that never go through the
 * permission flow, so the agent host auto-readies them at start to surface a
 * tailored invocation message instead of the generic fallback.
 */
export function isAgentCoordinationTool(toolName: string): boolean {
	return toolName === CopilotToolName.ListAgents
		|| toolName === CopilotToolName.ReadAgent
		|| toolName === CopilotToolName.WriteAgent;
}

/**
 * Returns true when the tool is Copilot's internal Autopilot completion signal.
 */
export function isTaskCompleteTool(toolName: string): boolean {
	return toolName === CopilotToolName.TaskComplete;
}

/**
 * Extracts the user-facing Autopilot completion summary from the original
 * `summary` argument, falling back to the tool output for incomplete events.
 */
export function getTaskCompleteSummary(parameters: Record<string, unknown> | undefined, toolOutput: string | undefined): string | undefined {
	const summary = parameters?.summary;
	if (typeof summary === 'string' && summary.trim().length > 0) {
		return summary;
	}
	return toolOutput && toolOutput.trim().length > 0 ? toolOutput : undefined;
}

/**
 * The runtime's review of a `task_complete` call, which `session.task_complete`
 * reports right after the call completes.
 */
export type TaskCompletionReview = SessionEventPayload<'session.task_complete'>['data'];

/** The runtime's Assisted permissions assessment of one permission request. */
export type AssistedApprovalAssessment = NonNullable<SessionEventPayload<'permission.requested'>['data']['assistedApprovalAssessment']>;

/**
 * Explains why Assisted permissions left a request to the user without a judge
 * verdict to show: the judge was not consulted for it, or did not answer.
 */
export function getAssistedApprovalNotice(assessment: AssistedApprovalAssessment | undefined): string | undefined {
	switch (assessment?.status) {
		case 'excluded':
			switch (assessment.reason) {
				case 'managed-approval-required': return localize('assistedApproval.excluded.managed', "Assisted permissions didn't review this request because your organization requires you to approve it.");
				case 'sandbox-bypass': return localize('assistedApproval.excluded.sandboxBypass', "Assisted permissions doesn't review requests to run outside the sandbox.");
				case 'extension-permission-access': return localize('assistedApproval.excluded.extensionPermissions', "Assisted permissions doesn't review requests for extension permissions.");
				case 'action-too-long': return localize('assistedApproval.excluded.tooLong', "Assisted permissions didn't review this request because it's too long to assess.");
				case 'authorization-history-incomplete': return localize('assistedApproval.excluded.history', "Assisted permissions didn't review this request because it couldn't verify the session's earlier approvals.");
				case 'path-not-authorized': return localize('assistedApproval.excluded.path', "Assisted permissions doesn't review access to paths this session isn't allowed to use.");
				case 'content-excluded': return localize('assistedApproval.excluded.content', "Assisted permissions didn't review this request because it involves content your organization excludes from Copilot.");
				default: return localize('assistedApproval.excluded', "Assisted permissions didn't review this request.");
			}
		case 'failed':
			switch (assessment.reason) {
				case 'timeout': return localize('assistedApproval.failed.timeout', "Assisted permissions couldn't review this request in time.");
				case 'context_too_large': return localize('assistedApproval.failed.tooLarge', "Assisted permissions couldn't review this request because it's too large.");
				default: return localize('assistedApproval.failed', "Assisted permissions couldn't review this request.");
			}
		default:
			return undefined;
	}
}

/**
 * Formats the Autopilot completion summary with a separate localized label
 * paragraph to preserve block markdown in the summary. With the runtime's
 * review, a call that does not complete the task is not reported as a
 * completion, and actions that permissions blocked are listed.
 */
export function getTaskCompleteMarkdown(parameters: Record<string, unknown> | undefined, toolOutput: string | undefined, review?: TaskCompletionReview): string | undefined {
	if (review?.outcome === 'continue') {
		// The completion reviewer kept the task running, so nothing was completed yet.
		return undefined;
	}
	const blockedActions = review?.blockedActions?.length ? getBlockedActionsMarkdown(review.blockedActions) : undefined;
	// The review repeats the call's summary with the runtime's own list of blocked actions appended,
	// which `blockedActions` lists in the user's language, so it only stands in for a missing summary.
	const summary = getTaskCompleteSummary(parameters, toolOutput) ?? (!blockedActions && review?.summary?.trim() ? review.summary : undefined);
	if (review?.outcome === 'blocked') {
		const details = [review.reason, summary, blockedActions].filter(part => !!part?.trim()).join('\n\n');
		return '\n\n' + (details
			? localize('toolMarkdown.taskBlocked', "**Task blocked:**\n\n{0}", details)
			: localize('toolMarkdown.taskBlockedWithoutDetails', "**Task blocked.**"));
	}
	if (!summary) {
		return undefined;
	}
	return '\n\n' + (blockedActions
		? localize('toolMarkdown.taskCompletedWithBlockedActions', "**Task completed with blocked actions:**\n\n{0}\n\n{1}", summary, blockedActions)
		: localize('toolMarkdown.taskComplete', "**Task completed:**\n\n{0}", summary));
}

/**
 * Formats a HydraFusion phase's completion summary for its phase chat. The runtime reviews
 * a phase's completion only if the phase commits, and the main chat reports that review,
 * so the phase chat doesn't claim the task is complete.
 */
export function getPhaseTaskCompleteMarkdown(parameters: Record<string, unknown> | undefined, toolOutput: string | undefined): string | undefined {
	const summary = getTaskCompleteSummary(parameters, toolOutput);
	return summary ? '\n\n' + localize('toolMarkdown.phaseTaskSummary', "**Summary:**\n\n{0}", summary) : undefined;
}

function getBlockedActionsMarkdown(actions: NonNullable<TaskCompletionReview['blockedActions']>): string {
	const labels = [...new Set(actions.map(action => getBlockedActionLabel(action.permissionKind)))];
	return localize('toolMarkdown.blockedActions', "Blocked actions:\n{0}", labels.map(label => `- ${label}`).join('\n'));
}

function getBlockedActionLabel(permissionKind: string): string {
	switch (permissionKind) {
		case 'shell': return localize('toolMarkdown.blockedAction.shell', "Run a terminal command");
		case 'write': return localize('toolMarkdown.blockedAction.write', "Edit a file");
		case 'read': return localize('toolMarkdown.blockedAction.read', "Read a file");
		case 'url': return localize('toolMarkdown.blockedAction.url', "Fetch a URL");
		case 'mcp': return localize('toolMarkdown.blockedAction.mcp', "Use an MCP tool");
		case 'memory': return localize('toolMarkdown.blockedAction.memory', "Update memory");
		case 'workflow': return localize('toolMarkdown.blockedAction.workflow', "Run a workflow");
		default: return localize('toolMarkdown.blockedAction.tool', "Use a tool");
	}
}

/**
 * Returns true if the tool executes shell commands.
 */
export function isShellTool(toolName: string): boolean {
	return SHELL_TOOL_NAMES.has(toolName);
}

/**
 * Returns true if the tool reads from, writes to, or stops a shell that an
 * earlier shell tool call started.
 */
export function isShellHelperTool(toolName: string): boolean {
	return SHELL_HELPER_TOOL_NAMES.has(toolName);
}

/**
 * Uses the SDK's per-call intention summary, falling back to a shell tool's
 * description argument when no nonblank summary is available.
 */
export function getToolIntention(toolName: string, parameters: Record<string, unknown> | undefined, intentionSummary?: string | null): string | undefined {
	const intention = intentionSummary?.trim();
	if (intention) {
		return intention;
	}
	if (isShellTool(toolName) && typeof parameters?.description === 'string' && parameters.description.length > 0) {
		return parameters.description;
	}
	return undefined;
}

// =============================================================================
// Display helpers
//
// These functions translate Copilot CLI tool names and arguments into
// human-readable display strings. This logic lives here -- in the agent-host
// process -- so the IPC protocol stays agent-agnostic; the renderer never needs
// to know about specific tool names.
// =============================================================================

function truncate(text: string, maxLength: number): string {
	return text.length > maxLength ? text.substring(0, maxLength - 3) + '...' : text;
}

const COPILOT_SDK_TOOL_OUTPUT_BASENAME_RE = /^(?:\d{10,}-copilot-tool-output-(?:[a-z0-9]{6}|\d+-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})|copilot-tool-output-\d{10,}-[a-z0-9]+)\.txt$/i;

/**
 * Matches the temp-file basename layouts the Copilot SDK uses when spilling large tool output to disk.
 * Callers making trust decisions must separately verify the parent directory.
 */
export function isCopilotSdkToolOutputFile(filePath: string): boolean {
	const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
	const fileName = lastSlash >= 0 ? filePath.substring(lastSlash + 1) : filePath;
	return COPILOT_SDK_TOOL_OUTPUT_BASENAME_RE.test(fileName);
}

/**
 * Formats a file path as a markdown link `[](file-uri)` so it renders
 * as a clickable file widget in the chat UI.
 */
function formatPathAsMarkdownLink(path: string | URI): string {
	const uri = typeof path === 'string' ? URI.file(path) : path;
	return `[${escapeMarkdownLinkLabel(basename(uri))}](${uri})`;
}

function formatUrlAsMarkdownLink(url: string): string {
	return new MarkdownString().appendLink(url, truncate(url, 80)).value;
}

/**
 * Wraps a localized message containing a markdown file link into a
 * `StringOrMarkdown` object so the renderer treats it as markdown.
 */
function md(value: string): StringOrMarkdown {
	return { markdown: value };
}

const identityPathResolver: ToolPathResolver = path => path;

export function parseCopilotStreamingToolInput(raw: string): unknown {
	return parsePartialToolInput(raw) ?? raw;
}

/** Preserves built-in labels and uses SDK titles or original MCP names for external tools. */
export function getToolDisplayName(toolName: string, metadata?: Pick<AssistantMessageToolRequest, 'toolTitle' | 'mcpToolName'>): string {
	const serverDisplay = getServerToolDisplay(toolName, undefined)?.displayName;
	if (serverDisplay !== undefined) {
		return serverDisplay;
	}
	switch (toolName) {
		case CopilotToolName.StrReplaceEditor:
		case CopilotToolName.Edit:
		case CopilotToolName.StrReplace:
		case CopilotToolName.Insert: return localize('toolName.edit', "Edit File");
		case CopilotToolName.Create: return localize('toolName.create', "Create File");
		case CopilotToolName.View: return localize('toolName.read', "Read");
		case CopilotToolName.Bash:
		case CopilotToolName.PowerShell: return localize('toolName.shell', "Run Shell Command");
		case CopilotToolName.ReadBash:
		case CopilotToolName.ReadPowerShell: return localize('toolName.readTerminal', "Read Terminal");
		case CopilotToolName.WriteBash: return localize('toolName.writeBash', "Write to Bash");
		case CopilotToolName.WritePowerShell: return localize('toolName.writePowerShell', "Write to PowerShell");
		case CopilotToolName.StopBash:
		case CopilotToolName.StopPowerShell:
		case CopilotToolName.BashShutdown:
		case CopilotToolName.PowerShellShutdown: return localize('toolName.stopShell', "Stop Terminal Session");
		case CopilotToolName.ListBash:
		case CopilotToolName.ListPowerShell: return localize('toolName.listShellSessions', "List Shell Sessions");
		case CopilotToolName.Grep:
		case CopilotToolName.Rg:
		case CopilotToolName.Glob: return localize('toolName.search', "Search");
		case CopilotToolName.SearchCodeSubagent: return localize('toolName.searchCode', "Search Code");
		case CopilotToolName.ApplyPatch: return localize('toolName.applyPatch', "Apply Patch");
		case CopilotToolName.GitApplyPatch: return localize('toolName.patch', "Patch");
		case CopilotToolName.CodeqlChecker: return localize('toolName.codeqlChecker', "CodeQL Security Scan");
		case CopilotToolName.CodeReview: return localize('toolName.codeReview', "Code Review");
		case CopilotToolName.ReplyToComment: return localize('toolName.replyToComment', "Reply to Comment");
		case CopilotToolName.Think: return localize('toolName.think', "Thinking");
		case CopilotToolName.ReportIntent: return localize('toolName.reportIntent', "Report Intent");
		case CopilotToolName.ReportProgress: return localize('toolName.reportProgress', "Progress update");
		case CopilotToolName.WebSearch: return localize('toolName.webSearch', "Web Search");
		case CopilotToolName.WebFetch: return localize('toolName.fetchWebContent', "Fetch Web Content");
		case CopilotToolName.ImageGeneration: return localize('toolName.imageGeneration', "Generate Image");
		case CopilotToolName.UpdateTodo: return localize('toolName.updateTodo', "Update Todo");
		case CopilotToolName.ShowFile: return localize('toolName.showFile', "Show File");
		case CopilotToolName.FetchCopilotCliDocumentation: return localize('toolName.fetchCopilotCliDocumentation', "Fetch Documentation");
		case CopilotToolName.ProposeWork: return localize('toolName.proposeWork', "Propose Work");
		case CopilotToolName.TaskComplete: return localize('toolName.taskComplete', "Task Complete");
		case CopilotToolName.AskUser: return localize('toolName.askUser', "Ask User");
		case CopilotToolName.Skill: return localize('toolName.invokeSkill', "Invoke Skill");
		case CopilotToolName.ReadResource: return localize('toolName.readResource', "Read MCP Resource");
		case CopilotToolName.Task: return localize('toolName.task', "Delegate Task");
		case CopilotToolName.ListAgents: return localize('toolName.listAgents', "List Agents");
		case CopilotToolName.ReadAgent: return localize('toolName.readAgent', "Read Agent");
		case CopilotToolName.ExitPlanMode: return localize('toolName.exitPlanModeFull', "Exit Plan Mode");
		case CopilotToolName.Sql: return localize('toolName.sql', "Execute SQL");
		case CopilotToolName.SessionStoreSql: return localize('toolName.sessionStoreSql', "Search Session History");
		case CopilotToolName.Lsp: return localize('toolName.lsp', "Language Server");
		case CopilotToolName.CreatePullRequest: return localize('toolName.createPullRequest', "Create Pull Request");
		case CopilotToolName.GhAdvisoryDatabase: return localize('toolName.ghAdvisoryDatabase', "Check Dependencies");
		case CopilotToolName.StoreMemory: return localize('toolName.storeMemory', "Save to Copilot Memory");
		case CopilotToolName.VoteMemory: return localize('toolName.voteMemory', "Rate an Existing Memory");
		case CopilotToolName.ParallelValidation: return localize('toolName.parallelValidation', "Validate Changes");
		case CopilotToolName.WriteAgent: return localize('toolName.writeAgent', "Write to Agent");
		case CopilotToolName.McpReload: return localize('toolName.mcpReload', "Reload MCP Config");
		case CopilotToolName.McpValidate: return localize('toolName.mcpValidate', "Validate MCP Config");
		case CopilotToolName.ToolSearchToolRegex: return localize('toolName.toolSearchToolRegex', "Search Tools");
		default: return metadata?.toolTitle?.trim() || metadata?.mcpToolName?.trim() || toolName;
	}
}

export function getInvocationMessage(toolName: string, displayName: string, parameters: Record<string, unknown> | undefined, resolvePath: ToolPathResolver = identityPathResolver, resolveAgentName?: ToolAgentNameResolver, resolveAgentChat?: ToolAgentChatResolver): StringOrMarkdown {
	const serverDisplay = getServerToolDisplay(toolName, parameters)?.invocationMessage;
	if (serverDisplay !== undefined) {
		return serverDisplay;
	}

	if (SHELL_TOOL_NAMES.has(toolName)) {
		const args = parameters as ICopilotShellToolArgs | undefined;
		if (args?.command) {
			const firstLine = args.command.split('\n')[0];
			return md(localize('toolInvoke.shellCmd', "Running {0}", appendEscapedMarkdownInlineCode(truncate(firstLine, 80))));
		}
		return localize('toolInvoke.shell', "Running {0} command", displayName);
	}

	if (WRITE_SHELL_TOOL_NAMES.has(toolName)) {
		const args = parameters as ICopilotShellToolArgs | undefined;
		if (args?.command) {
			const firstLine = args.command.split('\n')[0];
			return md(localize('toolInvoke.writeShellCmd', "Send {0} to shell", appendEscapedMarkdownInlineCode(truncate(firstLine, 80))));
		}
		return localize('toolInvoke.writeShell', "Send input to shell");
	}

	if (READ_SHELL_TOOL_NAMES.has(toolName)) {
		return localize('toolInvoke.readTerminal', "Reading Terminal");
	}

	switch (toolName) {
		case CopilotToolName.ImageGeneration:
			return localize('toolInvoke.imageGeneration', "Generating image");
		case CopilotToolName.View: {
			const args = parameters as ICopilotViewToolArgs | undefined;
			if (typeof args?.path === 'string' && args.path) {
				if (isCopilotSdkToolOutputFile(args.path)) {
					return localize('toolInvoke.viewToolOutput', "Read tool output");
				}
				const link = formatPathAsMarkdownLink(resolvePath(args.path));
				const range = formatViewRange(args.view_range);
				if (range) {
					if (range.endLine === -1) {
						return md(localize('toolInvoke.viewFileFromLine', "Read {0}, line {1} to the end", link, range.startLine));
					}
					if (range.endLine !== range.startLine) {
						return md(localize('toolInvoke.viewFileRange', "Read {0}, lines {1} to {2}", link, range.startLine, range.endLine));
					}
					return md(localize('toolInvoke.viewFileLine', "Read {0}, line {1}", link, range.startLine));
				}
				return md(localize('toolInvoke.viewFile', "Read {0}", link));
			}
			return localize('toolInvoke.view', "Read file");
		}
		case CopilotToolName.Edit:
		case CopilotToolName.StrReplace: {
			const args = parameters as ICopilotFileToolArgs | undefined;
			if (typeof args?.path === 'string' && args.path) {
				return md(localize('toolInvoke.editFile', "Edit {0}", formatPathAsMarkdownLink(resolvePath(args.path))));
			}
			return localize('toolInvoke.edit', "Edit file");
		}
		case CopilotToolName.Insert: {
			const args = parameters as ICopilotFileToolArgs | undefined;
			if (typeof args?.path === 'string' && args.path) {
				return md(localize('toolInvoke.insertFile', "Insert text in {0}", formatPathAsMarkdownLink(resolvePath(args.path))));
			}
			return localize('toolInvoke.insert', "Insert text");
		}
		case CopilotToolName.Create: {
			const args = parameters as ICopilotFileToolArgs | undefined;
			if (typeof args?.path === 'string' && args.path) {
				return md(localize('toolInvoke.createFile', "Create {0}", formatPathAsMarkdownLink(resolvePath(args.path))));
			}
			return localize('toolInvoke.create', "Create file");
		}
		case CopilotToolName.StrReplaceEditor: {
			const command = (parameters as ICopilotStrReplaceEditorToolArgs | undefined)?.command;
			switch (command) {
				case 'view':
					return getInvocationMessage(CopilotToolName.View, displayName, parameters, resolvePath);
				case 'create':
					return getInvocationMessage(CopilotToolName.Create, displayName, parameters, resolvePath);
				case 'insert':
					return getInvocationMessage(CopilotToolName.Insert, displayName, parameters, resolvePath);
				case 'edit':
				case 'str_replace':
				default:
					return getInvocationMessage(CopilotToolName.Edit, displayName, parameters, resolvePath);
			}
		}
		case CopilotToolName.Grep: {
			const args = parameters as ICopilotGrepToolArgs | undefined;
			if (args?.pattern) {
				return md(localize('toolInvoke.grepPattern', "Search for {0}", appendEscapedMarkdownInlineCode(truncate(args.pattern, 80))));
			}
			return localize('toolInvoke.grep', "Search files");
		}
		case CopilotToolName.Rg: {
			const args = parameters as ICopilotRgToolArgs | undefined;
			if (args?.pattern) {
				return md(localize('toolInvoke.grepPattern', "Search for {0}", appendEscapedMarkdownInlineCode(truncate(args.pattern, 80))));
			}
			return localize('toolInvoke.grep', "Search files");
		}
		case CopilotToolName.Glob: {
			const args = parameters as ICopilotGlobToolArgs | undefined;
			if (args?.pattern) {
				return md(localize('toolInvoke.globPattern', "Find files matching {0}", appendEscapedMarkdownInlineCode(truncate(args.pattern, 80))));
			}
			return localize('toolInvoke.glob', "Find files");
		}
		case CopilotToolName.ApplyPatch:
		case CopilotToolName.GitApplyPatch: {
			const files = getEditFilePaths(parameters).map(resolvePath);
			if (files.length === 1) {
				return md(localize('toolInvoke.patchFile', "Edit {0}", formatPathAsMarkdownLink(files[0])));
			}
			if (files.length > 1) {
				return md(localize('toolInvoke.patchFiles', "Edit {0}", files.map(formatPathAsMarkdownLink).join(', ')));
			}
			return localize('toolInvoke.patch', "Edit files");
		}
		case CopilotToolName.Sql: {
			const args = parameters as ICopilotSqlToolArgs | undefined;
			return args?.description || localize('toolInvoke.sql', "Execute SQL query");
		}
		case CopilotToolName.SessionStoreSql:
			return formatToolMessageWithDescription(localize('toolInvoke.sessionHistory', "Searching session history"), parameters?.description);
		case CopilotToolName.StoreMemory:
			return formatToolMessageWithDescription(localize('toolInvoke.storeMemory', "Saving to Copilot Memory"), parameters?.subject);
		case CopilotToolName.VoteMemory:
			return localize('toolInvoke.voteMemory', "Rating an existing memory");
		case CopilotToolName.WebFetch: {
			const args = parameters as ICopilotWebFetchToolArgs | undefined;
			if (args?.url) {
				return md(localize('toolInvoke.webFetch', "Fetching {0}", formatUrlAsMarkdownLink(args.url)));
			}
			return localize('toolInvoke.webFetchGeneric', "Fetching URL");
		}
		case CopilotToolName.ReadResource: {
			const args = parameters as ICopilotReadResourceToolArgs | undefined;
			if (typeof args?.uri === 'string' && args.uri) {
				return md(localize('toolInvoke.readResource', "Reading MCP resource {0}", appendEscapedMarkdownInlineCode(truncate(args.uri, 80))));
			}
			return localize('toolInvoke.readResourceGeneric', "Reading MCP resource");
		}
		case CopilotToolName.WebSearch: {
			const args = parameters as ICopilotLongRunningSearchToolArgs | undefined;
			if (args?.query) {
				return md(localize('toolInvoke.webSearchQuery', "Searching the web for {0}", appendEscapedMarkdownInlineCode(truncate(args.query, 80))));
			}
			return localize('toolInvoke.webSearch', "Searching the web");
		}
		case CopilotToolName.SearchCodeSubagent:
		case CopilotToolName.LexicalCodeSearch: {
			const args = parameters as ICopilotLongRunningSearchToolArgs | undefined;
			if (args?.query) {
				return md(localize('toolInvoke.searchCodeQuery', "Search code for {0}", appendEscapedMarkdownInlineCode(truncate(args.query, 80))));
			}
			return localize('toolInvoke.searchCode', "Search code");
		}
		case CopilotToolName.ExitPlanMode:
			return localize('toolInvoke.exitPlanMode', "Present plan");
		case CopilotToolName.Task:
			return localize('toolInvoke.task', "Delegating task");
		case CopilotToolName.ListAgents:
			return localize('toolInvoke.listAgents', "List agents");
		case CopilotToolName.ReadAgent: {
			const agentLabel = formatAgentLabel(parameters?.agent_id, resolveAgentName, resolveAgentChat);
			if (agentLabel) {
				return md(localize('toolInvoke.readAgent', "Read agent {0}", agentLabel));
			}
			return localize('toolInvoke.readAgentGeneric', "Read agent");
		}
		case CopilotToolName.WriteAgent: {
			const formatAgent = (agentId: unknown) => formatAgentLabel(agentId, resolveAgentName, resolveAgentChat);
			const agent = formatAgent(parameters?.agent_id);
			if (agent) {
				return md(localize('toolInvoke.writeAgent', "Write to agent {0}", agent));
			}
			const agentLabels = Array.isArray(parameters?.agent_ids)
				? parameters.agent_ids.map(formatAgent).filter(label => label !== undefined)
				: [];
			if (agentLabels.length === 1) {
				return md(localize('toolInvoke.writeAgent', "Write to agent {0}", agentLabels[0]));
			}
			if (agentLabels.length > 1) {
				return md(localize('toolInvoke.writeAgents', "Write to agents {0}", agentLabels.join(', ')));
			}
			if (parameters?.scope === 'children') {
				return localize('toolInvoke.writeChildAgents', "Write to child agents");
			}
			if (parameters?.scope === 'siblings') {
				return localize('toolInvoke.writeSiblingAgents', "Write to sibling agents");
			}
			return localize('toolInvoke.writeAgentGeneric', "Write to agent");
		}
		default:
			return displayName;
	}
}

/**
 * Returns the progressively refined message shown while Copilot generates tool input.
 */
export function getStreamingInvocationMessage(toolName: string, displayName: string, parameters: unknown, resolvePath: ToolPathResolver = identityPathResolver, resolveAgentName?: ToolAgentNameResolver, resolveAgentChat?: ToolAgentChatResolver): StringOrMarkdown {
	const objectParameters = parameters !== null && typeof parameters === 'object' && !Array.isArray(parameters)
		? parameters as Record<string, unknown>
		: undefined;
	switch (toolName) {
		case CopilotToolName.Edit:
		case CopilotToolName.StrReplace: {
			const args = objectParameters as ICopilotEditToolArgs | undefined;
			return getStreamingReplaceMessage(args?.path, streamingToolTextLineCount(args?.old_str), streamingToolTextLineCount(args?.new_str), resolvePath);
		}
		case CopilotToolName.Create: {
			const args = objectParameters as ICopilotCreateToolArgs | undefined;
			return getStreamingCreateMessage(args?.path, streamingToolTextLineCount(args?.file_text), resolvePath);
		}
		case CopilotToolName.Insert: {
			const args = objectParameters as ICopilotInsertToolArgs | undefined;
			return getStreamingInsertMessage(args?.path, streamingToolTextLineCount(args?.new_str), resolvePath);
		}
		case CopilotToolName.StrReplaceEditor: {
			const args = objectParameters as ICopilotStrReplaceEditorToolArgs | undefined;
			const command = args?.command;
			switch (command) {
				case 'view':
					return getInvocationMessage(CopilotToolName.View, displayName, objectParameters, resolvePath);
				case 'create':
					return getStreamingCreateMessage(args?.path, streamingToolTextLineCount(args?.file_text), resolvePath);
				case 'insert':
					return getStreamingInsertMessage(args?.path, streamingToolTextLineCount(args?.new_str), resolvePath);
				case 'edit':
				case 'str_replace':
				default:
					return getStreamingReplaceMessage(args?.path, streamingToolTextLineCount(args?.old_str), streamingToolTextLineCount(args?.new_str), resolvePath);
			}
		}
		case CopilotToolName.ApplyPatch:
		case CopilotToolName.GitApplyPatch: {
			const args = objectParameters as ICopilotApplyPatchToolArgs | undefined;
			const patch = typeof parameters === 'string' ? parameters : args?.input ?? args?.patch;
			return getStreamingPatchMessage(getEditFilePaths(parameters), streamingToolTextLineCount(patch), resolvePath);
		}
		default:
			return getInvocationMessage(toolName, displayName, objectParameters, resolvePath, resolveAgentName, resolveAgentChat);
	}
}

export function getSdkImageGenerationMetadata(data: unknown, toolUsage?: unknown): IImageGenerationToolMetadata | undefined {
	const structuredContent = isObject(data) ? (data as Record<string, unknown>)['structuredContent'] : undefined;
	const image = isObject(structuredContent)
		? (structuredContent as Record<string, unknown>)['imageGeneration']
		: undefined;
	const identity = parseImageGenerationToolMetadata({
		requestedModel: isObject(image) ? (image as Record<string, unknown>).requestedModel : undefined,
	})?.requestedModel;
	const reportedModel = isObject(toolUsage) ? (toolUsage as Record<string, unknown>).model : undefined;
	const requestedModel = typeof reportedModel === 'string' && reportedModel.trim()
		? identity?.id === reportedModel ? identity : { id: reportedModel }
		: identity;
	// Only the runtime-owned completion field may supply billing, never result JSON.
	return parseImageGenerationToolMetadata({ requestedModel, usage: toolUsage });
}

export function getPastTenseMessage(toolName: string, displayName: string, parameters: Record<string, unknown> | undefined, success: boolean, resultText?: string, resolvePath: ToolPathResolver = identityPathResolver, resolveAgentName?: ToolAgentNameResolver, imageGeneration?: IImageGenerationToolMetadata, resolveAgentChat?: ToolAgentChatResolver): StringOrMarkdown {
	if (!success) {
		return localize('toolComplete.failed', "\"{0}\" failed", displayName);
	}

	const serverDisplay = getServerToolDisplay(toolName, parameters, { text: resultText, success })?.pastTenseMessage;
	if (serverDisplay !== undefined) {
		return serverDisplay;
	}

	if (SHELL_TOOL_NAMES.has(toolName)) {
		const args = parameters as ICopilotShellToolArgs | undefined;
		if (args?.command) {
			const firstLine = args.command.split('\n')[0];
			return md(localize('toolComplete.shellCmd', "Ran {0}", appendEscapedMarkdownInlineCode(truncate(firstLine, 80))));
		}
		return localize('toolComplete.shell', "Ran {0} command", displayName);
	}

	if (READ_SHELL_TOOL_NAMES.has(toolName)) {
		return localize('toolComplete.readTerminal', "Read Terminal");
	}

	switch (toolName) {
		case CopilotToolName.ImageGeneration:
			return imageGeneration
				? localize('toolComplete.imageGenerationModel', "Generated image with {0}", imageGeneration.requestedModel.name ?? imageGeneration.requestedModel.id)
				: localize('toolComplete.imageGeneration', "Generated image");
		case CopilotToolName.WebFetch: {
			const args = parameters as ICopilotWebFetchToolArgs | undefined;
			if (args?.url) {
				return md(localize('toolComplete.webFetch', "Fetched {0}", formatUrlAsMarkdownLink(args.url)));
			}
			return localize('toolComplete.webFetchGeneric', "Fetched URL");
		}
		case CopilotToolName.ReadResource: {
			const args = parameters as ICopilotReadResourceToolArgs | undefined;
			if (typeof args?.uri === 'string' && args.uri) {
				return md(localize('toolComplete.readResource', "Read MCP resource {0}", appendEscapedMarkdownInlineCode(truncate(args.uri, 80))));
			}
			return localize('toolComplete.readResourceGeneric', "Read MCP resource");
		}
		case CopilotToolName.WebSearch: {
			const args = parameters as ICopilotLongRunningSearchToolArgs | undefined;
			if (args?.query) {
				return md(localize('toolComplete.webSearchQuery', "Searched the web for {0}", appendEscapedMarkdownInlineCode(truncate(args.query, 80))));
			}
			return localize('toolComplete.webSearch', "Searched the web");
		}
		case CopilotToolName.SessionStoreSql:
			return formatToolMessageWithDescription(localize('toolComplete.sessionHistory', "Searched session history"), parameters?.description);
		case CopilotToolName.StoreMemory:
			return formatToolMessageWithDescription(localize('toolComplete.storeMemory', "Saved to Copilot Memory"), parameters?.subject);
		case CopilotToolName.VoteMemory:
			return localize('toolComplete.voteMemory', "Rated an existing memory");
		case CopilotToolName.Task:
			return localize('toolComplete.task', "Delegated task");
		default:
			return getInvocationMessage(toolName, displayName, parameters, resolvePath, resolveAgentName, resolveAgentChat);
	}
}

// =============================================================================
// Skill event synthesis
//
// The Copilot SDK emits a `skill` tool call (which we hide) and, separately, a
// `skill.invoked` lifecycle event with the resolved skill origin. We turn
// the latter into a synthesized tool-start/complete pair so clients can render
// a readable resource link to the skill the agent loaded -- matching the
// existing `view`-tool display style. Live and replay paths share this helper
// so they stay in lock-step (see also the mirrored-pair gotcha for tool-call
// display in this file).
// =============================================================================

/**
 * Builds a stable synthetic tool call id for a `skill.invoked` event so
 * reconnect/replay produces the same id as the original live emit. The id
 * is used unencoded as a path segment (e.g. by `ChatResponseResource.createUri`),
 * so it must not contain characters like `/` -- we hash any fallback values
 * that could carry filesystem paths or arbitrary text.
 */
export function getSkillSyntheticToolCallId(eventId: string | undefined, data: SkillInvokedData): string {
	if (eventId) {
		return `synth-skill-${eventId}`;
	}
	return `synth-skill-${hash(data.path || data.name).toString(16)}`;
}

/**
 * Synthesized data for a `skill.invoked` tool call. Used by both the live
 * session handler and the history-replay mapper so the two paths render
 * identically. Callers wrap this into protocol actions or {@link Turn}
 * data; this helper avoids any agent-protocol coupling.
 */
export interface ISynthesizedSkillToolCall {
	readonly toolCallId: string;
	readonly toolName: string;
	readonly displayName: string;
	readonly invocationMessage: StringOrMarkdown;
	readonly pastTenseMessage: StringOrMarkdown;
	readonly toolInput: string;
}

/** Resolves a runtime skill identity to its published display name and readable host URI. */
export type SkillToolCallResolver = (name: string, origin: McpSkillOrigin | undefined) => { readonly name: string; readonly uri?: string } | undefined;

/**
 * Synthesizes the data for a `skill.invoked` tool call (a tool-start /
 * tool-complete pair). Returns the constituent fields without coupling to
 * any specific event or action shape — callers compose them into protocol
 * actions or {@link Turn} entries as needed.
 */
export function synthesizeSkillToolCall(
	data: SkillInvokedData,
	eventId: string | undefined,
	resolveSkill?: SkillToolCallResolver,
): ISynthesizedSkillToolCall {
	const toolCallId = getSkillSyntheticToolCallId(eventId, data);
	const displayName = localize('toolName.skill', "Read Skill");
	const origin = data.mcpOrigin;
	const originRecord = typeof origin === 'object' && origin !== null && !Array.isArray(origin) ? origin : undefined;
	const originServer = originRecord?.['serverName'];
	const originResource = originRecord?.['uri'];
	const mcpOrigin = typeof originServer === 'string' && originServer && typeof originResource === 'string' && originResource
		? { serverName: originServer, uri: originResource } : undefined;
	const skill = resolveSkill?.(data.name, mcpOrigin);
	const isMcpSkill = !!skill || data.source === 'mcp' || !!mcpOrigin || data.name.startsWith('mcp1:');
	const originUri = mcpOrigin ? URI.parse(mcpOrigin.uri) : undefined;
	const name = skill?.name ?? (mcpOrigin && originUri
		? getMcpSkillName(mcpOrigin.serverName, basename(dirname(originUri)) || originUri.authority)
		: isMcpSkill ? undefined : data.name);
	const fileUri = !isMcpSkill && data.source !== 'sdk' && data.path?.trim() ? URI.file(data.path) : undefined;
	const uri = skill?.uri ?? (fileUri?.path !== '/' ? fileUri?.toString() : undefined);
	const skillLabel = name ? (uri ? `[${escapeMarkdownLinkLabel(name)}](${uri})` : escapeMarkdownSyntaxTokens(name)) : undefined;
	const invocationMessage = md(skillLabel ? localize('toolInvoke.skill', "Read skill {0}", skillLabel) : localize('toolInvoke.skillGeneric', "Read skill"));
	return {
		toolCallId,
		toolName: CopilotToolName.Skill,
		displayName,
		invocationMessage,
		pastTenseMessage: invocationMessage,
		toolInput: JSON.stringify({ skill: data.name }),
	};
}

/** Preserves structured arguments for clients; interactive shell writes retain plain command input. */
export function getToolInputString(toolName: string, parameters: Record<string, unknown> | undefined, rawArguments: string | undefined): string | undefined {
	if (!parameters && !rawArguments) {
		return undefined;
	}

	if (WRITE_SHELL_TOOL_NAMES.has(toolName)) {
		const args = parameters as ICopilotShellToolArgs | undefined;
		// Custom tool overrides may wrap the args: { kind: 'custom-tool', args: { command: '...' } }
		const command = args?.command ?? (args as Record<string, unknown> | undefined)?.args;
		if (typeof command === 'string') {
			return command;
		}
		if (typeof command === 'object' && command !== null && hasKey(command, { command: true })) {
			return (command as ICopilotShellToolArgs).command;
		}
		return rawArguments;
	}

	return parameters ? tryStringify(parameters, 2) ?? rawArguments : rawArguments;
}

/**
 * Returns a rendering hint for the given tool.
 */
export function getToolKind(toolName: string, parameters?: Record<string, unknown>): ToolKind | undefined {
	if (SHELL_TOOL_NAMES.has(toolName)) {
		return 'terminal';
	}
	if (SUBAGENT_TOOL_NAMES.has(toolName)) {
		return 'subagent';
	}
	if (SEARCH_TOOL_NAMES.has(toolName)) {
		return 'search';
	}
	if (toolName === CopilotToolName.View
		|| (toolName === CopilotToolName.StrReplaceEditor && parameters?.['command'] === 'view')) {
		return 'read';
	}
	return undefined;
}

/**
 * Extracts subagent metadata (agent name, description) from the parsed
 * arguments of a Copilot SDK subagent tool call. The Copilot `task` tool
 * uses `agent_type` (snake_case), which this normalizes into the generic
 * `subagentAgentName` / `subagentDescription` shape used by the rest of the
 * agent host code.
 *
 * Only call this for tools where {@link getToolKind} returned `'subagent'`.
 */
export function getSubagentMetadata(parameters: unknown): { agentName?: string; description?: string } {
	if (!isObject(parameters)) {
		return {};
	}
	const metadata = parameters as Record<string, unknown>;
	const agentName = typeof metadata.agent_type === 'string' && metadata.agent_type.length > 0
		? metadata.agent_type
		: undefined;
	const description = typeof metadata.description === 'string' && metadata.description.length > 0
		? metadata.description
		: undefined;
	return { agentName, description };
}

/**
 * Returns the shell language identifier for syntax highlighting.
 * Used when creating terminal tool-specific data for the renderer.
 */
export function getShellLanguage(toolName: string): string {
	switch (toolName) {
		case CopilotToolName.PowerShell:
		case CopilotToolName.WritePowerShell:
		case CopilotToolName.ReadPowerShell: return 'powershell';
		default: return 'shellscript';
	}
}

// =============================================================================
// Permission display
//
// Derives display fields from SDK permission requests for the tool
// confirmation UI. Colocated with the tool-start display helpers above so
// that formatting utilities (formatPathAsMarkdownLink, md, etc.) are shared.
// =============================================================================

export function tryStringify(value: unknown, space?: number): string | undefined {
	try {
		return JSON.stringify(value, null, space);
	} catch {
		return undefined;
	}
}

/** Safely extract a string value from an SDK field that may be `unknown` at runtime. */
function str(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

/**
 * True when a request came from the runtime's unauthorized-path gate.
 *
 * That gate runs ahead of the per-kind gates and fires only for paths outside
 * the allowed directories, so it *is* the out-of-workspace case by
 * construction. It is not a distinct request kind: it reuses the access kind
 * (`read`/`write`/`shell`) and carries `paths` instead of the per-kind `path`,
 * which the SDK's `PermissionRequestRead` type does not model — hence the
 * structural check.
 */
function isUnauthorizedPathGateRequest(request: PermissionRequest): boolean {
	return isObject(request) && Array.isArray((request as { paths?: unknown }).paths);
}

/** Offers Session access by default, with eligible Workspace and User scopes in the dropdown. */
export function getSandboxPathGrantConfirmation(grant: ISandboxPathGrant, display?: { readonly path: ISessionPathDisplay; readonly deniedPath?: ISessionPathDisplay }, workspaceScopeAvailable = false): Pick<ToolCallPendingConfirmationState, 'confirmationTitle' | 'invocationMessage' | 'options'> {
	const path = sandboxGrantPathLabel(grant.path, display?.path);
	const description = display?.path.isCurrentSession
		? grant.removedReadonlyPaths?.length
			? localize('copilot.permission.grant.session.upgrade', "Allow reading and writing {0} instead of read-only access.", path)
			: grant.access === 'read'
				? localize('copilot.permission.grant.session.read', "Allow reading {0}.", path)
				: localize('copilot.permission.grant.session.write', "Allow reading and writing {0}.", path)
		: display?.path.sessionTitle && display.path.relativePath !== undefined
			? grant.removedReadonlyPaths?.length
				? localize('copilot.permission.grant.namedSession.upgrade', "Allow reading and writing {0} instead of read-only access and retry inside the sandbox.", path)
				: grant.access === 'read'
					? localize('copilot.permission.grant.namedSession.read', "Allow reading {0} and retry inside the sandbox.", path)
					: localize('copilot.permission.grant.namedSession.write', "Allow reading and writing {0} and retry inside the sandbox.", path)
			: grant.removedReadonlyPaths?.length
				? localize('copilot.permission.grant.upgrade', "Change access to {0} from read-only to read/write and retry inside the sandbox.", path)
				: grant.access === 'read'
					? localize('copilot.permission.grant.read', "Allow read access to {0} and retry inside the sandbox.", path)
					: localize('copilot.permission.grant.write', "Allow read/write access to {0} and retry inside the sandbox.", path);
	const denied = grant.deniedPath
		? localize('copilot.permission.grant.denied', "The blocked path was {0}. Access will cover {1}, including its contents if it is a folder.", sandboxGrantPathLabel(grant.deniedPath, display?.deniedPath), appendEscapedMarkdownInlineCode(grant.path))
		: '';
	return {
		confirmationTitle: localize('copilot.permission.grant.title', "Allow sandbox path access and retry?"),
		invocationMessage: md([description, denied].filter(Boolean).join('\n\n')),
		options: [
			{ id: SAVE_SESSION_SANDBOX_PATH, label: localize('copilot.permission.grant.session', "Allow for This Session"), kind: ConfirmationOptionKind.Approve, group: 1 },
			...(workspaceScopeAvailable ? [{ id: SAVE_WORKSPACE_SANDBOX_PATH, label: localize('copilot.permission.grant.workspace', "Allow for This Workspace"), kind: ConfirmationOptionKind.Approve, group: 1 }] : []),
			{ id: SAVE_SANDBOX_PATH, label: localize('copilot.permission.grant.save', "Allow for This User"), kind: ConfirmationOptionKind.Approve, group: 1 },
			{ id: 'skip', label: localize('copilot.permission.grant.skip', "Skip"), kind: ConfirmationOptionKind.Deny, group: 2 },
		],
	};
}

function sandboxGrantPathLabel(path: string, display: ISessionPathDisplay | undefined): string {
	if (display?.isCurrentSession) {
		return display.relativePath
			? localize('copilot.permission.grant.session.path', "{0} from this session", appendEscapedMarkdownInlineCode(display.relativePath))
			: localize('copilot.permission.grant.session.root', "files from this session");
	}
	if (display?.sessionTitle && display.relativePath !== undefined) {
		const title = escapeUntrustedMarkdown(display.sessionTitle);
		const session = display.relationship === 'parent'
			? localize('copilot.permission.grant.parentSession', "parent session \"{0}\"", title)
			: display.relationship === 'child'
				? display.parentSessionTitle
					? localize('copilot.permission.grant.otherChildSession', "child session \"{0}\" of session \"{1}\"", title, escapeUntrustedMarkdown(display.parentSessionTitle))
					: localize('copilot.permission.grant.childSession', "child session \"{0}\"", title)
				: localize('copilot.permission.grant.namedSession', "session \"{0}\"", title);
		return display.relativePath
			? localize('copilot.permission.grant.namedSession.path', "{0} from {1}", appendEscapedMarkdownInlineCode(display.relativePath), session)
			: localize('copilot.permission.grant.namedSession.root', "files from {0}", session);
	}
	return appendEscapedMarkdownInlineCode(display?.label ?? path);
}

/** Claims an outside-workspace location only when the permission gate or known roots establish it. */
function readConfirmationTitle(request: PermissionRequest, path: string | undefined, workspaceRoots: readonly URI[], requestSandboxBypass: boolean | undefined, resolvePath: (path: string) => URI): string {
	if (requestSandboxBypass) {
		return localize('copilot.permission.read.bypass.title', "Read file outside the sandbox?");
	}
	const outsideWorkspace = isUnauthorizedPathGateRequest(request)
		|| (path !== undefined
			&& isAbsolute(path)
			&& workspaceRoots.length > 0
			&& !workspaceRoots.some(root => extUriBiasedIgnorePathCase.isEqualOrParent(resolvePath(path), root)));
	return outsideWorkspace
		? localize('copilot.permission.read.title', "Allow reading file outside of workspace?")
		: localize('copilot.permission.read.generic.title', "Allow reading file?");
}

/** Maps the SDK's permission kinds into host-owned categories. */
function toAgentPermissionKind(kind: PermissionRequest['kind']): AgentPermissionKind {
	switch (kind) {
		case 'shell': return AgentPermissionKind.Shell;
		case 'write': return AgentPermissionKind.Write;
		case 'mcp': return AgentPermissionKind.Mcp;
		case 'read': return AgentPermissionKind.Read;
		case 'url': return AgentPermissionKind.Url;
		case 'custom-tool': return AgentPermissionKind.CustomTool;
		case 'hook': return AgentPermissionKind.Hook;
		case 'memory': return AgentPermissionKind.Memory;
		case 'workflow': return AgentPermissionKind.Workflow;
		case 'extension-management': return AgentPermissionKind.ExtensionManagement;
		case 'extension-launch': return AgentPermissionKind.ExtensionLaunch;
		case 'extension-env-access': return AgentPermissionKind.ExtensionEnvAccess;
		default: return assertNever(kind);
	}
}

/**
 * Names a shell command's model-authored intention in its confirmation title,
 * e.g. "Run in terminal: List project files", so the request can be understood
 * without reading the command. The intention is escaped to render literally.
 */
function getShellIntentionConfirmationTitle(intention: string | undefined, requestSandboxBypass: boolean | undefined, requestSandboxPermissive: boolean): StringOrMarkdown | undefined {
	const text = intention?.replace(/\s+/g, ' ').trim();
	if (!text) {
		return undefined;
	}
	const escaped = escapeMarkdownSyntaxTokens(escapeIcons(text));
	return md(requestSandboxPermissive
		? localize('copilot.permission.shell.permissive.intentionTitle', "Retry by allowing filesystem access inside the sandbox: {0}", escaped)
		: requestSandboxBypass
			? localize('copilot.permission.shell.bypass.intentionTitle', "Run in terminal outside the sandbox: {0}", escaped)
			: localize('copilot.permission.shell.intentionTitle', "Run in terminal: {0}", escaped));
}

/**
 * Derives display fields from a permission request for the tool confirmation UI.
 *
 * `additionalDirectories` carries the peer roots of a multi-root session, so a
 * read under any root is recognized as inside the workspace.
 * Hook requests show the hook's reason and gated tool input while retaining their permission kind.
 */
export function getPermissionDisplay(request: PermissionRequest, workingDirectory?: URI, isNewFile?: boolean, additionalDirectories?: readonly URI[], shellToolParameters?: Record<string, unknown>, resolvePath: (path: string) => URI = URI.file): {
	confirmationTitle: StringOrMarkdown;
	invocationMessage: StringOrMarkdown;
	toolInput?: string;
	/** Normalized permission kind for auto-approval routing. */
	permissionKind: AgentPermissionKind;
	/** File path extracted from the request. */
	permissionPath?: string;
	/** Normalized URL extracted from the request. */
	permissionUrl?: string;
	/** Raw MCP server name extracted from the request. */
	mcpServerName?: string;
	shellCommand?: string;
} {
	const path = request.kind === 'read' ? str(request.path) : request.kind === 'write' ? str(request.fileName) : undefined;
	const fullCommandText = request.kind === 'shell' ? str(request.fullCommandText) : undefined;
	const intention = request.kind === 'shell' || request.kind === 'write' || request.kind === 'read' || request.kind === 'url'
		? str(request.intention)
		: undefined;
	const serverName = request.kind === 'mcp' ? str(request.serverName) : undefined;
	const toolName = request.kind === 'mcp' || request.kind === 'custom-tool' || request.kind === 'hook'
		? str(request.toolName)
		: undefined;
	const requestSandboxBypass = request.kind === 'shell' || request.kind === 'write' || request.kind === 'read' || request.kind === 'url'
		? request.requestSandboxBypass
		: undefined;
	const requestSandboxPermissive = request.kind === 'shell' && requestSandboxBypass === true
		? request.requestSandboxPermissive === true
		: false;

	const shellConfirmationTitle = requestSandboxPermissive
		? localize('copilot.permission.shell.permissive.title', "Retry by allowing filesystem access inside the sandbox?")
		: requestSandboxBypass
			? localize('copilot.permission.shell.bypass.title', "Run in terminal outside the sandbox?")
			: localize('copilot.permission.shell.title', "Run in terminal?");

	switch (request.kind) {
		case 'shell': {
			// Strip a redundant `cd <workingDirectory> && …` prefix so the
			// confirmation dialog shows the simplified command.
			const shellParams: Record<string, unknown> | undefined = fullCommandText ? { ...shellToolParameters, command: fullCommandText } : undefined;
			if (shellParams && typeof shellParams.description !== 'string' && intention) {
				shellParams.description = intention;
			}
			stripRedundantCdPrefix(CopilotToolName.Bash, shellParams, workingDirectory);
			const cleanedCommand = typeof shellParams?.command === 'string' ? shellParams.command : fullCommandText;
			return {
				confirmationTitle: getShellIntentionConfirmationTitle(intention, requestSandboxBypass, requestSandboxPermissive) ?? shellConfirmationTitle,
				invocationMessage: intention ?? getInvocationMessage(CopilotToolName.Bash, getToolDisplayName(CopilotToolName.Bash), cleanedCommand ? { command: cleanedCommand } : undefined),
				toolInput: getToolInputString(CopilotToolName.Bash, shellParams, undefined),
				shellCommand: cleanedCommand,
				permissionKind: AgentPermissionKind.Shell,
				permissionPath: path,
			};
		}
		case 'custom-tool': {
			// Custom tool overrides (e.g. our shell tool). Extract the actual
			// tool args from the SDK's wrapper envelope.
			const args = isObject(request.args) ? request.args as Record<string, unknown> : undefined;
			const sdkToolName = str(request.toolName);
			if (args && sdkToolName && isShellTool(sdkToolName) && typeof args.command === 'string') {
				stripRedundantCdPrefix(sdkToolName, args, workingDirectory);
				const command = args.command as string;
				return {
					confirmationTitle: shellConfirmationTitle,
					invocationMessage: getInvocationMessage(sdkToolName, getToolDisplayName(sdkToolName), { command }),
					toolInput: getToolInputString(sdkToolName, args, undefined),
					shellCommand: command,
					permissionKind: AgentPermissionKind.Shell,
					permissionPath: path,
				};
			}
			const serverDisplay = sdkToolName ? getServerToolDisplay(sdkToolName, args) : undefined;
			return {
				confirmationTitle: serverDisplay?.confirmationTitle ?? localize('copilot.permission.default.title', "Allow tool call?"),
				invocationMessage: serverDisplay?.confirmationMessage ?? md(localize('copilot.permission.default.message', "Allow the model to call {0}?", appendEscapedMarkdownInlineCode(toolName ?? request.kind))),
				toolInput: serverDisplay?.hideConfirmationInput ? undefined : args ? tryStringify(args) : tryStringify(request),
				permissionKind: toAgentPermissionKind(request.kind),
				permissionPath: path,
			};
		}
		case 'hook': {
			const args = typeof request.toolArgs === 'object' && request.toolArgs !== null && !Array.isArray(request.toolArgs)
				? { ...request.toolArgs } : undefined;
			const shellToolName = toolName && isShellTool(toolName) ? toolName : undefined;
			if (shellToolName) {
				stripRedundantCdPrefix(shellToolName, args, workingDirectory);
			}
			return {
				confirmationTitle: shellToolName ? shellConfirmationTitle : localize('copilot.permission.hook.title', "Allow tool call: {0}?", toolName ?? request.kind),
				invocationMessage: str(request.hookMessage)?.trim() || (shellToolName
					? getInvocationMessage(shellToolName, getToolDisplayName(shellToolName), typeof args?.command === 'string' ? args : undefined)
					: md(localize('copilot.permission.default.message', "Allow the model to call {0}?", appendEscapedMarkdownInlineCode(toolName ?? request.kind)))),
				toolInput: tryStringify(args ?? request.toolArgs, 2),
				permissionKind: AgentPermissionKind.Hook,
				shellCommand: shellToolName ? str(args?.command) : undefined,
			};
		}
		case 'write': {
			const toolName = isNewFile ? CopilotToolName.Create : CopilotToolName.Edit;
			return {
				confirmationTitle: isNewFile
					? localize('copilot.permission.create.title', "Create file?")
					: localize('copilot.permission.write.title', "Write file?"),
				invocationMessage: getInvocationMessage(toolName, getToolDisplayName(toolName), path ? { path } : undefined, resolvePath),
				toolInput: tryStringify(path ? { path } : request) ?? undefined,
				permissionKind: AgentPermissionKind.Write,
				permissionPath: path,
			};
		}
		case 'mcp': {
			const title = request.toolTitle?.trim() || toolName || localize('copilot.permission.mcp.defaultTool', "MCP Tool");
			const serverLabel = request.serverDisplayName?.trim() || serverName;
			return {
				confirmationTitle: serverLabel
					? localize('copilot.permission.mcp.title', "Allow tool from {0}?", serverLabel)
					: localize('copilot.permission.default.title', "Allow tool call?"),
				invocationMessage: serverLabel ? localize('copilot.permission.mcp.invocation', "{0}: {1}", serverLabel, title) : title,
				toolInput: tryStringify({ serverName, toolName }) ?? undefined,
				permissionKind: AgentPermissionKind.Mcp,
				permissionPath: path,
				mcpServerName: serverName,
			};
		}
		case 'read':
			return {
				confirmationTitle: readConfirmationTitle(request, path, workingDirectory ? [workingDirectory, ...(additionalDirectories ?? [])] : [], requestSandboxBypass, resolvePath),
				invocationMessage: getInvocationMessage(CopilotToolName.View, getToolDisplayName(CopilotToolName.View), path ? { path } : undefined, resolvePath),
				permissionKind: AgentPermissionKind.Read,
				permissionPath: path,
			};
		case 'url': {
			const url = str(request.url);
			// Parse through URL for punycode escaping, but preserve the raw value if parsing fails.
			const normalizedUrl = url ? (URL.canParse(url) ? new URL(url).href : url) : undefined;
			return {
				confirmationTitle: localize('copilot.permission.url.title', "Fetch URL?"),
				invocationMessage: md(localize('copilot.permission.url.message', "Allow fetching web content?")),
				toolInput: normalizedUrl ? JSON.stringify({ url: normalizedUrl }) : undefined,
				permissionKind: AgentPermissionKind.Url,
				permissionUrl: normalizedUrl,
			};
		}
		default:
			return {
				confirmationTitle: localize('copilot.permission.default.title', "Allow tool call?"),
				invocationMessage: md(localize('copilot.permission.default.message', "Allow the model to call {0}?", appendEscapedMarkdownInlineCode(toolName ?? request.kind))),
				toolInput: tryStringify(request) ?? undefined,
				permissionKind: toAgentPermissionKind(request.kind),
				permissionPath: path,
			};
	}
}
