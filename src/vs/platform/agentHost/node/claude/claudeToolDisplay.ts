/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { BUILTIN_TOOL_NAMES } from '@anthropic-ai/claude-agent-sdk';
import { localize } from '../../../../nls.js';
import { appendEscapedMarkdownInlineCode, escapeMarkdownLinkLabel } from '../../../../base/common/htmlContent.js';
import { basename } from '../../../../base/common/resources.js';
import { truncate } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { AgentPermissionKind } from '../../common/agent.js';
import { getStreamingCreateMessage, getStreamingEditMessage, getStreamingReplaceMessage, streamingToolTextLineCount } from '../../common/streamingToolCallDisplay.js';
import { toToolCallMeta, type IToolCallMeta, type ToolKind } from '../../common/meta/agentToolCallMeta.js';
import type { StringOrMarkdown } from '../../common/state/protocol/state.js';
import { getServerToolDisplay } from '../shared/serverToolGroups.js';

/**
 * Phase 7 S4 — pure tool-name → display/permission helpers for Claude.
 *
 * Mirrors the shape of [copilotToolDisplay.ts](../copilot/copilotToolDisplay.ts)
 * but is keyed off the SDK's built-in tool list. The mapping table lives
 * here (and is snapshot-tested in
 * [claudeToolDisplay.test.ts](../../test/node/claudeToolDisplay.test.ts))
 * so renames of either the SDK tool names or the host's `permissionKind`
 * enum flow through compile-checks and the snapshot diff.
 *
 * No I/O, no DI; safe to import from any layer of `agentHost`.
 */

/**
 * Phase 8.5 — rendering hint for the workbench. Drives terminal /
 * search / subagent renderers (the workbench picks a renderer off
 * `_meta.toolKind`; unknown values fall through to the generic tool
 * renderer). Mirror of
 * [`copilotToolDisplay.getToolKind`](../copilot/copilotToolDisplay.ts).
 */
export type ClaudeToolKind = ToolKind;

/**
 * Which field on the SDK's `tool_input` carries the path/url surfaced
 * to the user (and tracked by Phase 8 for file-edit tools). One field
 * per tool — tools without a path-bearing field omit this.
 */
type ClaudeToolPathField = 'file_path' | 'notebook_path' | 'path' | 'url';

/**
 * Single source-of-truth row for one of Claude's built-in tools. Every
 * structural fact the host needs about the tool sits in this row; the
 * exported helpers below are one-liners over the table. Adding a new
 * SDK tool means adding one row and one `displayName` arm. The
 * snapshot test in [claudeToolDisplay.test.ts](../../test/node/claudeToolDisplay.test.ts)
 * fails until both this map and the snapshot are updated together.
 *
 * `displayName` is intentionally NOT on the row — it is user-facing
 * and must be `localize()`-d, which we cannot do at module-init time
 * without freezing the bundle's locale. Lookup lives in
 * {@link getClaudeToolDisplayName}.
 */
interface ClaudeToolRow {
	readonly permissionKind: AgentPermissionKind;
	/** Field on `tool_input` carrying the path/url for this tool, if any. */
	readonly pathField?: ClaudeToolPathField;
	/** True for tools whose execution writes to disk and is tracked by `FileEditTracker` (Phase 8). */
	readonly isFileEdit?: true;
	/**
	 * True for tools the SDK never auto-approves under any
	 * `permissionMode` (so they always reach `canUseTool`). Drives
	 * {@link INTERACTIVE_CLAUDE_TOOLS}.
	 */
	readonly interactive?: true;
	/**
	 * Phase 8.5 — rendering hint for the workbench. Omit for tools that
	 * use the generic renderer without specialized streaming behavior.
	 */
	readonly toolKind?: ClaudeToolKind;
}

const TOOL_ROWS: { readonly [toolName: string]: ClaudeToolRow } = {
	// Shell tools — no `language` is carried. The SDK calls its generic
	// command tool `Bash`, but the command may invoke bash, pwsh, or any
	// other executable, so claiming a specific dialect would be misleading.
	Bash: { permissionKind: AgentPermissionKind.Shell, toolKind: 'terminal' },
	BashOutput: { permissionKind: AgentPermissionKind.Shell, toolKind: 'terminal' },
	KillBash: { permissionKind: AgentPermissionKind.Shell, toolKind: 'terminal' },

	// read tools
	Read: { permissionKind: AgentPermissionKind.Read, pathField: 'file_path', toolKind: 'read' },
	Glob: { permissionKind: AgentPermissionKind.Read, pathField: 'path', toolKind: 'search' },
	Grep: { permissionKind: AgentPermissionKind.Read, pathField: 'path', toolKind: 'search' },
	LS: { permissionKind: AgentPermissionKind.Read, pathField: 'path' },
	NotebookRead: { permissionKind: AgentPermissionKind.Read, pathField: 'notebook_path', toolKind: 'read' },

	// write tools
	Write: { permissionKind: AgentPermissionKind.Write, pathField: 'file_path', isFileEdit: true },
	Edit: { permissionKind: AgentPermissionKind.Write, pathField: 'file_path', isFileEdit: true },
	MultiEdit: { permissionKind: AgentPermissionKind.Write, pathField: 'file_path', isFileEdit: true },
	NotebookEdit: { permissionKind: AgentPermissionKind.Write, pathField: 'notebook_path', isFileEdit: true },
	TodoWrite: { permissionKind: AgentPermissionKind.Write },

	// network tools
	WebFetch: { permissionKind: AgentPermissionKind.Url, pathField: 'url' },
	WebSearch: { permissionKind: AgentPermissionKind.CustomTool },

	// host-routed / custom
	Task: { permissionKind: AgentPermissionKind.CustomTool, toolKind: 'subagent' },
	Agent: { permissionKind: AgentPermissionKind.CustomTool, toolKind: 'subagent' },
	ExitPlanMode: { permissionKind: AgentPermissionKind.CustomTool, interactive: true },
	AskUserQuestion: { permissionKind: AgentPermissionKind.CustomTool, interactive: true },

	// skill + task-list family — host-routed custom tools that render in the
	// generic tool renderer (no `toolKind`) but carry rich invocation /
	// past-tense messages so their collapsed row is self-explanatory.
	Skill: { permissionKind: AgentPermissionKind.Skill },
	TaskCreate: { permissionKind: AgentPermissionKind.CustomTool },
	TaskUpdate: { permissionKind: AgentPermissionKind.CustomTool },
	TaskList: { permissionKind: AgentPermissionKind.CustomTool },
	TaskGet: { permissionKind: AgentPermissionKind.CustomTool },
};

const MCP_TOOL_PREFIX = 'mcp__';

/** Every built-in tool the bundled SDK declares, so an SDK update that adds one fails to compile until it is listed. */
const claudeSdkBuiltinTools = {
	Agent: true, Artifact: true, AskUserQuestion: true, Bash: true, ClaudeDesign: true, CronCreate: true, CronDelete: true, CronList: true,
	Edit: true, EndConversation: true, EnterPlanMode: true, EnterWorktree: true, ExitPlanMode: true, ExitWorktree: true, Glob: true, Grep: true,
	ListAgents: true, ListMcpResourcesTool: true, LSP: true, Monitor: true, NotebookEdit: true, OfferChromeSetup: true, PowerShell: true,
	Projects: true, propose_skills: true, ProposeGoal: true, PushNotification: true, Read: true, ReadMcpResourceDirTool: true,
	ReadMcpResourceTool: true, ReadNotifications: true, RemoteTrigger: true, ReportFindings: true, ScheduleWakeup: true, SendFeedback: true,
	SendMessage: true, SendUserFile: true, SendUserMessage: true, ShareOnboardingGuide: true, ShowOnboardingRolePicker: true, Skill: true,
	SubagentHandback: true, TaskCreate: true, TaskGet: true, TaskList: true, TaskStop: true, TaskUpdate: true, TodoWrite: true, ToolSearch: true,
	WaitForMcpServers: true, WebFetch: true, WebSearch: true, Workflow: true, Write: true,
} satisfies Record<typeof BUILTIN_TOOL_NAMES[number], true>;

/** Names of the SDK's built-in tools, including ones older SDKs used that restored sessions can still contain. */
export const CLAUDE_BUILTIN_TOOL_NAMES: readonly string[] = [...new Set([...Object.keys(claudeSdkBuiltinTools), ...Object.keys(TOOL_ROWS)])];

/**
 * S4 row lookup. Falls back to `'custom-tool'` for unknown tools so
 * Claude's growing built-in list never breaks the host.
 */
export function getClaudePermissionKind(toolName: string): AgentPermissionKind {
	const row = TOOL_ROWS[toolName];
	if (row) {
		return row.permissionKind;
	}
	if (toolName.startsWith(MCP_TOOL_PREFIX)) {
		return AgentPermissionKind.Mcp;
	}
	return AgentPermissionKind.CustomTool;
}

/**
 * Localized display name for the SDK's built-in tools (S4). Falls back
 * to the raw tool name so unknown tools still render something
 * sensible. For `mcp__server__tool` the prefix is stripped to surface
 * the server/tool pair.
 */
export function getClaudeToolDisplayName(toolName: string): string {
	const serverDisplay = getServerToolDisplay(toolName, undefined)?.displayName;
	if (serverDisplay !== undefined) {
		return serverDisplay;
	}
	switch (toolName) {
		case 'Bash': return localize('claude.tool.bash', "Run shell command");
		case 'BashOutput': return localize('claude.tool.bashOutput', "Read shell output");
		case 'KillBash': return localize('claude.tool.killBash', "Kill shell command");
		case 'Read': return localize('claude.tool.read', "Read file");
		case 'Glob': return localize('claude.tool.glob', "Find files");
		case 'Grep': return localize('claude.tool.grep', "Search files");
		case 'LS': return localize('claude.tool.ls', "List directory");
		case 'NotebookRead': return localize('claude.tool.notebookRead', "Read notebook");
		case 'Write': return localize('claude.tool.write', "Write file");
		case 'Edit': return localize('claude.tool.edit', "Edit file");
		case 'MultiEdit': return localize('claude.tool.multiEdit', "Edit file");
		case 'NotebookEdit': return localize('claude.tool.notebookEdit', "Edit notebook");
		case 'TodoWrite': return localize('claude.tool.todoWrite', "Update todo list");
		case 'WebFetch': return localize('claude.tool.webFetch', "Fetch URL");
		case 'WebSearch': return localize('claude.tool.webSearch', "Search the web");
		case 'Task':
		case 'Agent': return localize('claude.tool.task', "Run subagent task");
		case 'ExitPlanMode': return localize('claude.tool.exitPlanMode', "Ready to code?");
		case 'AskUserQuestion': return localize('claude.tool.askUserQuestion', "Ask user a question");
		case 'Skill': return localize('claude.tool.skill', "Run skill");
		case 'TaskCreate': return localize('claude.tool.taskCreate', "Create task");
		case 'TaskUpdate': return localize('claude.tool.taskUpdate', "Update task");
		case 'TaskList': return localize('claude.tool.taskList', "List tasks");
		case 'TaskGet': return localize('claude.tool.taskGet', "Read task");
	}
	if (toolName.startsWith(MCP_TOOL_PREFIX)) {
		return localize('claude.tool.mcp', "Run MCP tool {0}", toolName.slice(MCP_TOOL_PREFIX.length));
	}
	return toolName;
}

/**
 * Read the `pathField` named on the tool's row from `input`. Returns
 * `undefined` for tools without a path field, for missing fields, or
 * for wrong-typed fields (defensive against malformed SDK input).
 *
 * Used both for `pending_confirmation.permissionPath` (S4) and Phase 8
 * file-edit tracking — callers that only care about edits gate with
 * {@link isClaudeFileEditTool} first.
 */
export function getClaudeToolPath(toolName: string, input: unknown): string | undefined {
	const row = TOOL_ROWS[toolName];
	if (!row?.pathField || typeof input !== 'object' || input === null) {
		return undefined;
	}
	const value = (input as Record<string, unknown>)[row.pathField];
	return typeof value === 'string' ? value : undefined;
}

/**
 * Phase 8 — true for tools that produce on-disk file edits tracked by
 * `FileEditTracker`. Excludes `TodoWrite` (in-memory) and `Bash` (edits
 * not surfaced as canonical SDK `tool_use` blocks the host can pair
 * with `tool_result`).
 */
export function isClaudeFileEditTool(toolName: string): boolean {
	return TOOL_ROWS[toolName]?.isFileEdit === true;
}

/** Failed Claude results do not distinguish execution failures from SDK-owned denials. */
export function getClaudeEditToolExecution(toolName: string, success: boolean, denialCode: string | undefined): boolean | undefined {
	if (toolName.startsWith('mcp__')) {
		return undefined;
	}
	if (!isClaudeFileEditTool(toolName) || denialCode !== undefined) {
		return false;
	}
	return success ? true : undefined;
}

/**
 * Phase 7 S3.5. Tools whose `canUseTool` invocation is satisfied by a
 * host-driven round-trip rather than the SDK's auto-approval:
 * - `AskUserQuestion` — carousel (S3.5a).
 * - `ExitPlanMode` — `pending_confirmation` with custom Approve/Deny
 *   labels and the plan body as `invocationMessage` (S3.5b).
 *
 * Membership only signals that the SDK does not auto-approve under any
 * `permissionMode`, ensuring the call always reaches the host.
 * `_handleCanUseTool` dispatches via `INTERACTIVE_CLAUDE_TOOLS.has(toolName)`.
 *
 * Derived from the `interactive: true` rows above so the table stays
 * the single source of truth.
 */
export const INTERACTIVE_CLAUDE_TOOLS: ReadonlySet<string> = new Set(
	Object.entries(TOOL_ROWS)
		.filter(([, row]) => row.interactive)
		.map(([name]) => name),
);

/**
 * Confirmation-card title shown when a tool needs explicit user
 * approval (S3.4 `pending_confirmation` flow). Mirrors the per-kind
 * titles in {@link getPermissionDisplay} for CopilotAgent so both
 * agents render identical wording. The workbench keys off
 * `confirmationTitle` to render the Approve/Deny buttons — when it
 * is absent, the tool card silently flips to "auto-approved" state
 * even though the agent is parked. See `sessionPermissions.ts`'s
 * `createToolReadyAction`.
 */
export function getClaudeConfirmationTitle(toolName: string): string {
	switch (getClaudePermissionKind(toolName)) {
		case AgentPermissionKind.Shell:
			return localize('claude.permission.shell.title', "Run in terminal?");
		case AgentPermissionKind.Write:
			return localize('claude.permission.write.title', "Edit file?");
		case AgentPermissionKind.Read:
			return localize('claude.permission.read.title', "Read file?");
		case AgentPermissionKind.Url:
			return localize('claude.permission.url.title', "Fetch URL?");
		case AgentPermissionKind.Skill:
			return localize('claude.permission.skill.title', "Run skill?");
		case AgentPermissionKind.Mcp: {
			const serverName = toolName.startsWith(MCP_TOOL_PREFIX)
				? toolName.slice(MCP_TOOL_PREFIX.length).split('__')[0]
				: undefined;
			return serverName
				? localize('claude.permission.mcp.title', "Allow tool from {0}?", serverName)
				: localize('claude.permission.default.title', "Allow tool call?");
		}
		case AgentPermissionKind.CustomTool:
		default:
			return localize('claude.permission.default.title', "Allow tool call?");
	}
}

// #region Phase 8.5 — rich tool-call rendering helpers

/**
 * Phase 8.5 — workbench rendering hint. One-liner over `TOOL_ROWS`.
 * Returns `'terminal'` for shell tools (drives the terminal renderer),
 * `'search'` for `Grep` / `Glob` (drives the search renderer),
 * `'subagent'` for `Task` / `Agent` (drives the subagent renderer), and
 * `'read'` for file reads (defers incomplete resource arguments).
 */
export function getClaudeToolKind(toolName: string): ClaudeToolKind | undefined {
	return TOOL_ROWS[toolName]?.toolKind;
}

/**
 * Phase 8.5 — build the `_meta` bag stamped at the tool-open seam.
 * Returns `undefined` for tools that have no `toolKind` hint so the
 * resulting envelope stays minimal. Mirrors Copilot's
 * [`mapSessionEvents.ts:197`](../copilot/mapSessionEvents.ts#L197)
 * single-write pattern.
 */
export function buildClaudeToolMeta(toolName: string): Record<string, unknown> | undefined {
	const meta = buildClaudeToolCallMeta(toolName);
	return meta ? toToolCallMeta(meta) : undefined;
}

/**
 * Typed variant of {@link buildClaudeToolMeta} that returns the
 * {@link IToolCallMeta} directly, for callers that consume the typed view
 * rather than the serialized `_meta` bag. Returns `undefined` for tools that
 * have no `toolKind` hint.
 */
export function buildClaudeToolCallMeta(toolName: string): IToolCallMeta | undefined {
	const row = TOOL_ROWS[toolName];
	if (!row?.toolKind) {
		return undefined;
	}
	return { toolKind: row.toolKind };
}

function md(value: string): StringOrMarkdown {
	return { markdown: value };
}

function formatPathAsMarkdownLink(path: string): string {
	const uri = URI.file(path);
	return `[${escapeMarkdownLinkLabel(basename(uri))}](${uri})`;
}

/**
 * Defensive string-field access. Returns the field value when it is
 * a non-empty string, otherwise `undefined`.
 */
function readStringField(input: unknown, field: string): string | undefined {
	if (input === null || typeof input !== 'object') {
		return undefined;
	}
	const value = (input as Record<string, unknown>)[field];
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Phase 8.5 — first-line command extractor for shell tools. Mirrors
 * Copilot's `command.split('\n')[0]` pattern.
 */
function firstShellLine(input: unknown): string | undefined {
	const command = readStringField(input, 'command');
	return command ? command.split('\n')[0] : undefined;
}

/**
 * Narrows a `TaskUpdate` call's `status` to the values that change the rendered
 * verb; any other or absent value yields `undefined` (generic "Updating" verb).
 */
function readTaskUpdateStatus(input: unknown): 'in_progress' | 'completed' | 'deleted' | undefined {
	const status = readStringField(input, 'status');
	return status === 'in_progress' || status === 'completed' || status === 'deleted' ? status : undefined;
}

/**
 * Phase 8.5 — rich invocation message for a `pending_confirmation`
 * card or a streaming `ChatToolCallStart` action. Reads the
 * SDK's `tool_use.input` defensively and falls back to the static
 * `displayName` on any shape mismatch. Mirror of
 * [`copilotToolDisplay.getInvocationMessage`](../copilot/copilotToolDisplay.ts#L473).
 */
export function getClaudeInvocationMessage(
	toolName: string,
	displayName: string,
	input: unknown,
): StringOrMarkdown {
	const serverDisplay = getServerToolDisplay(toolName, input)?.invocationMessage;
	if (serverDisplay !== undefined) {
		return serverDisplay;
	}
	switch (toolName) {
		case 'Bash': {
			const firstLine = firstShellLine(input);
			if (firstLine) {
				return md(localize('claude.toolInvoke.bashCmd', "Running {0}", appendEscapedMarkdownInlineCode(truncate(firstLine, 80))));
			}
			return localize('claude.toolInvoke.bash', "Running shell command");
		}
		case 'BashOutput':
			return localize('claude.toolInvoke.bashOutput', "Reading shell output");
		case 'KillBash':
			return localize('claude.toolInvoke.killBash', "Kill shell command");
		case 'Read':
		case 'NotebookRead': {
			const path = getClaudeToolPath(toolName, input);
			if (path) {
				return md(localize('claude.toolInvoke.readFile', "Read {0}", formatPathAsMarkdownLink(path)));
			}
			return localize('claude.toolInvoke.read', "Read file");
		}
		case 'LS': {
			const path = getClaudeToolPath(toolName, input);
			if (path) {
				return md(localize('claude.toolInvoke.lsPath', "List {0}", formatPathAsMarkdownLink(path)));
			}
			return localize('claude.toolInvoke.ls', "List directory");
		}
		case 'Write':
		case 'Edit':
		case 'MultiEdit':
		case 'NotebookEdit': {
			const path = getClaudeToolPath(toolName, input);
			if (path) {
				return md(localize('claude.toolInvoke.editFile', "Edit {0}", formatPathAsMarkdownLink(path)));
			}
			return localize('claude.toolInvoke.edit', "Edit file");
		}
		case 'TodoWrite':
			return localize('claude.toolInvoke.todoWrite', "Update todo list");
		case 'Grep': {
			const pattern = readStringField(input, 'pattern');
			if (pattern) {
				return md(localize('claude.toolInvoke.grepPattern', "Search for {0}", appendEscapedMarkdownInlineCode(truncate(pattern, 80))));
			}
			return localize('claude.toolInvoke.grep', "Search files");
		}
		case 'Glob': {
			const pattern = readStringField(input, 'pattern');
			if (pattern) {
				return md(localize('claude.toolInvoke.globPattern', "Find files matching {0}", appendEscapedMarkdownInlineCode(truncate(pattern, 80))));
			}
			return localize('claude.toolInvoke.glob', "Find files");
		}
		case 'WebFetch': {
			const url = readStringField(input, 'url');
			if (url) {
				return md(localize('claude.toolInvoke.webFetch', "Fetching {0}", `[${escapeMarkdownLinkLabel(truncate(url, 80))}](${url})`));
			}
			return localize('claude.toolInvoke.webFetchGeneric', "Fetching URL");
		}
		case 'WebSearch': {
			const query = readStringField(input, 'query');
			if (query) {
				return md(localize('claude.toolInvoke.webSearchQuery', "Searching the web for {0}", appendEscapedMarkdownInlineCode(truncate(query, 80))));
			}
			return localize('claude.toolInvoke.webSearch', "Searching the web");
		}
		case 'Task':
		case 'Agent': {
			const description = readStringField(input, 'description');
			if (description) {
				return description;
			}
			return displayName;
		}
		case 'Skill': {
			const skill = readStringField(input, 'skill');
			if (skill) {
				return md(localize('claude.toolInvoke.skillNamed', "Running skill {0}", appendEscapedMarkdownInlineCode(truncate(skill, 80))));
			}
			return localize('claude.toolInvoke.skill', "Running skill");
		}
		case 'TaskCreate': {
			const subject = readStringField(input, 'subject');
			if (subject) {
				return localize('claude.toolInvoke.taskCreateNamed', "Create task: {0}", truncate(subject, 80));
			}
			return localize('claude.toolInvoke.taskCreate', "Create task");
		}
		case 'TaskUpdate':
			switch (readTaskUpdateStatus(input)) {
				case 'in_progress': return localize('claude.toolInvoke.taskStart', "Start task");
				case 'completed': return localize('claude.toolInvoke.taskComplete', "Complete task");
				case 'deleted': return localize('claude.toolInvoke.taskDelete', "Delete task");
				default: return localize('claude.toolInvoke.taskUpdate', "Update task");
			}
		case 'TaskList':
			return localize('claude.toolInvoke.taskList', "Read task list");
		case 'TaskGet':
			return localize('claude.toolInvoke.taskGet', "Read task");
		default:
			return displayName;
	}
}

export function getClaudeStreamingInvocationMessage(toolName: string, input: Record<string, unknown> | undefined): StringOrMarkdown | undefined {
	switch (toolName) {
		case 'Write':
			return getStreamingCreateMessage(input?.['file_path'], streamingToolTextLineCount(input?.['content']));
		case 'Edit':
			return getStreamingReplaceMessage(
				input?.['file_path'],
				streamingToolTextLineCount(input?.['old_string']),
				streamingToolTextLineCount(input?.['new_string']),
			);
		case 'MultiEdit': {
			const edits = Array.isArray(input?.['edits']) ? input['edits'] : [];
			let oldLineCount: number | undefined;
			let newLineCount: number | undefined;
			for (const edit of edits) {
				if (!edit || typeof edit !== 'object' || Array.isArray(edit)) {
					continue;
				}
				const oldLines = streamingToolTextLineCount((edit as Record<string, unknown>)['old_string']);
				const newLines = streamingToolTextLineCount((edit as Record<string, unknown>)['new_string']);
				if (oldLines !== undefined) {
					oldLineCount = (oldLineCount ?? 0) + oldLines;
				}
				if (newLines !== undefined) {
					newLineCount = (newLineCount ?? 0) + newLines;
				}
			}
			return getStreamingReplaceMessage(input?.['file_path'], oldLineCount, newLineCount);
		}
		case 'NotebookEdit':
			return getStreamingEditMessage(input?.['notebook_path'], streamingToolTextLineCount(input?.['new_source']));
		default:
			return undefined;
	}
}

/**
 * Phase 8.5 — success-aware rich past-tense message. Mirror of
 * [`copilotToolDisplay.getPastTenseMessage`](../copilot/copilotToolDisplay.ts#L572).
 * Failure path returns a generic "failed" message; success path
 * mirrors the {@link getClaudeInvocationMessage} structure with
 * past-tense verbs.
 */
export function getClaudePastTenseMessage(
	toolName: string,
	displayName: string,
	input: unknown,
	success: boolean,
	resultText?: string,
): StringOrMarkdown {
	if (!success) {
		return localize('claude.toolComplete.failed', "\"{0}\" failed", displayName);
	}
	const serverDisplay = getServerToolDisplay(toolName, input, { text: resultText, success })?.pastTenseMessage;
	if (serverDisplay !== undefined) {
		return serverDisplay;
	}
	switch (toolName) {
		case 'Bash': {
			const firstLine = firstShellLine(input);
			if (firstLine) {
				return md(localize('claude.toolComplete.bashCmd', "Ran {0}", appendEscapedMarkdownInlineCode(truncate(firstLine, 80))));
			}
			return localize('claude.toolComplete.bash', "Ran shell command");
		}
		case 'BashOutput':
			return localize('claude.toolComplete.bashOutput', "Read shell output");
		case 'WebFetch': {
			const url = readStringField(input, 'url');
			if (url) {
				return md(localize('claude.toolComplete.webFetch', "Fetched {0}", `[${escapeMarkdownLinkLabel(truncate(url, 80))}](${url})`));
			}
			return localize('claude.toolComplete.webFetchGeneric', "Fetched URL");
		}
		case 'WebSearch': {
			const query = readStringField(input, 'query');
			if (query) {
				return md(localize('claude.toolComplete.webSearchQuery', "Searched the web for {0}", appendEscapedMarkdownInlineCode(truncate(query, 80))));
			}
			return localize('claude.toolComplete.webSearch', "Searched the web");
		}
		case 'Task':
		case 'Agent':
			return localize('claude.toolComplete.task', "Ran subagent");
		case 'Skill': {
			const skill = readStringField(input, 'skill');
			if (skill) {
				return md(localize('claude.toolComplete.skillNamed', "Ran skill {0}", appendEscapedMarkdownInlineCode(truncate(skill, 80))));
			}
			return localize('claude.toolComplete.skill', "Ran skill");
		}
		default:
			return getClaudeInvocationMessage(toolName, displayName, input);
	}
}

/**
 * Phase 8.5 — canonical "input as code" string rendered under the
 * tool-call row. Shell tools surface the raw `command`; search tools
 * surface the `pattern`; everything else falls back to pretty-printed
 * JSON. Returns `undefined` only when the input is itself absent.
 */
export function getClaudeToolInputString(toolName: string, input: unknown): string | undefined {
	if (input === undefined) {
		return undefined;
	}
	if (toolName === 'Bash' || toolName === 'BashOutput' || toolName === 'KillBash') {
		const command = readStringField(input, 'command');
		if (command) {
			return command;
		}
	}
	if (toolName === 'Grep' || toolName === 'Glob') {
		const pattern = readStringField(input, 'pattern');
		if (pattern) {
			return pattern;
		}
	}
	try {
		return JSON.stringify(input, null, 2);
	} catch {
		return undefined;
	}
}

// #endregion
