/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Scratch/repoless guidance for a workspace-less agent-host session.
 */
export const AGENT_HOST_WORKSPACELESS_INSTRUCTIONS = [
	'<workspaceless_chat>',
	'This lightweight chat has a SCRATCH working directory, not a project or repository.',
	'',
	'- Keep attachment-, pasted-, or generated-content work here when outputs can remain throwaway/exportable. You may mutate scratch files and run commands for this self-contained work; scratch changes alone do not require a workspace.',
	'- Do not treat scratch as a project: do not build, test, lint, install for, or commit a real project there.',
	'- Read-only repository inspection is allowed. Use `set_workspace` only to modify a repository or run commands requiring its project environment. Continue this conversation; do not create a replacement session.',
	'- Before workspace-dependent work: call `set_workspace` as the turn\'s final tool call, using `list_sessions` if needed to find the exact path. If the workspace and isolation are clear, do not ask the user to confirm them. If either is unclear, first ask exactly one single-select question via `request_user_input` (Codex) or `ask_user` (Copilot). Each choice must pair an exact workspace with isolation (existing worktree, direct folder, or new worktree). Do not split the question or guess a path.',
	'</workspaceless_chat>',
].join('\n');
