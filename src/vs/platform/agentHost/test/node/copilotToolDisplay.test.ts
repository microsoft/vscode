/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { PermissionRequest } from '@microsoft/copilot-sdk';
import * as marked from '../../../../base/common/marked/marked.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AgentPermissionKind } from '../../common/agent.js';
import { getAssistedApprovalNotice, getCopilotEditToolExecution, getEditFilePaths, getInvocationMessage, getPastTenseMessage, getPermissionDisplay, getSandboxPathGrantConfirmation, getSdkImageGenerationMetadata, getToolIntention, getShellLanguage, getStreamingInvocationMessage, getSubagentMetadata, getPhaseTaskCompleteMarkdown, getTaskCompleteMarkdown, getToolDisplayName, getToolInputString, getToolKind, getToolSummaryInputContract, isEditTool, isHiddenTool, isTaskCompleteTool, synthesizeSkillToolCall, type TaskCompletionReview } from '../../node/copilot/copilotToolDisplay.js';

type CopilotShellPermissionRequest = Extract<PermissionRequest, { kind: 'shell' }>;
type CopilotCustomToolPermissionRequest = Extract<PermissionRequest, { kind: 'custom-tool' }>;
type CopilotWorkflowPermissionRequest = Extract<PermissionRequest, { kind: 'workflow' }>;

function shellPermissionRequest(fullCommandText: string, requestSandboxBypass?: boolean, requestSandboxPermissive?: boolean): CopilotShellPermissionRequest {
	return {
		kind: 'shell',
		canOfferSessionApproval: false,
		commands: [],
		fullCommandText,
		hasWriteFileRedirection: false,
		intention: '',
		possiblePaths: [],
		possibleUrls: [],
		requestSandboxBypass,
		requestSandboxPermissive,
	};
}

function customToolPermissionRequest(toolName: string, args: CopilotCustomToolPermissionRequest['args']): CopilotCustomToolPermissionRequest {
	return {
		kind: 'custom-tool',
		toolName,
		toolDescription: '',
		args,
	};
}

suite('copilotToolDisplay — friendly tool names', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('edit execution evidence distinguishes failed attempts from denied and ambiguous outcomes', () => {
		assert.deepStrictEqual([
			getCopilotEditToolExecution('edit', undefined, true, undefined),
			getCopilotEditToolExecution('edit', undefined, false, 'failure'),
			getCopilotEditToolExecution('create', undefined, false, 'denied'),
			getCopilotEditToolExecution('apply_patch', undefined, false, 'rejected'),
			getCopilotEditToolExecution('edit', undefined, false, 'timeout'),
			getCopilotEditToolExecution('edit', undefined, false, undefined),
			getCopilotEditToolExecution('str_replace_editor', 'view', true, undefined),
			getCopilotEditToolExecution('str_replace_editor', 'str_replace', false, 'failure'),
			getCopilotEditToolExecution('bash', undefined, true, undefined),
		], [true, true, false, false, undefined, undefined, false, true, false]);
	});

	test('limits the summary input contract to supported native schemas', () => {
		assert.deepStrictEqual(['view', 'edit', 'grep', 'rg', 'glob', 'bash', 'tool_search', 'my_tool', 'mcp__server__view'].map(getToolSummaryInputContract), [
			'copilot-cli-v1', 'copilot-cli-v1', 'copilot-cli-v1', 'copilot-cli-v1', 'copilot-cli-v1',
			undefined, undefined, undefined, undefined,
		]);
	});

	test('mirrors internal Copilot CLI friendly labels for representative tools', () => {
		const cases: Array<[toolName: string, displayName: string]> = [
			['bash', 'Run Shell Command'],
			['powershell', 'Run Shell Command'],
			['read_bash', 'Read Terminal'],
			['read_powershell', 'Read Terminal'],
			['write_bash', 'Write to Bash'],
			['write_powershell', 'Write to PowerShell'],
			['stop_bash', 'Stop Terminal Session'],
			['stop_powershell', 'Stop Terminal Session'],
			['bash_shutdown', 'Stop Terminal Session'],
			['powershell_shutdown', 'Stop Terminal Session'],
			['list_bash', 'List Shell Sessions'],
			['list_powershell', 'List Shell Sessions'],
			['view', 'Read'],
			['edit', 'Edit File'],
			['str_replace_editor', 'Edit File'],
			['str_replace', 'Edit File'],
			['insert', 'Edit File'],
			['create', 'Create File'],
			['grep', 'Search'],
			['rg', 'Search'],
			['glob', 'Search'],
			['search_code_subagent', 'Search Code'],
			['reply_to_comment', 'Reply to Comment'],
			['code_review', 'Code Review'],
			['think', 'Thinking'],
			['report_intent', 'Report Intent'],
			['report_progress', 'Progress update'],
			['web_fetch', 'Fetch Web Content'],
			['web_search', 'Web Search'],
			['update_todo', 'Update Todo'],
			['show_file', 'Show File'],
			['fetch_copilot_cli_documentation', 'Fetch Documentation'],
			['propose_work', 'Propose Work'],
			['task_complete', 'Task Complete'],
			['ask_user', 'Ask User'],
			['skill', 'Invoke Skill'],
			['read_resource', 'Read MCP Resource'],
			['task', 'Delegate Task'],
			['list_agents', 'List Agents'],
			['read_agent', 'Read Agent'],
			['exit_plan_mode', 'Exit Plan Mode'],
			['sql', 'Execute SQL'],
			['session_store_sql', 'Search Session History'],
			['lsp', 'Language Server'],
			['create_pull_request', 'Create Pull Request'],
			['gh-advisory-database', 'Check Dependencies'],
			['store_memory', 'Save to Copilot Memory'],
			['vote_memory', 'Rate an Existing Memory'],
			['apply_patch', 'Apply Patch'],
			['write_agent', 'Write to Agent'],
			['mcp_reload', 'Reload MCP Config'],
			['mcp_validate', 'Validate MCP Config'],
			['tool_search_tool_regex', 'Search Tools'],
			['parallel_validation', 'Validate Changes'],
			['codeql_checker', 'CodeQL Security Scan'],
			['addComment', 'Add Comment'],
			['listComments', 'List Comments'],
			['replyToComment', 'Reply to Comment'],
			['deleteComments', 'Delete Comments'],
			['resolveComments', 'Resolve Comments'],
			['viewUnreviewedComments', 'View Comments'],
		];

		for (const [toolName, displayName] of cases) {
			assert.strictEqual(getToolDisplayName(toolName), displayName, toolName);
		}
	});

	test('read_resource names the MCP resource and handles missing input and failure', () => {
		const displayName = getToolDisplayName('read_resource');
		const parameters = { server: 'skills', uri: 'skill://review/template.md' };
		assert.deepStrictEqual({
			invocation: getInvocationMessage('read_resource', displayName, parameters),
			completed: getPastTenseMessage('read_resource', displayName, parameters, true),
			withoutInput: getInvocationMessage('read_resource', displayName, undefined),
			completedWithoutInput: getPastTenseMessage('read_resource', displayName, undefined, true),
			failed: getPastTenseMessage('read_resource', displayName, parameters, false),
		}, {
			invocation: { markdown: 'Reading MCP resource `skill://review/template.md`' },
			completed: { markdown: 'Read MCP resource `skill://review/template.md`' },
			withoutInput: 'Reading MCP resource',
			completedWithoutInput: 'Read MCP resource',
			failed: '"Read MCP Resource" failed',
		});
	});

	test('falls back to the raw tool name for unknown tools', () => {
		assert.strictEqual(getToolDisplayName('some_new_tool'), 'some_new_tool');
	});

	test('uses requested image identity rather than the conversation model', () => {
		const metadata = getSdkImageGenerationMetadata({
			model: 'claude-sonnet-5',
			structuredContent: { imageGeneration: { requestedModel: { id: 'image-preview', name: 'Image Preview' } } },
		});
		assert.deepStrictEqual({
			metadata,
			completed: getPastTenseMessage('image_generation', 'Generate Image', undefined, true, undefined, undefined, undefined, metadata),
			idFallback: getPastTenseMessage('image_generation', 'Generate Image', undefined, true, undefined, undefined, undefined, { requestedModel: { id: 'image-preview' } }),
			legacy: getPastTenseMessage('image_generation', 'Generate Image', undefined, true),
			failed: getPastTenseMessage('image_generation', 'Generate Image', undefined, false, undefined, undefined, undefined, metadata),
			unrelated: getSdkImageGenerationMetadata({ model: 'gpt-5.5' }),
			malformed: getSdkImageGenerationMetadata({ structuredContent: { imageGeneration: { requestedModel: { name: 'Not an identity' } } } }),
		}, {
			metadata: { requestedModel: { id: 'image-preview', name: 'Image Preview' } },
			completed: 'Generated image with Image Preview',
			idFallback: 'Generated image with image-preview',
			legacy: 'Generated image',
			failed: '"Generate Image" failed',
			unrelated: undefined,
			malformed: undefined,
		});
	});

	test('prefers canonical tool titles and falls back to original MCP tool names', () => {
		const toolName = 'io-github-github-github-mcp-server-issue_read';
		assert.deepStrictEqual({
			title: getToolDisplayName(toolName, { toolTitle: 'Read issue', mcpToolName: 'issue_read' }),
			shortName: getToolDisplayName(toolName, { mcpToolName: 'issue_read' }),
			blankTitle: getToolDisplayName(toolName, { toolTitle: '  ', mcpToolName: 'issue_read' }),
			trimmedTitle: getToolDisplayName(toolName, { toolTitle: ' Read issue ' }),
			blankMetadata: getToolDisplayName(toolName, { toolTitle: '', mcpToolName: '  ' }),
			builtIn: getToolDisplayName('bash', { toolTitle: 'SDK shell title' }),
		}, {
			title: 'Read issue',
			shortName: 'issue_read',
			blankTitle: 'issue_read',
			trimmedTitle: 'Read issue',
			blankMetadata: toolName,
			builtIn: 'Run Shell Command',
		});
	});

	test('uses only the runtime-owned image usage, including charged failures without result metadata', () => {
		const usage = { requestId: 'image-operation', inputTokens: 21, outputTokens: 196, copilotUsage: { totalNanoAiu: 598_500_000 } };
		const result = {
			structuredContent: {
				imageGeneration: { requestedModel: { id: 'image-model', name: 'Image Model' }, usage },
			},
		};
		assert.deepStrictEqual({
			forged: getSdkImageGenerationMetadata(result),
			success: getSdkImageGenerationMetadata(result, { ...usage, model: 'image-model' }),
			failure: getSdkImageGenerationMetadata(undefined, { ...usage, model: 'image-model' }),
		}, {
			forged: { requestedModel: { id: 'image-model', name: 'Image Model' } },
			success: { requestedModel: { id: 'image-model', name: 'Image Model' }, usage },
			failure: { requestedModel: { id: 'image-model' }, usage },
		});
	});
});

suite('copilotToolDisplay — edit tool classification', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('classifies direct file edit tools', () => {
		for (const toolName of ['edit', 'str_replace', 'insert', 'create', 'apply_patch', 'git_apply_patch']) {
			assert.strictEqual(isEditTool(toolName), true, toolName);
		}
	});

	test('classifies str_replace_editor by command', () => {
		for (const command of ['edit', 'str_replace', 'insert', 'create']) {
			assert.strictEqual(isEditTool('str_replace_editor', command), true, command);
		}
		assert.strictEqual(isEditTool('str_replace_editor', 'view'), false);
		assert.strictEqual(isEditTool('str_replace_editor', 'unknown'), false);
		assert.strictEqual(isEditTool('str_replace_editor'), false);
	});
});

suite('copilotToolDisplay — markdown-rendered tools', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('identifies task_complete, but not other tools', () => {
		assert.deepStrictEqual({
			taskComplete: isTaskCompleteTool('task_complete'),
			bash: isTaskCompleteTool('bash'),
			reportIntent: isTaskCompleteTool('report_intent'),
		}, {
			taskComplete: true,
			bash: false,
			reportIntent: false,
		});
	});

	test('getTaskCompleteMarkdown prefers the input summary over truncated tool output', () => {
		const truncatedOutput = 'Output too large to read at once (11.3 KB). Saved to: /tmp/task-complete.txt';
		assert.deepStrictEqual({
			withSummary: getTaskCompleteMarkdown({ summary: 'Completed the requested work.' }, truncatedOutput),
			withoutSummary: getTaskCompleteMarkdown({}, 'Fallback summary.'),
		}, {
			withSummary: '\n\n**Task completed:**\n\nCompleted the requested work.',
			withoutSummary: '\n\n**Task completed:**\n\nFallback summary.',
		});
	});

	const markdownCases: Array<[name: string, summary: string, expectedHtml: string]> = [
		['headings', '## Summary\n\nAll tests pass.', '<h2>Summary</h2>\n<p>All tests pass.</p>\n'],
		['setext headings', 'Summary\n-------', '<h2>Summary</h2>\n'],
		['lists', '- Fixed the bug\n- Added tests', '<ul>\n<li>Fixed the bug</li>\n<li>Added tests</li>\n</ul>\n'],
		['fenced code blocks', '```ts\nconst done = true;\n```', '<pre><code class="language-ts">const done = true;\n</code></pre>\n'],
		['indented code blocks', '    const done = true;', '<pre><code>const done = true;\n</code></pre>\n'],
		['block quotes', '> All tests pass.', '<blockquote>\n<p>All tests pass.</p>\n</blockquote>\n'],
		['plain text', 'All tests pass.', '<p>All tests pass.</p>\n'],
		['inline markdown', 'Updated **tests** and `code`.', '<p>Updated <strong>tests</strong> and <code>code</code>.</p>\n'],
	];

	for (const [name, summary, expectedHtml] of markdownCases) {
		test(`getTaskCompleteMarkdown preserves ${name} after the completion label`, () => {
			for (const parameters of [{ summary }, undefined]) {
				const markdown = getTaskCompleteMarkdown(parameters, summary);
				assert.ok(markdown);
				assert.strictEqual(marked.parser(marked.lexer(markdown)), `<p><strong>Task completed:</strong></p>\n${expectedHtml}`);
			}
		});
	}

	test('getTaskCompleteMarkdown returns undefined for empty, missing, or non-string summaries without tool output', () => {
		assert.deepStrictEqual({
			empty: getTaskCompleteMarkdown({ summary: '' }, undefined),
			missing: getTaskCompleteMarkdown({}, undefined),
			noParameters: getTaskCompleteMarkdown(undefined, undefined),
			nonString: getTaskCompleteMarkdown({ summary: 42 }, undefined),
		}, {
			empty: undefined,
			missing: undefined,
			noParameters: undefined,
			nonString: undefined,
		});
	});

	test('getTaskCompleteMarkdown reports the runtime review instead of plain success', () => {
		const parameters = { summary: 'Updated the parser.' };
		const blockedActions: TaskCompletionReview['blockedActions'] = [
			{ episodeId: 'episode-1', permissionKind: 'shell', recoveryReason: 'attempts_exhausted', toolCallId: 'tc-push' },
			{ episodeId: 'episode-2', permissionKind: 'shell', recoveryReason: 'permission_required' },
			{ episodeId: 'episode-3', permissionKind: 'write', recoveryReason: 'repeated_attempt' },
			{ episodeId: 'episode-4', permissionKind: 'extension-env-access', recoveryReason: 'permission_required' },
		];
		assert.deepStrictEqual({
			completed: getTaskCompleteMarkdown(parameters, undefined, { summary: 'Updated the parser.', success: true, outcome: 'completed' }),
			completedWithBlockedActions: getTaskCompleteMarkdown(parameters, undefined, { summary: 'Updated the parser.', success: true, outcome: 'completed', blockedActions }),
			blocked: getTaskCompleteMarkdown(parameters, undefined, { summary: 'Updated the parser.', success: false, outcome: 'blocked', blockedActions }),
			blockedWithReason: getTaskCompleteMarkdown(undefined, undefined, { success: false, outcome: 'blocked', reason: 'The task was cancelled.' }),
			blockedWithoutDetails: getTaskCompleteMarkdown(undefined, undefined, { success: false, outcome: 'blocked' }),
			continued: getTaskCompleteMarkdown(parameters, undefined, { summary: 'Updated the parser.', success: false, outcome: 'continue' }),
			reviewSummaryOnly: getTaskCompleteMarkdown(undefined, undefined, { summary: 'Updated the parser.', success: true, outcome: 'completed' }),
			reviewSummaryListingBlockedActions: getTaskCompleteMarkdown(undefined, undefined, { summary: 'Updated the parser.\n\nBlocked actions:\n- shell (tool call tc-push)', success: false, outcome: 'blocked', blockedActions: blockedActions.slice(0, 1) }),
		}, {
			completed: '\n\n**Task completed:**\n\nUpdated the parser.',
			completedWithBlockedActions: '\n\n**Task completed with blocked actions:**\n\nUpdated the parser.\n\nBlocked actions:\n- Run a terminal command\n- Edit a file\n- Use a tool',
			blocked: '\n\n**Task blocked:**\n\nUpdated the parser.\n\nBlocked actions:\n- Run a terminal command\n- Edit a file\n- Use a tool',
			blockedWithReason: '\n\n**Task blocked:**\n\nThe task was cancelled.',
			blockedWithoutDetails: '\n\n**Task blocked.**',
			continued: undefined,
			reviewSummaryOnly: '\n\n**Task completed:**\n\nUpdated the parser.',
			reviewSummaryListingBlockedActions: '\n\n**Task blocked:**\n\nBlocked actions:\n- Run a terminal command',
		});
	});

	test('getPhaseTaskCompleteMarkdown shows a phase summary without claiming completion', () => {
		assert.deepStrictEqual({
			summary: getPhaseTaskCompleteMarkdown({ summary: 'Updated the parser.' }, 'Done'),
			toolOutput: getPhaseTaskCompleteMarkdown({}, 'Updated the parser.'),
			empty: getPhaseTaskCompleteMarkdown(undefined, undefined),
		}, {
			summary: '\n\n**Summary:**\n\nUpdated the parser.',
			toolOutput: '\n\n**Summary:**\n\nUpdated the parser.',
			empty: undefined,
		});
	});

	test('getAssistedApprovalNotice explains only assessments that leave no verdict to show', () => {
		assert.deepStrictEqual({
			excluded: getAssistedApprovalNotice({ status: 'excluded', reason: 'sandbox-bypass' }),
			unknownExclusion: getAssistedApprovalNotice({ status: 'excluded', reason: 'future-reason' }),
			failed: getAssistedApprovalNotice({ status: 'failed', reason: 'timeout' }),
			unknownFailure: getAssistedApprovalNotice({ status: 'failed', reason: 'future-reason' }),
			completed: getAssistedApprovalNotice({ status: 'completed', recommendation: 'requireApproval', rationale: 'Pushes to a protected branch.' }),
			notRun: getAssistedApprovalNotice({ status: 'not-run', reason: 'inactive' }),
			unavailable: getAssistedApprovalNotice({ status: 'unavailable' }),
			missing: getAssistedApprovalNotice(undefined),
		}, {
			excluded: 'Assisted permissions doesn\'t review requests to run outside the sandbox.',
			unknownExclusion: 'Assisted permissions didn\'t review this request.',
			failed: 'Assisted permissions couldn\'t review this request in time.',
			unknownFailure: 'Assisted permissions couldn\'t review this request.',
			completed: undefined,
			notRun: undefined,
			unavailable: undefined,
			missing: undefined,
		});
	});
});

suite('Sandbox path grant confirmation display', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('describes read-only, read-write and broader-folder upgrades', () => {
		const read = getSandboxPathGrantConfirmation({ path: '/read', access: 'read' });
		const write = getSandboxPathGrantConfirmation({ path: '/write', access: 'readWrite' });
		const upgrade = getSandboxPathGrantConfirmation({ path: '/folder', access: 'readWrite', deniedPath: '/folder/new/file', removedReadonlyPaths: ['/folder'] });
		const messages = [read, write, upgrade].map(display => typeof display.invocationMessage === 'object' ? display.invocationMessage.markdown : display.invocationMessage);
		assert.deepStrictEqual(messages, [
			'Allow read access to `/read` and retry inside the sandbox.',
			'Allow read/write access to `/write` and retry inside the sandbox.',
			'Change access to `/folder` from read-only to read/write and retry inside the sandbox.\n\nThe blocked path was `/folder/new/file`. Access will cover `/folder`, including its contents if it is a folder.',
		]);
	});

	test('offers Session first, Workspace second, User third and Skip when Workspace is available', () => {
		const display = getSandboxPathGrantConfirmation({ path: '/folder', access: 'readWrite' }, undefined, true);
		assert.deepStrictEqual({
			title: display.confirmationTitle,
			options: display.options?.map(option => ({ id: option.id, label: option.label, kind: option.kind })),
		}, {
			title: 'Allow sandbox path access and retry?',
			options: [
				{ id: 'save-session-sandbox-path', label: 'Allow for This Session', kind: 'approve' },
				{ id: 'save-workspace-sandbox-path', label: 'Allow for This Workspace', kind: 'approve' },
				{ id: 'save-sandbox-path', label: 'Allow for This User', kind: 'approve' },
				{ id: 'skip', label: 'Skip', kind: 'deny' },
			],
		});
	});

	test('labels a blocked session path without narrowing a broader raw grant', () => {
		const grant = { path: '/copilot/session-state', deniedPath: '/copilot/session-state/sdk/notes.txt', access: 'read' as const };
		const display = getSandboxPathGrantConfirmation(grant, {
			path: { label: grant.path, fullPath: grant.path },
			deniedPath: { label: 'This session / notes.txt', fullPath: grant.deniedPath },
		});
		assert.deepStrictEqual(typeof display.invocationMessage === 'object' ? display.invocationMessage.markdown.split('\n\n') : undefined, [
			'Allow read access to `/copilot/session-state` and retry inside the sandbox.',
			'The blocked path was `This session / notes.txt`. Access will cover `/copilot/session-state`, including its contents if it is a folder.',
		]);
	});

	test('describes session storage with the full relative path in code', () => {
		const path = '/copilot/session-state/sdk/files/workspace.yml';
		const display = { label: 'This session / files/workspace.yml', fullPath: path, isCurrentSession: true, relativePath: 'files/workspace.yml' };
		const variants = [
			getSandboxPathGrantConfirmation({ path, access: 'read' }, { path: display }),
			getSandboxPathGrantConfirmation({ path, access: 'readWrite' }, { path: display }),
			getSandboxPathGrantConfirmation({ path, access: 'readWrite', removedReadonlyPaths: [path] }, { path: display }),
			getSandboxPathGrantConfirmation({ path: '/copilot/session-state/sdk', access: 'read' }, { path: { ...display, relativePath: '' } }),
			getSandboxPathGrantConfirmation({ path: '/copilot/session-state/sdk/workspace.yaml', access: 'read' }, { path: { ...display, relativePath: 'workspace.yaml' } }),
		];
		assert.deepStrictEqual(variants.map(value => typeof value.invocationMessage === 'object' ? value.invocationMessage.markdown.split('\n\n')[0] : undefined), [
			'Allow reading `files/workspace.yml` from this session.',
			'Allow reading and writing `files/workspace.yml` from this session.',
			'Allow reading and writing `files/workspace.yml` from this session instead of read-only access.',
			'Allow reading files from this session.',
			'Allow reading `workspace.yaml` from this session.',
		]);
	});

	test('describes named-session files and roots without a breadcrumb separator', () => {
		const path = '/copilot/session-state/other/files/label-test-peer.txt';
		const display = { label: 'Session "Session One" / files/label-test-peer.txt', fullPath: path, isCurrentSession: false, sessionTitle: 'Session One', relativePath: 'files/label-test-peer.txt' };
		const variants = [
			getSandboxPathGrantConfirmation({ path, access: 'read' }, { path: display }),
			getSandboxPathGrantConfirmation({ path, access: 'readWrite' }, { path: display }),
			getSandboxPathGrantConfirmation({ path, access: 'readWrite', removedReadonlyPaths: [path] }, { path: display }),
			getSandboxPathGrantConfirmation({ path: '/copilot/session-state/other', access: 'read' }, { path: { ...display, relativePath: '' } }),
			getSandboxPathGrantConfirmation({ path: '/copilot/session-state', deniedPath: path, access: 'read' }, {
				path: { label: '/copilot/session-state', fullPath: '/copilot/session-state' },
				deniedPath: display,
			}),
		];
		assert.deepStrictEqual(variants.map(value => typeof value.invocationMessage === 'object' ? value.invocationMessage.markdown.split('\n\n').slice(0, value === variants[4] ? 2 : 1) : undefined), [
			['Allow reading `files/label-test-peer.txt` from session "Session One" and retry inside the sandbox.'],
			['Allow reading and writing `files/label-test-peer.txt` from session "Session One" and retry inside the sandbox.'],
			['Allow reading and writing `files/label-test-peer.txt` from session "Session One" instead of read-only access and retry inside the sandbox.'],
			['Allow reading files from session "Session One" and retry inside the sandbox.'],
			['Allow read access to `/copilot/session-state` and retry inside the sandbox.', 'The blocked path was `files/label-test-peer.txt` from session "Session One". Access will cover `/copilot/session-state`, including its contents if it is a folder.'],
		]);
	});

	test('escapes named-session prose separately from the relative path', () => {
		const path = '/copilot/session-state/other/files/`notes`.txt';
		const display = getSandboxPathGrantConfirmation({ path, access: 'read' }, {
			path: {
				label: 'unused',
				fullPath: path,
				sessionTitle: '[Review](command:run) <b> *title*\nnext',
				relativePath: 'files/`notes`.txt',
			},
		});
		assert.deepStrictEqual(typeof display.invocationMessage === 'object' ? display.invocationMessage.markdown.split('\n\n')[0] : undefined,
			'Allow reading ``files/`notes`.txt`` from session "\\[Review\\]\\(command\\:run\\) \\<b\\> \\*title\\* next" and retry inside the sandbox.');
	});

	test('names the granted storage folder when the blocked file is inside it', () => {
		const path = '/copilot/session-state/sdk';
		const deniedPath = `${path}/workspace.yml`;
		const display = getSandboxPathGrantConfirmation({ path, deniedPath, access: 'read' }, {
			path: { label: 'This session', fullPath: path, isCurrentSession: true, relativePath: '' },
			deniedPath: { label: 'This session / workspace.yml', fullPath: deniedPath, isCurrentSession: true, relativePath: 'workspace.yml' },
		});
		assert.deepStrictEqual(typeof display.invocationMessage === 'object' ? display.invocationMessage.markdown.split('\n\n').slice(0, 2) : undefined, [
			'Allow reading files from this session.',
			'The blocked path was `workspace.yml` from this session. Access will cover `/copilot/session-state/sdk`, including its contents if it is a folder.',
		]);
	});

	test('qualifies parent, direct child, and another session\'s child', () => {
		const path = '/copilot/session-state/other/notes.txt';
		const variants = [
			{ relationship: 'parent' as const, sessionTitle: 'Fix login' },
			{ relationship: 'child' as const, sessionTitle: 'Investigate tests' },
			{ relationship: 'child' as const, sessionTitle: 'Investigate tests', parentSessionTitle: '[Fix](command:run)' },
		].map(identity => getSandboxPathGrantConfirmation({ path, access: 'read' }, {
			path: { label: 'unused', fullPath: path, relativePath: 'notes.txt', ...identity },
		}));
		assert.deepStrictEqual(variants.map(value => typeof value.invocationMessage === 'object' ? value.invocationMessage.markdown.split('\n\n')[0] : undefined), [
			'Allow reading `notes.txt` from parent session "Fix login" and retry inside the sandbox.',
			'Allow reading `notes.txt` from child session "Investigate tests" and retry inside the sandbox.',
			'Allow reading `notes.txt` from child session "Investigate tests" of session "\\[Fix\\]\\(command\\:run\\)" and retry inside the sandbox.',
		]);
	});

	test('omits unsupported Workspace scope and keeps the message focused on path access', () => {
		const displays = [false, true].map(available => getSandboxPathGrantConfirmation({ path: '/read', access: 'read' }, undefined, available));
		assert.deepStrictEqual(displays.map(display => ({
			options: display.options?.map(option => option.id),
			message: typeof display.invocationMessage === 'object' ? display.invocationMessage.markdown : display.invocationMessage,
		})), [
			{ options: ['save-session-sandbox-path', 'save-sandbox-path', 'skip'], message: 'Allow read access to `/read` and retry inside the sandbox.' },
			{ options: ['save-session-sandbox-path', 'save-workspace-sandbox-path', 'save-sandbox-path', 'skip'], message: 'Allow read access to `/read` and retry inside the sandbox.' },
		]);
	});
});

suite('getPermissionDisplay — read confirmation title', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const wd = URI.file('/repo/project');

	function readRequest(path: string, requestSandboxBypass?: boolean): PermissionRequest {
		return { kind: 'read', intention: `Read file: ${path}`, path, ...(requestSandboxBypass ? { requestSandboxBypass } : {}) } as PermissionRequest;
	}

	/**
	 * The runtime's unauthorized-path gate reuses the access kind and carries
	 * `paths` rather than the per-kind `path`.
	 */
	function unauthorizedPathGateRequest(...paths: string[]): PermissionRequest {
		return { kind: 'read', intention: 'Read files', paths } as unknown as PermissionRequest;
	}

	test('claims "outside of workspace" only when the path really is outside', () => {
		assert.deepStrictEqual({
			inside: getPermissionDisplay(readRequest('/repo/project/src/app.ts'), wd).confirmationTitle,
			insideDirectory: getPermissionDisplay(readRequest('/repo/project/src'), wd).confirmationTitle,
			outside: getPermissionDisplay(readRequest('/etc/hosts'), wd).confirmationTitle,
			secondRoot: getPermissionDisplay(readRequest('/repo/other/lib.ts'), wd, undefined, [URI.file('/repo/other')]).confirmationTitle,
			outsideEveryRoot: getPermissionDisplay(readRequest('/etc/hosts'), wd, undefined, [URI.file('/repo/other')]).confirmationTitle,
			pathGate: getPermissionDisplay(unauthorizedPathGateRequest('/etc/hosts'), wd).confirmationTitle,
			relative: getPermissionDisplay(readRequest('README.md'), wd).confirmationTitle,
			unknownWorkspace: getPermissionDisplay(readRequest('/repo/project/src/app.ts'), undefined).confirmationTitle,
			sandboxBypass: getPermissionDisplay(readRequest('/repo/project/src/app.ts', true), wd).confirmationTitle,
		}, {
			inside: 'Allow reading file?',
			insideDirectory: 'Allow reading file?',
			outside: 'Allow reading file outside of workspace?',
			secondRoot: 'Allow reading file?',
			outsideEveryRoot: 'Allow reading file outside of workspace?',
			pathGate: 'Allow reading file outside of workspace?',
			relative: 'Allow reading file?',
			unknownWorkspace: 'Allow reading file?',
			sandboxBypass: 'Read file outside the sandbox?',
		});
	});
});

suite('getPermissionDisplay — server tool confirmation', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('uses the plain-language set_workspace confirmation without raw input', () => {
		assert.deepStrictEqual(
			getPermissionDisplay(customToolPermissionRequest('set_workspace', {
				workspaceFolder: '/workspace/app',
				isolation: false,
			})),
			{
				confirmationTitle: 'Change Workspace to app?',
				invocationMessage: 'Change this chat\'s workspace to /workspace/app and make changes directly in that folder? Other chats keep their workspaces.',
				toolInput: undefined,
				permissionKind: AgentPermissionKind.CustomTool,
				permissionPath: undefined,
			},
		);
	});
});

suite('getPermissionDisplay — MCP tool confirmation', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('uses the canonical tool title without changing the permission request', () => {
		const request: PermissionRequest = {
			kind: 'mcp',
			serverName: 'GitHub',
			toolName: 'issue_read',
			toolTitle: 'Read issue',
			readOnly: true,
			args: { issue_number: 123 },
		};
		assert.deepStrictEqual({
			display: getPermissionDisplay(request),
			fallback: getPermissionDisplay({ ...request, toolTitle: '' }).invocationMessage,
			toolName: request.toolName,
		}, {
			display: {
				confirmationTitle: 'Allow tool from GitHub?',
				invocationMessage: 'GitHub: Read issue',
				toolInput: '{"serverName":"GitHub","toolName":"issue_read"}',
				permissionKind: AgentPermissionKind.Mcp,
				permissionPath: undefined,
				mcpServerName: 'GitHub',
			},
			fallback: 'GitHub: issue_read',
			toolName: 'issue_read',
		});
	});

	test('labels a Connector server by its display name while keeping the server identity', () => {
		const serverName = 'github-copilot-connector-9839aae413778b24b512';
		const display = getPermissionDisplay({
			kind: 'mcp',
			serverName,
			serverDisplayName: 'Slack',
			toolName: 'slack_read_thread',
			toolTitle: 'Read thread messages',
			readOnly: true,
		});
		assert.deepStrictEqual({ confirmationTitle: display.confirmationTitle, invocationMessage: display.invocationMessage, mcpServerName: display.mcpServerName }, {
			confirmationTitle: 'Allow tool from Slack?',
			invocationMessage: 'Slack: Read thread messages',
			mcpServerName: serverName,
		});
	});
});

suite('getPermissionDisplay — workflow confirmation', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves the workflow permission kind for auto-approval routing', () => {
		const request: CopilotWorkflowPermissionRequest = {
			approvalKey: 'review-changes',
			canPersistApproval: true,
			description: 'Review the current changes',
			kind: 'workflow',
			name: 'review-changes',
			operation: 'run',
			phases: [{ title: 'Review' }],
		};

		assert.strictEqual(getPermissionDisplay(request).permissionKind, AgentPermissionKind.Workflow);
	});
});

suite('getPermissionDisplay — hook confirmation', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	for (const [toolName, command] of [
		['bash', 'cd /repo/project && echo review-me'],
		['powershell', 'cd /repo/project; echo review-me'],
	]) {
		test(`shows the ${toolName} command and hook reason without changing the request`, () => {
			const request = {
				kind: 'hook',
				toolCallId: 'hook-tool-call',
				toolName,
				toolArgs: { command, description: 'Print a review marker', timeout: 1000 },
				hookMessage: 'Please review this command before it runs.',
			} satisfies PermissionRequest;

			assert.deepStrictEqual({
				display: getPermissionDisplay(request, URI.file('/repo/project')),
				command: request.toolArgs.command,
			}, {
				display: {
					confirmationTitle: 'Run in terminal?',
					invocationMessage: request.hookMessage,
					toolInput: JSON.stringify({ ...request.toolArgs, command: 'echo review-me' }, null, 2),
					permissionKind: 'hook',
					shellCommand: 'echo review-me',
				},
				command,
			});
		});
	}

	test('keeps multiline commands and other working directories intact', () => {
		const toolArgs = { command: 'cd /tmp && echo first\necho second' };
		const display = getPermissionDisplay({
			kind: 'hook', toolName: 'bash', toolArgs, hookMessage: 'Review both commands.',
		}, URI.file('/repo/project'));

		assert.deepStrictEqual({
			input: display.toolInput,
			command: display.shellCommand,
		}, {
			input: JSON.stringify(toolArgs, null, 2),
			command: toolArgs.command,
		});
	});

	test('shows non-shell arguments without the permission envelope', () => {
		assert.deepStrictEqual(getPermissionDisplay({
			kind: 'hook',
			toolName: 'view',
			toolArgs: { path: '/repo/project/README.md' },
			hookMessage: 'Review access to this file.',
		}), {
			confirmationTitle: 'Allow tool call: view?',
			invocationMessage: 'Review access to this file.',
			toolInput: JSON.stringify({ path: '/repo/project/README.md' }, null, 2),
			permissionKind: 'hook',
			shellCommand: undefined,
		});
	});

	test('identifies the gated tool even when the hook reason is generic', () => {
		assert.strictEqual(getPermissionDisplay({
			kind: 'hook', toolName: 'rename_chat', toolArgs: { title: 'Review' }, hookMessage: 'Please review this tool call.',
		}).confirmationTitle, 'Allow tool call: rename_chat?');
	});

	for (const toolName of ['write_bash', 'write_powershell']) {
		for (const command of ['false', '0', 'null', '{}']) {
			test(`preserves structured ${toolName} arguments for ${command}`, () => {
				const toolArgs = { shellId: 'running-shell', command };
				const display = getPermissionDisplay({ kind: 'hook', toolName, toolArgs, hookMessage: 'Review this input.' });
				assert.deepStrictEqual(JSON.parse(display.toolInput!), toolArgs);
			});
		}
	}

	test('treats the hook reason as plain text rather than markdown', () => {
		const hookMessage = '[Review](command:workbench.action.reloadWindow) **before** running <script>alert(1)</script>';
		assert.strictEqual(getPermissionDisplay({
			kind: 'hook', toolName: 'bash', toolArgs: { command: 'echo review-me' }, hookMessage,
		}).invocationMessage, hookMessage);
	});

	for (const hookMessage of [undefined, '', ' \n\t ']) {
		test(`falls back to the tool invocation for ${JSON.stringify(hookMessage)} hook reasons`, () => {
			const shellArgs = { command: 'echo review-me' };
			assert.deepStrictEqual({
				shell: getPermissionDisplay({ kind: 'hook', toolName: 'bash', toolArgs: shellArgs, hookMessage }).invocationMessage,
				other: getPermissionDisplay({ kind: 'hook', toolName: 'my_tool', hookMessage }).invocationMessage,
			}, {
				shell: getInvocationMessage('bash', 'Run Shell Command', shellArgs),
				other: { markdown: 'Allow the model to call `my_tool`?' },
			});
		});
	}

	for (const toolArgs of [undefined, null, 'raw input', ['first', 'second'], { command: 42 }]) {
		test(`handles ${JSON.stringify(toolArgs)} tool arguments without serializing the request`, () => {
			assert.deepStrictEqual({
				withReason: getPermissionDisplay({
					kind: 'hook', toolName: 'bash', toolArgs, hookMessage: 'Review this tool call.',
				}),
				withoutReason: getPermissionDisplay({ kind: 'hook', toolName: 'bash', toolArgs }).invocationMessage,
			}, {
				withReason: {
					confirmationTitle: 'Run in terminal?',
					invocationMessage: 'Review this tool call.',
					toolInput: JSON.stringify(toolArgs, null, 2),
					permissionKind: 'hook',
					shellCommand: undefined,
				},
				withoutReason: getInvocationMessage('bash', getToolDisplayName('bash'), undefined),
			});
		});
	}
});

suite('getPermissionDisplay — cd-prefix stripping', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const wd = URI.file('/repo/project');

	test('strips redundant cd from shell permission request fullCommandText', () => {
		const request = shellPermissionRequest('cd /repo/project && npm test');
		const display = getPermissionDisplay(request, wd);
		assert.strictEqual(display.toolInput, JSON.stringify({ command: 'npm test' }, null, 2));
		assert.strictEqual(display.permissionKind, AgentPermissionKind.Shell);
	});

	test('leaves shell command alone when cd target differs from working directory', () => {
		const request = shellPermissionRequest('cd /tmp && ls');
		const display = getPermissionDisplay(request, wd);
		assert.strictEqual(display.toolInput, JSON.stringify({ command: 'cd /tmp && ls' }, null, 2));
	});

	test('leaves shell command alone when no working directory provided', () => {
		const request = shellPermissionRequest('cd /repo/project && npm test');
		const display = getPermissionDisplay(request, undefined);
		assert.strictEqual(display.toolInput, JSON.stringify({ command: 'cd /repo/project && npm test' }, null, 2));
	});

	test('strips redundant cd from custom-tool shell permission request', () => {
		const request = customToolPermissionRequest('bash', { command: 'cd /repo/project && echo hi' });
		const display = getPermissionDisplay(request, wd);
		assert.strictEqual(display.toolInput, JSON.stringify({ command: 'echo hi' }, null, 2));
		assert.strictEqual(display.permissionKind, AgentPermissionKind.Shell);
	});

	test('does not affect non-shell custom-tool requests', () => {
		const request = customToolPermissionRequest('some_other_tool', { command: 'cd /repo/project && echo hi' });
		const display = getPermissionDisplay(request, wd);
		// Falls through to the generic branch — toolInput is the JSON-stringified args.
		assert.ok(display.toolInput?.includes('cd /repo/project'), `expected unrewritten args, got: ${display.toolInput}`);
		assert.strictEqual(display.permissionKind, AgentPermissionKind.CustomTool);
	});

	test('handles powershell custom-tool with semicolon separator', () => {
		const request = customToolPermissionRequest('powershell', { command: 'cd /repo/project; dir' });
		const display = getPermissionDisplay(request, wd);
		assert.strictEqual(display.toolInput, JSON.stringify({ command: 'dir' }, null, 2));
	});

	test('confirmation title reflects sandbox escalation for shell requests', () => {
		assert.deepStrictEqual({
			sandboxed: getPermissionDisplay(shellPermissionRequest('npm test'), wd).confirmationTitle,
			bypass: getPermissionDisplay(shellPermissionRequest('npm test', true), wd).confirmationTitle,
			permissive: getPermissionDisplay(shellPermissionRequest('npm test', true, true), wd).confirmationTitle,
		}, {
			sandboxed: 'Run in terminal?',
			bypass: 'Run in terminal outside the sandbox?',
			permissive: 'Retry by allowing filesystem access inside the sandbox?',
		});
	});

	test('names the escaped intention in shell confirmation titles', () => {
		const title = (intention: string, requestSandboxBypass?: boolean, requestSandboxPermissive?: boolean) =>
			getPermissionDisplay({ ...shellPermissionRequest('npm test', requestSandboxBypass, requestSandboxPermissive), intention }, wd).confirmationTitle;
		assert.deepStrictEqual({
			sandboxed: title('Run the unit tests'),
			bypass: title('Run the unit tests', true),
			permissive: title('Run the unit tests', true, true),
			escaped: title('Find *.ts files outside node_modules $(alert)'),
			whitespace: title('  Run\n the   unit tests '),
			blank: title(' \n '),
		}, {
			sandboxed: { markdown: 'Run in terminal: Run the unit tests' },
			bypass: { markdown: 'Run in terminal outside the sandbox: Run the unit tests' },
			permissive: { markdown: 'Retry by allowing filesystem access inside the sandbox: Run the unit tests' },
			escaped: { markdown: 'Run in terminal: Find \\*.ts files outside node\\_modules \\\\$\\(alert\\)' },
			whitespace: { markdown: 'Run in terminal: Run the unit tests' },
			blank: 'Run in terminal?',
		});
	});

});

suite('getPermissionDisplay — read permission display', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('URL permission displays expose the normalized URL separately from file paths', () => {
		const display = getPermissionDisplay({ kind: 'url', url: 'https://ExAmPlE.com:443/path', intention: 'Fetch content' });
		assert.deepStrictEqual(display, {
			confirmationTitle: 'Fetch URL?',
			invocationMessage: { markdown: 'Allow fetching web content?' },
			toolInput: '{"url":"https://example.com/path"}',
			permissionKind: AgentPermissionKind.Url,
			permissionUrl: 'https://example.com/path',
		});
	});

	test('uses the view-tool invocation message for read permissions', () => {
		const display = getPermissionDisplay({
			kind: 'read',
			path: '/Users/connor/Downloads/context7-copilot-debug-main.json',
			intention: 'Read file: /Users/connor/Downloads/context7-copilot-debug-main.json',
		}, URI.file('/repo/project'));

		assert.deepStrictEqual({
			invocationMessage: display.invocationMessage,
			toolInput: display.toolInput,
			permissionKind: display.permissionKind,
			permissionPath: display.permissionPath,
		}, {
			invocationMessage: { markdown: 'Read [context7-copilot-debug-main.json](file:///Users/connor/Downloads/context7-copilot-debug-main.json)' },
			toolInput: undefined,
			permissionKind: AgentPermissionKind.Read,
			permissionPath: '/Users/connor/Downloads/context7-copilot-debug-main.json',
		});
	});
});

suite('getPermissionDisplay — write permission display', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('distinguishes creating a file from editing one', () => {
		const request = {
			kind: 'write',
			canOfferSessionApproval: false,
			diff: '',
			fileName: '/repo/project/package.json',
			intention: '',
		} satisfies PermissionRequest;

		assert.deepStrictEqual({
			create: getPermissionDisplay(request, URI.file('/repo/project'), true),
			edit: getPermissionDisplay(request, URI.file('/repo/project'), false),
		}, {
			create: {
				confirmationTitle: 'Create file?',
				invocationMessage: { markdown: 'Create [package.json](file:///repo/project/package.json)' },
				toolInput: '{"path":"/repo/project/package.json"}',
				permissionKind: AgentPermissionKind.Write,
				permissionPath: '/repo/project/package.json',
			},
			edit: {
				confirmationTitle: 'Write file?',
				invocationMessage: { markdown: 'Edit [package.json](file:///repo/project/package.json)' },
				toolInput: '{"path":"/repo/project/package.json"}',
				permissionKind: AgentPermissionKind.Write,
				permissionPath: '/repo/project/package.json',
			},
		});
	});
});

suite('view tool — view_range display', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function invocation(parameters: Record<string, unknown> | undefined): string {
		const result = getInvocationMessage('view', 'View File', parameters);
		return typeof result === 'string' ? result : result.markdown;
	}

	function pastTense(parameters: Record<string, unknown> | undefined): string {
		const result = getPastTenseMessage('view', 'View File', parameters, true);
		return typeof result === 'string' ? result : result.markdown;
	}

	test('renders path-only when view_range is absent', () => {
		assert.ok(invocation({ path: '/repo/file.ts' }).startsWith('Read ['));
		assert.ok(pastTense({ path: '/repo/file.ts' }).startsWith('Read ['));
	});

	test('renders Copilot SDK tool-output reads without exposing the temp path', () => {
		const paths = [
			'/tmp/1786468439523-copilot-tool-output-d115e2.txt',
			'/tmp/1786499016779-copilot-tool-output-44600-1a0a63b8-4548-4fb8-a507-da72473e0556.txt',
			'C:\\Temp\\copilot-tool-output-1786468439523-d115e2.txt',
			'C:\\Temp\\copilot-tool-output-1786499172415-297.txt',
		];
		assert.deepStrictEqual(
			paths.map(path => ({
				invocation: invocation({ path, view_range: [107, 119] }),
				pastTense: pastTense({ path, view_range: [107, 119] }),
			})),
			[
				{ invocation: 'Read tool output', pastTense: 'Read tool output' },
				{ invocation: 'Read tool output', pastTense: 'Read tool output' },
				{ invocation: 'Read tool output', pastTense: 'Read tool output' },
				{ invocation: 'Read tool output', pastTense: 'Read tool output' },
			],
		);
	});

	test('renders "lines X to Y" for a valid two-element range', () => {
		assert.ok(invocation({ path: '/repo/file.ts', view_range: [10, 20] }).endsWith(', lines 10 to 20'));
		assert.ok(pastTense({ path: '/repo/file.ts', view_range: [10, 20] }).endsWith(', lines 10 to 20'));
	});

	test('renders "line X" when start === end', () => {
		assert.ok(invocation({ path: '/repo/file.ts', view_range: [10, 10] }).endsWith(', line 10'));
		assert.ok(pastTense({ path: '/repo/file.ts', view_range: [10, 10] }).endsWith(', line 10'));
	});

	test('renders "line X to the end" for the -1 EOF sentinel', () => {
		assert.ok(invocation({ path: '/repo/file.ts', view_range: [10, -1] }).endsWith(', line 10 to the end'));
		assert.ok(pastTense({ path: '/repo/file.ts', view_range: [10, -1] }).endsWith(', line 10 to the end'));
	});

	test('falls back to path-only for invalid ranges', () => {
		// end < start (and not -1)
		assert.ok(!invocation({ path: '/repo/file.ts', view_range: [20, 10] }).includes(','));
		// negative start
		assert.ok(!invocation({ path: '/repo/file.ts', view_range: [-5, 10] }).includes(','));
		// non-integer
		assert.ok(!invocation({ path: '/repo/file.ts', view_range: [1.5, 10] }).includes(','));
		// wrong arity
		assert.ok(!invocation({ path: '/repo/file.ts', view_range: [10] }).includes(','));
		assert.ok(!invocation({ path: '/repo/file.ts', view_range: [10, 20, 30] }).includes(','));
		// non-array
		assert.ok(!invocation({ path: '/repo/file.ts', view_range: 'whatever' }).includes(','));
	});
});

suite('copilotToolDisplay — built-in tool invocation/past-tense messages', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function invocation(toolName: string, parameters: Record<string, unknown> | undefined): string {
		const result = getInvocationMessage(toolName, getToolDisplayName(toolName), parameters);
		return typeof result === 'string' ? result : result.markdown;
	}

	function pastTense(toolName: string, parameters: Record<string, unknown> | undefined): string {
		const result = getPastTenseMessage(toolName, getToolDisplayName(toolName), parameters, true);
		return typeof result === 'string' ? result : result.markdown;
	}

	test('agent-coordination tools use a single message for both invocation and completion', () => {
		assert.strictEqual(invocation('read_agent', { agent_id: 'math-helper' }), 'Read agent `math-helper`');
		assert.strictEqual(pastTense('read_agent', { agent_id: 'math-helper' }), 'Read agent `math-helper`');
		assert.strictEqual(invocation('write_agent', { agent_id: 'math-helper', message: 'hi' }), 'Write to agent `math-helper`');
		assert.strictEqual(pastTense('write_agent', { agent_id: 'math-helper', message: 'hi' }), 'Write to agent `math-helper`');
	});

	for (const [toolName, verb] of [['read_agent', 'Read agent'], ['write_agent', 'Write to agent']]) {
		test(`uses the subagent chat title in streaming, ready, and completed ${toolName} messages`, () => {
			const agentId = '37241a58-7d95-4763-a3fb-2494dcfcf540';
			const parameters = { agent_id: agentId };
			const resolveAgentName = (id: string) => id === agentId ? 'Profile catalog rendering' : undefined;
			const displayName = getToolDisplayName(toolName);
			const messages = [
				getStreamingInvocationMessage(toolName, displayName, parameters, undefined, resolveAgentName),
				getInvocationMessage(toolName, displayName, parameters, undefined, resolveAgentName),
				getPastTenseMessage(toolName, displayName, parameters, true, undefined, undefined, resolveAgentName),
			].map(message => typeof message === 'string' ? message : message.markdown);

			assert.deepStrictEqual({ messages, parameters }, {
				messages: Array(3).fill(`${verb} \`Profile catalog rendering\``),
				parameters: { agent_id: agentId },
			});
		});
	}

	test('keeps the execution id as the display fallback when the agent name is unknown or blank', () => {
		const names: Record<string, string | undefined> = { 'blank-agent': '   ' };
		assert.deepStrictEqual({
			unknown: getInvocationMessage('read_agent', 'Read Agent', { agent_id: 'unknown-agent' }, undefined, id => names[id]),
			blank: getInvocationMessage('read_agent', 'Read Agent', { agent_id: 'blank-agent' }, undefined, id => names[id]),
		}, {
			unknown: { markdown: 'Read agent `unknown-agent`' },
			blank: { markdown: 'Read agent `blank-agent`' },
		});
	});

	test('extracts subagent task metadata from valid SDK arguments only', () => {
		assert.deepStrictEqual([
			getSubagentMetadata({ agent_type: 'research', name: 'catalog-perf', description: 'Profile catalog rendering' }),
			getSubagentMetadata({ agent_type: false, description: 123 }),
			...[undefined, null, [], 'task', 123].map(getSubagentMetadata),
		], [
			{ agentName: 'research', description: 'Profile catalog rendering' },
			{ agentName: undefined, description: undefined },
			{}, {}, {}, {}, {},
		]);
	});

	test('names each recipient of a multi-agent write without changing routing arguments', () => {
		const names = new Map([['agent-1', 'Renderer reviewer'], ['agent-2', 'Review `permissions`']]);
		const parameters = { agent_ids: ['agent-1', 'agent-2', 'unknown-agent'], message: 'Follow up' };
		const resolveAgentName = (id: string) => names.get(id);
		const messages = [
			getStreamingInvocationMessage('write_agent', 'Write to Agent', parameters, undefined, resolveAgentName),
			getInvocationMessage('write_agent', 'Write to Agent', parameters, undefined, resolveAgentName),
			getPastTenseMessage('write_agent', 'Write to Agent', parameters, true, undefined, undefined, resolveAgentName),
		];
		assert.deepStrictEqual({ messages, parameters }, {
			messages: Array(3).fill({ markdown: 'Write to agents `Renderer reviewer`, `` Review `permissions` ``, `unknown-agent`' }),
			parameters: { agent_ids: ['agent-1', 'agent-2', 'unknown-agent'], message: 'Follow up' },
		});
	});

	test('links known write recipients in streaming, ready, and completed messages', () => {
		const names = new Map([['agent-1', 'Renderer reviewer'], ['agent-2', 'Review [permissions]']]);
		const chats = new Map([['agent-1', 'ahp-chat:/renderer'], ['agent-2', 'ahp-chat:/permissions(a)']]);
		const parameters = { agent_ids: ['agent-1', 'agent-2', 'unknown-agent'], message: 'Follow up' };
		const resolveName = (id: string) => names.get(id);
		const resolveChat = (id: string) => chats.get(id);
		assert.deepStrictEqual([
			getStreamingInvocationMessage('write_agent', 'Write to Agent', parameters, undefined, resolveName, resolveChat),
			getInvocationMessage('write_agent', 'Write to Agent', parameters, undefined, resolveName, resolveChat),
			getPastTenseMessage('write_agent', 'Write to Agent', parameters, true, undefined, undefined, resolveName, undefined, resolveChat),
		], Array(3).fill({ markdown: 'Write to agents [Renderer reviewer](ahp-chat:/renderer), [Review \\[permissions\\]](ahp-chat:/permissions\\(a\\)), `unknown-agent`' }));
	});

	for (const [toolName, verb] of [['read_agent', 'Read agent'], ['write_agent', 'Write to agent']]) {
		test(`links the named child chat in streaming, ready, and completed ${toolName} messages`, () => {
			const parameters = { agent_id: 'agent-1' };
			const resolveName = () => 'Review [permissions]';
			const resolveChat = () => 'ahp-chat:/11111111-1111-5111-8111-111111111111';
			assert.deepStrictEqual([
				getStreamingInvocationMessage(toolName, 'Agent', parameters, undefined, resolveName, resolveChat),
				getInvocationMessage(toolName, 'Agent', parameters, undefined, resolveName, resolveChat),
				getPastTenseMessage(toolName, 'Agent', parameters, true, undefined, undefined, resolveName, undefined, resolveChat),
			], Array(3).fill({ markdown: `${verb} [Review \\[permissions\\]](${resolveChat()})` }));
		});
	}

	test('describes scoped writes and tolerates incomplete streaming recipients', () => {
		assert.deepStrictEqual([
			invocation('write_agent', { scope: 'children' }),
			pastTense('write_agent', { scope: 'siblings' }),
			invocation('write_agent', { agent_ids: ['agent-1'] }),
			invocation('write_agent', { agent_ids: ['', 123, null] }),
			invocation('write_agent', { agent_ids: 'agent-1' }),
			invocation('write_agent', { scope: 'invalid' }),
		], [
			'Write to child agents',
			'Write to sibling agents',
			'Write to agent `agent-1`',
			'Write to agent',
			'Write to agent',
			'Write to agent',
		]);
	});

	test('agent tools fall back to a generic phrase without an agent id', () => {
		assert.strictEqual(invocation('read_agent', {}), 'Read agent');
		assert.strictEqual(pastTense('write_agent', undefined), 'Write to agent');
	});

	test('agent tools ignore a malformed (non-string) agent id instead of throwing', () => {
		// agent_id comes from untrusted JSON, so a non-string must not reach the
		// markdown inline-code formatter (which would throw).
		assert.strictEqual(invocation('read_agent', { agent_id: 123 }), 'Read agent');
		assert.strictEqual(pastTense('write_agent', { agent_id: '' }), 'Write to agent');
	});

	test('list_agents shares one message; task keeps distinct present/past phrases', () => {
		// list_agents is a fast agent-coordination tool: one message.
		assert.strictEqual(invocation('list_agents', {}), 'List agents');
		assert.strictEqual(pastTense('list_agents', {}), 'List agents');
		// task delegates to a (possibly slow) subagent, so it keeps a present-tense invocation.
		assert.strictEqual(invocation('task', {}), 'Delegating task');
		assert.strictEqual(pastTense('task', {}), 'Delegated task');
	});

	test('session history searches show the description, never the SQL, even with incomplete input', () => {
		const toolName = 'session_store_sql';
		const displayName = getToolDisplayName(toolName);
		const parameters = { source: 'local', description: '  Find recent sessions  ', query: 'SELECT * FROM sessions' };
		assert.deepStrictEqual({
			streaming: getStreamingInvocationMessage(toolName, displayName, undefined),
			running: invocation(toolName, parameters),
			completed: pastTense(toolName, parameters),
			blank: pastTense(toolName, { ...parameters, description: '  ' }),
			invalid: invocation(toolName, { ...parameters, description: 42 }),
			failed: getPastTenseMessage(toolName, displayName, parameters, false),
		}, {
			streaming: 'Searching session history',
			running: 'Searching session history: Find recent sessions',
			completed: 'Searched session history: Find recent sessions',
			blank: 'Searched session history',
			invalid: 'Searching session history',
			failed: '"Search Session History" failed',
		});
	});

	test('memory saves show only the subject and ratings do not imply a new save', () => {
		const save = { scope: 'repository', subject: '  Component\nfixtures  ', fact: 'Use the shared fixture runner.' };
		const vote = { scope: 'repository', fact: save.fact, direction: 'upvote', reason: 'Verified in the tests.' };
		assert.deepStrictEqual({
			saving: invocation('store_memory', save),
			saved: pastTense('store_memory', save),
			missing: invocation('store_memory', undefined),
			blank: pastTense('store_memory', { ...save, subject: ' ' }),
			failed: getPastTenseMessage('store_memory', getToolDisplayName('store_memory'), save, false),
			rating: invocation('vote_memory', vote),
			rated: pastTense('vote_memory', vote),
		}, {
			saving: 'Saving to Copilot Memory: Component fixtures',
			saved: 'Saved to Copilot Memory: Component fixtures',
			missing: 'Saving to Copilot Memory',
			blank: 'Saved to Copilot Memory',
			failed: '"Save to Copilot Memory" failed',
			rating: 'Rating an existing memory',
			rated: 'Rated an existing memory',
		});
	});

	test('unhandled tools fall back to just the display name', () => {
		// Known tool with no tailored message: uses its friendly display name.
		assert.strictEqual(invocation('lsp', {}), 'Language Server');
		assert.strictEqual(pastTense('lsp', {}), 'Language Server');
		// Unknown tool: display name is the raw tool name.
		assert.strictEqual(invocation('some_new_tool', {}), 'some_new_tool');
		assert.strictEqual(pastTense('some_new_tool', {}), 'some_new_tool');
	});
});

suite('copilotToolDisplay — streaming edit messages', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function streaming(toolName: string, parameters: unknown, resolvePath?: (path: string) => string): string {
		const result = getStreamingInvocationMessage(toolName, getToolDisplayName(toolName), parameters, resolvePath);
		return typeof result === 'string' ? result : result.markdown;
	}

	function invocation(toolName: string, parameters: Record<string, unknown>): string {
		const result = getInvocationMessage(toolName, getToolDisplayName(toolName), parameters);
		return typeof result === 'string' ? result : result.markdown;
	}

	function completed(toolName: string, parameters: Record<string, unknown>): string {
		const result = getPastTenseMessage(toolName, getToolDisplayName(toolName), parameters, true);
		return typeof result === 'string' ? result : result.markdown;
	}

	test('streams replacement line counts and the target file', () => {
		assert.deepStrictEqual([
			streaming('edit', { path: '/repo/file.ts' }),
			streaming('edit', { path: '/repo/file.ts', old_str: 'one\ntwo' }),
			streaming('edit', { path: '/repo/file.ts', old_str: 'one\ntwo', new_str: 'one\nupdated\nthree' }),
		], [
			'Editing [file.ts](file:///repo/file.ts)',
			'Replacing 2 lines in [file.ts](file:///repo/file.ts)',
			'Replacing 2 lines with 3 lines in [file.ts](file:///repo/file.ts)',
		]);
	});

	test('streams create and insert line counts', () => {
		assert.deepStrictEqual([
			streaming('create', { path: '/repo/new.ts', file_text: 'one\r\ntwo\r\nthree' }),
			streaming('insert', { path: '/repo/file.ts', new_str: 'one\rtwo' }),
		], [
			'Creating [new.ts](file:///repo/new.ts) (3 lines)',
			'Inserting 2 lines in [file.ts](file:///repo/file.ts)',
		]);
	});

	test('uses the str_replace_editor command shape', () => {
		assert.deepStrictEqual([
			streaming('str_replace_editor', { command: 'create', path: '/repo/new.ts', file_text: 'one\ntwo' }),
			streaming('str_replace_editor', { command: 'str_replace', path: '/repo/file.ts', old_str: 'old', new_str: 'new\nvalue' }),
			streaming('str_replace_editor', { command: 'view', path: '/repo/file.ts' }),
		], [
			'Creating [new.ts](file:///repo/new.ts) (2 lines)',
			'Replacing 1 line with 2 lines in [file.ts](file:///repo/file.ts)',
			'Read [file.ts](file:///repo/file.ts)',
		]);
	});

	test('preserves file context after streaming aliases become ready and complete', () => {
		const cases: Array<[toolName: string, parameters: Record<string, unknown>, ready: string, complete: string]> = [
			['str_replace', { path: '/repo/file.ts' }, 'Edit [file.ts](file:///repo/file.ts)', 'Edit [file.ts](file:///repo/file.ts)'],
			['insert', { path: '/repo/file.ts' }, 'Insert text in [file.ts](file:///repo/file.ts)', 'Insert text in [file.ts](file:///repo/file.ts)'],
			['str_replace_editor', { command: 'create', path: '/repo/new.ts' }, 'Create [new.ts](file:///repo/new.ts)', 'Create [new.ts](file:///repo/new.ts)'],
			['str_replace_editor', { command: 'str_replace', path: '/repo/file.ts' }, 'Edit [file.ts](file:///repo/file.ts)', 'Edit [file.ts](file:///repo/file.ts)'],
		];
		assert.deepStrictEqual(cases.map(([toolName, parameters]) => ({
			ready: invocation(toolName, parameters),
			complete: completed(toolName, parameters),
		})), cases.map(([, , ready, complete]) => ({ ready, complete })));
	});

	test('streams raw patch line counts and resolves discovered file paths', () => {
		const patch = [
			'*** Begin Patch',
			'*** Update File: src/file.ts',
			'@@',
			'-old',
			'+new',
			'*** End Patch',
		].join('\n');
		assert.strictEqual(
			streaming('apply_patch', patch, path => `/workspace/${path}`),
			'Generating patch (6 lines) in [file.ts](file:///workspace/src/file.ts)',
		);
	});

	test('ignores malformed partial paths', () => {
		assert.strictEqual(
			streaming('edit', { path: 42, old_str: 'one' }),
			'Replacing 1 line',
		);
	});

	test('falls back to the normal invocation formatter for non-edit tools', () => {
		assert.strictEqual(
			streaming('bash', { command: 'npm test' }),
			'Running `npm test`',
		);
	});
});

// ---- write_/read_ shell tool display ---------------------------------------
//
// Coverage for the secondary shell helpers (write_bash, read_bash, and their
// powershell siblings). These never appear in a permission dialog (they're
// registered with `skipPermission: true` — see copilotShellTools.ts), but they
// still flow through the tool-execution display pipeline.

suite('copilotToolDisplay — write_/read_ shell tools', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('getToolKind', () => {

		test('returns terminal for bash', () => {
			assert.strictEqual(getToolKind('bash'), 'terminal');
		});

		test('returns terminal for powershell', () => {
			assert.strictEqual(getToolKind('powershell'), 'terminal');
		});

		test('returns undefined for write_bash (sending input to a running program, not launching a terminal)', () => {
			assert.strictEqual(getToolKind('write_bash'), undefined);
		});

		test('returns undefined for write_powershell', () => {
			assert.strictEqual(getToolKind('write_powershell'), undefined);
		});

		test('returns undefined for read_bash (reading output, not launching a terminal)', () => {
			assert.strictEqual(getToolKind('read_bash'), undefined);
		});

		test('returns undefined for read_powershell', () => {
			assert.strictEqual(getToolKind('read_powershell'), undefined);
		});

		test('returns subagent for task', () => {
			assert.strictEqual(getToolKind('task'), 'subagent');
		});

		test('returns read for file reads', () => {
			assert.deepStrictEqual([
				getToolKind('view'),
				getToolKind('str_replace_editor', { command: 'view' }),
				getToolKind('str_replace_editor', { command: 'str_replace' }),
			], [
				'read',
				'read',
				undefined,
			]);
		});

		test('returns search for glob', () => {
			assert.strictEqual(getToolKind('glob'), 'search');
		});
	});

	suite('getShellLanguage', () => {

		test('bash returns shellscript', () => {
			assert.strictEqual(getShellLanguage('bash'), 'shellscript');
		});

		test('powershell returns powershell', () => {
			assert.strictEqual(getShellLanguage('powershell'), 'powershell');
		});

		test('write_bash returns shellscript', () => {
			assert.strictEqual(getShellLanguage('write_bash'), 'shellscript');
		});

		test('write_powershell returns powershell', () => {
			assert.strictEqual(getShellLanguage('write_powershell'), 'powershell');
		});

		test('read_bash returns shellscript', () => {
			assert.strictEqual(getShellLanguage('read_bash'), 'shellscript');
		});

		test('read_powershell returns powershell', () => {
			assert.strictEqual(getShellLanguage('read_powershell'), 'powershell');
		});
	});

	suite('getInvocationMessage', () => {

		function getText(msg: ReturnType<typeof getInvocationMessage>): string {
			return typeof msg === 'string' ? msg : msg.markdown;
		}

		test('write_bash with command includes the command text', () => {
			const msg = getInvocationMessage('write_bash', 'Write Shell Input', { command: 'echo hello' });
			assert.ok(getText(msg).includes('echo hello'), `expected 'echo hello' in: ${getText(msg)}`);
		});

		test('write_bash without command returns a non-empty fallback message', () => {
			const msg = getInvocationMessage('write_bash', 'Write Shell Input', undefined);
			assert.ok(getText(msg).length > 0);
			assert.ok(!getText(msg).includes('undefined'));
		});

		test('write_powershell with command includes the command text', () => {
			const msg = getInvocationMessage('write_powershell', 'Write Shell Input', { command: 'Get-Date' });
			assert.ok(getText(msg).includes('Get-Date'), `expected 'Get-Date' in: ${getText(msg)}`);
		});

		test('read_bash returns a non-empty message', () => {
			const msg = getInvocationMessage('read_bash', 'Read Shell Output', undefined);
			assert.strictEqual(getText(msg), 'Reading Terminal');
		});

		test('read_powershell returns a non-empty message', () => {
			const msg = getInvocationMessage('read_powershell', 'Read Shell Output', undefined);
			assert.strictEqual(getText(msg), 'Reading Terminal');
		});

		test('write_bash message differs from bash message (distinct wording)', () => {
			const writeBashMsg = getText(getInvocationMessage('write_bash', 'Write Shell Input', { command: 'echo hi' }));
			const bashMsg = getText(getInvocationMessage('bash', 'Bash', { command: 'echo hi' }));
			// Both include the command, but the surrounding text should differ
			assert.notStrictEqual(writeBashMsg, bashMsg);
		});
	});

	suite('getPastTenseMessage', () => {

		function getText(msg: ReturnType<typeof getPastTenseMessage>): string {
			return typeof msg === 'string' ? msg : msg.markdown;
		}

		test('write_bash with command includes the command text', () => {
			const msg = getPastTenseMessage('write_bash', 'Write Shell Input', { command: 'echo hello' }, true);
			assert.ok(getText(msg).includes('echo hello'), `expected 'echo hello' in: ${getText(msg)}`);
		});

		test('write_bash without command returns a non-empty fallback message', () => {
			const msg = getPastTenseMessage('write_bash', 'Write Shell Input', undefined, true);
			assert.ok(getText(msg).length > 0);
		});

		test('write_powershell with command includes the command text', () => {
			const msg = getPastTenseMessage('write_powershell', 'Write Shell Input', { command: 'Get-Date' }, true);
			assert.ok(getText(msg).includes('Get-Date'), `expected 'Get-Date' in: ${getText(msg)}`);
		});

		test('read_bash success returns a non-empty message', () => {
			const msg = getPastTenseMessage('read_bash', 'Read Shell Output', undefined, true);
			assert.strictEqual(getText(msg), 'Read Terminal');
		});

		test('write_bash failure returns a non-empty error message', () => {
			const msg = getPastTenseMessage('write_bash', 'Write Shell Input', { command: 'echo hello' }, false);
			assert.ok(getText(msg).length > 0);
		});
	});

	suite('feedback comment tools (delegated to the shared server-tool group)', () => {

		function text(msg: ReturnType<typeof getInvocationMessage> | ReturnType<typeof getPastTenseMessage>): string {
			return typeof msg === 'string' ? msg : msg.markdown;
		}

		// Exhaustive per-tool/count coverage lives in serverToolGroups.test.ts.
		// These smoke checks only assert that the Copilot display functions
		// delegate to the shared group instead of falling through to the
		// generic `Using/Used "<tool>"` fallback.
		test('Copilot display delegates to the shared group', () => {
			const listResult = JSON.stringify({ comments: [{ id: 'a' }, { id: 'b' }] });
			assert.deepStrictEqual({
				displayName: getToolDisplayName('listComments'),
				invoke: text(getInvocationMessage('listComments', 'List Comments', undefined)),
				past: text(getPastTenseMessage('listComments', 'List Comments', undefined, true, listResult)),
			}, {
				displayName: 'List Comments',
				invoke: 'List comments',
				past: 'List comments',
			});
		});

		test('failed feedback tool still uses the generic failure message', () => {
			assert.strictEqual(text(getPastTenseMessage('listComments', 'List Comments', undefined, false)), '"List Comments" failed');
		});
	});

	suite('getToolInputString', () => {

		for (const toolName of ['bash', 'powershell']) {
			test(`${toolName} preserves shell arguments including description`, () => {
				const parameters = { command: 'echo hello\npwd', description: 'Inspect the workspace', timeout: 1000 };
				assert.strictEqual(getToolInputString(toolName, parameters, undefined), JSON.stringify(parameters, null, 2));
			});
		}

		test('write_bash extracts command field', () => {
			assert.strictEqual(getToolInputString('write_bash', { command: 'echo hello' }, undefined), 'echo hello');
		});

		test('write_powershell extracts command field', () => {
			assert.strictEqual(getToolInputString('write_powershell', { command: 'Get-Date' }, undefined), 'Get-Date');
		});

		test('write_bash falls back to rawArguments when no command field', () => {
			assert.strictEqual(getToolInputString('write_bash', {}, '{"command":"echo hello"}'), '{"command":"echo hello"}');
		});

		test('write_bash returns undefined when both parameters and rawArguments are absent', () => {
			assert.strictEqual(getToolInputString('write_bash', undefined, undefined), undefined);
		});

		test('read_bash with no parameters returns undefined', () => {
			assert.strictEqual(getToolInputString('read_bash', undefined, undefined), undefined);
		});
	});
});

suite('skill events', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('does not link empty or root skill paths', () => {
		assert.deepStrictEqual(['', ' ', '/'].map(path => {
			const skill = synthesizeSkillToolCall({ name: 'plan', path, content: '' }, 'skill-event');
			return { invocationMessage: skill.invocationMessage, pastTenseMessage: skill.pastTenseMessage };
		}), [
			{ invocationMessage: { markdown: 'Read skill plan' }, pastTenseMessage: { markdown: 'Read skill plan' } },
			{ invocationMessage: { markdown: 'Read skill plan' }, pastTenseMessage: { markdown: 'Read skill plan' } },
			{ invocationMessage: { markdown: 'Read skill plan' }, pastTenseMessage: { markdown: 'Read skill plan' } },
		]);
	});

	test('never treats an unresolved MCP skill as a file or exposes its qualified name', () => {
		const name = 'mcp1:6673:0123456789abcdef';
		const withOrigin = synthesizeSkillToolCall({ name, path: '/not-a-skill', content: '', mcpOrigin: { serverName: 'fs', uri: 'skill://review/SKILL.md' } }, 'with-origin');
		const withoutOrigin = synthesizeSkillToolCall({ name, path: '', content: '', source: 'mcp' }, 'without-origin');
		assert.deepStrictEqual({
			withOrigin: withOrigin.invocationMessage,
			withoutOrigin: withoutOrigin.invocationMessage,
		}, {
			withOrigin: { markdown: 'Read skill fs:review' },
			withoutOrigin: { markdown: 'Read skill' },
		});
	});

	test('SDK skills have no source links while disk skills remain openable', () => {
		assert.deepStrictEqual([
			synthesizeSkillToolCall({ name: 'troubleshoot', source: 'sdk', path: '/skill/troubleshoot', content: '' }, 'sdk').invocationMessage,
			synthesizeSkillToolCall({ name: 'troubleshoot', source: 'personal', path: '/user/skills/troubleshoot/SKILL.md', content: '' }, 'disk').invocationMessage,
			synthesizeSkillToolCall({ name: 'other', source: 'sdk', path: '', content: '' }, 'other').invocationMessage,
		], [
			{ markdown: 'Read skill troubleshoot' },
			{ markdown: 'Read skill [troubleshoot](file:///user/skills/troubleshoot/SKILL.md)' },
			{ markdown: 'Read skill other' },
		]);
	});

	test('hides the raw `skill` tool call and synthesizes a tool-start/complete pair from `skill.invoked`', () => {
		const withPath = synthesizeSkillToolCall(
			{ name: 'plan', path: '/abs/repo/skills/plan/SKILL.md', content: '' },
			'evt-123',
		);
		const withoutEventId = synthesizeSkillToolCall(
			{ name: 'plan', path: '/abs/repo/skills/plan/SKILL.md', content: '' },
			undefined,
		);

		assert.deepStrictEqual({
			skillIsHidden: isHiddenTool('skill'),
			withPathToolCallId: withPath.toolCallId,
			withPathToolName: withPath.toolName,
			withPathDisplayName: withPath.displayName,
			withPathInvocation: withPath.invocationMessage,
			withPathPastTense: withPath.pastTenseMessage,
			toolInput: withPath.toolInput,
			withoutEventIdToolCallId: withoutEventId.toolCallId,
			withoutEventIdInvocation: withoutEventId.invocationMessage,
			withoutEventIdPastTense: withoutEventId.pastTenseMessage,
		}, {
			skillIsHidden: true,
			withPathToolCallId: 'synth-skill-evt-123',
			withPathToolName: 'skill',
			withPathDisplayName: 'Read Skill',
			withPathInvocation: { markdown: 'Read skill [plan](file:///abs/repo/skills/plan/SKILL.md)' },
			withPathPastTense: { markdown: 'Read skill [plan](file:///abs/repo/skills/plan/SKILL.md)' },
			toolInput: '{"skill":"plan"}',
			withoutEventIdToolCallId: 'synth-skill--15753539',
			withoutEventIdInvocation: { markdown: 'Read skill [plan](file:///abs/repo/skills/plan/SKILL.md)' },
			withoutEventIdPastTense: { markdown: 'Read skill [plan](file:///abs/repo/skills/plan/SKILL.md)' },
		});
	});
});

suite('rg / grep search tool display', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function text(msg: ReturnType<typeof getInvocationMessage>): string {
		return typeof msg === 'string' ? msg : msg.markdown;
	}

	test('rg uses one stable search message', () => {
		const inv = text(getInvocationMessage('rg', 'Search', { pattern: 'foo' }));
		const past = text(getPastTenseMessage('rg', 'Search', { pattern: 'foo' }, true));
		assert.deepStrictEqual({ inv, past }, {
			inv: 'Search for `foo`',
			past: 'Search for `foo`',
		});
	});

	test('rg without a pattern falls back to a generic search message (not the raw tool name)', () => {
		const inv = text(getInvocationMessage('rg', 'Search', undefined));
		assert.strictEqual(inv, 'Search files');
	});

	test('grep uses one stable search message', () => {
		const inv = text(getInvocationMessage('grep', 'Search', { pattern: 'bar' }));
		const past = text(getPastTenseMessage('grep', 'Search', { pattern: 'bar' }, true));
		assert.deepStrictEqual({ inv, past }, {
			inv: 'Search for `bar`',
			past: 'Search for `bar`',
		});
	});

	test('getToolInputString preserves arguments for both grep and rg', () => {
		assert.deepStrictEqual(['grep', 'rg'].map(toolName => getToolInputString(toolName, { pattern: 'abc', path: '/repo' }, undefined)), [
			JSON.stringify({ pattern: 'abc', path: '/repo' }, null, 2),
			JSON.stringify({ pattern: 'abc', path: '/repo' }, null, 2),
		]);
	});
});

suite('web_fetch tool display', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function text(msg: ReturnType<typeof getInvocationMessage> | ReturnType<typeof getPastTenseMessage>): string {
		return typeof msg === 'string' ? msg : msg.markdown;
	}

	test('uses the fetched URL for invocation and completion messages', () => {
		const parameters = { url: 'https://example.com/docs' };
		assert.deepStrictEqual({
			invocation: text(getInvocationMessage('web_fetch', 'Fetch Web Content', parameters)),
			pastTense: text(getPastTenseMessage('web_fetch', 'Fetch Web Content', parameters, true)),
			input: getToolInputString('web_fetch', parameters, undefined),
		}, {
			invocation: 'Fetching [https://example.com/docs](https://example.com/docs)',
			pastTense: 'Fetched [https://example.com/docs](https://example.com/docs)',
			input: JSON.stringify(parameters, null, 2),
		});
	});

	test('falls back to generic URL wording when the URL is absent', () => {
		assert.deepStrictEqual({
			invocation: text(getInvocationMessage('web_fetch', 'Fetch Web Content', undefined)),
			pastTense: text(getPastTenseMessage('web_fetch', 'Fetch Web Content', undefined, true)),
			failure: text(getPastTenseMessage('web_fetch', 'Fetch Web Content', { url: 'https://example.com/docs' }, false)),
		}, {
			invocation: 'Fetching URL',
			pastTense: 'Fetched URL',
			failure: '"Fetch Web Content" failed',
		});
	});
});

suite('search tool display', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function text(msg: ReturnType<typeof getInvocationMessage> | ReturnType<typeof getPastTenseMessage>): string {
		return typeof msg === 'string' ? msg : msg.markdown;
	}

	test('web search has progress wording while code search stays stable', () => {
		assert.deepStrictEqual({
			webInvocation: text(getInvocationMessage('web_search', 'Web Search', { query: 'VS Code tests' })),
			webComplete: text(getPastTenseMessage('web_search', 'Web Search', { query: 'VS Code tests' }, true)),
			codeInvocation: text(getInvocationMessage('search_code_subagent', 'Search Code', { query: 'tool display mapping' })),
			codeComplete: text(getPastTenseMessage('search_code_subagent', 'Search Code', { query: 'tool display mapping' }, true)),
		}, {
			webInvocation: 'Searching the web for `VS Code tests`',
			webComplete: 'Searched the web for `VS Code tests`',
			codeInvocation: 'Search code for `tool display mapping`',
			codeComplete: 'Search code for `tool display mapping`',
		});
	});

	test('native lexical search uses search grouping and query-aware messages', () => {
		const displayName = getToolDisplayName('lexical_code_search', { toolTitle: 'GitHub Code Search' });
		const parameters = { query: 'authentication middleware' };
		assert.deepStrictEqual({
			displayName,
			kind: getToolKind('lexical_code_search'),
			invocation: text(getInvocationMessage('lexical_code_search', displayName, parameters)),
			complete: text(getPastTenseMessage('lexical_code_search', displayName, parameters, true)),
		}, {
			displayName: 'GitHub Code Search',
			kind: 'search',
			invocation: 'Search code for `authentication middleware`',
			complete: 'Search code for `authentication middleware`',
		});
	});
});

suite('sql tool display', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function text(msg: ReturnType<typeof getInvocationMessage> | ReturnType<typeof getPastTenseMessage>): string {
		return typeof msg === 'string' ? msg : msg.markdown;
	}

	test('uses the SQL description for invocation and completion messages', () => {
		const parameters = { description: 'Insert agent host study todos', query: 'INSERT INTO todos (title) VALUES (\'Read terminal activation docs\')' };
		assert.strictEqual(text(getInvocationMessage('sql', 'Execute SQL', parameters)), 'Insert agent host study todos');
		assert.strictEqual(text(getPastTenseMessage('sql', 'Execute SQL', parameters, true)), 'Insert agent host study todos');
	});

	test('falls back to generic SQL wording when description is absent', () => {
		assert.strictEqual(text(getInvocationMessage('sql', 'Execute SQL', { query: 'SELECT 1' })), 'Execute SQL query');
		assert.strictEqual(text(getPastTenseMessage('sql', 'Execute SQL', { query: 'SELECT 1' }, true)), 'Execute SQL query');
	});
});

suite('apply_patch tool display', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function text(msg: ReturnType<typeof getInvocationMessage>): string {
		return typeof msg === 'string' ? msg : msg.markdown;
	}

	const singleFilePatch = [
		'*** Begin Patch',
		'*** Update File: /repo/src/foo.ts',
		'@@',
		'-old',
		'+new',
		'*** End Patch',
	].join('\n');

	const multiFilePatch = [
		'*** Begin Patch',
		'*** Update File: /repo/src/foo.ts',
		'@@',
		'-old',
		'+new',
		'*** Add File: /repo/src/bar.ts',
		'+hello',
		'*** Delete File: /repo/src/baz.ts',
		'*** End Patch',
	].join('\n');

	test('renders a clickable file link for a single-file patch', () => {
		const inv = text(getInvocationMessage('apply_patch', 'Patch', { input: singleFilePatch }));
		const past = text(getPastTenseMessage('apply_patch', 'Patch', { input: singleFilePatch }, true));
		assert.deepStrictEqual({ inv, past }, {
			inv: 'Edit [foo.ts](file:///repo/src/foo.ts)',
			past: 'Edit [foo.ts](file:///repo/src/foo.ts)',
		});
	});

	test('lists every affected file for a multi-file patch', () => {
		const inv = text(getInvocationMessage('apply_patch', 'Patch', { input: multiFilePatch }));
		const past = text(getPastTenseMessage('apply_patch', 'Patch', { input: multiFilePatch }, true));
		assert.deepStrictEqual({ inv, past }, {
			inv: 'Edit [foo.ts](file:///repo/src/foo.ts), [bar.ts](file:///repo/src/bar.ts), [baz.ts](file:///repo/src/baz.ts)',
			past: 'Edit [foo.ts](file:///repo/src/foo.ts), [bar.ts](file:///repo/src/bar.ts), [baz.ts](file:///repo/src/baz.ts)',
		});
	});

	test('falls back to a generic message when the patch body is missing or unparseable', () => {
		assert.strictEqual(getInvocationMessage('apply_patch', 'Patch', undefined), 'Edit files');
		assert.strictEqual(getInvocationMessage('apply_patch', 'Patch', { input: 'not a patch' }), 'Edit files');
		assert.strictEqual(getPastTenseMessage('apply_patch', 'Patch', undefined, true), 'Edit files');
	});

	test('also accepts the patch text under the `patch` parameter (CLI shape)', () => {
		const inv = text(getInvocationMessage('apply_patch', 'Patch', { patch: singleFilePatch }));
		assert.strictEqual(inv, 'Edit [foo.ts](file:///repo/src/foo.ts)');
	});

	test('git_apply_patch shares the same display path', () => {
		const inv = text(getInvocationMessage('git_apply_patch', 'Patch', { input: singleFilePatch }));
		const past = text(getPastTenseMessage('git_apply_patch', 'Patch', { input: singleFilePatch }, true));
		assert.deepStrictEqual({ inv, past }, {
			inv: 'Edit [foo.ts](file:///repo/src/foo.ts)',
			past: 'Edit [foo.ts](file:///repo/src/foo.ts)',
		});
	});

	test('failure still routes through the generic failed message', () => {
		assert.strictEqual(getPastTenseMessage('apply_patch', 'Patch', { input: singleFilePatch }, false), '"Patch" failed');
	});

	test('getEditFilePaths returns every affected file from a patch body', () => {
		assert.deepStrictEqual(getEditFilePaths({ input: singleFilePatch }), ['/repo/src/foo.ts']);
		assert.deepStrictEqual(getEditFilePaths({ input: multiFilePatch }), ['/repo/src/foo.ts', '/repo/src/bar.ts', '/repo/src/baz.ts']);
		assert.deepStrictEqual(getEditFilePaths({ patch: multiFilePatch }), ['/repo/src/foo.ts', '/repo/src/bar.ts', '/repo/src/baz.ts']);
		assert.deepStrictEqual(getEditFilePaths(JSON.stringify({ input: multiFilePatch })), ['/repo/src/foo.ts', '/repo/src/bar.ts', '/repo/src/baz.ts']);
		assert.deepStrictEqual(getEditFilePaths({ path: '/repo/src/edit.ts' }), ['/repo/src/edit.ts']);
		assert.deepStrictEqual(getEditFilePaths({ input: 'not a patch' }), []);
		assert.deepStrictEqual(getEditFilePaths(undefined), []);
		// SDK custom-tool format: arguments arrive as a raw V4A patch string,
		// not as a JSON object — exercise the string fallback path.
		assert.deepStrictEqual(getEditFilePaths(multiFilePatch), ['/repo/src/foo.ts', '/repo/src/bar.ts', '/repo/src/baz.ts']);
		assert.deepStrictEqual(getEditFilePaths(singleFilePatch), ['/repo/src/foo.ts']);
	});
});

suite('getToolIntention', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the description argument of shell tools, and ignores non-shell tools', () => {
		assert.deepStrictEqual({
			bash: getToolIntention('bash', { command: 'ls', description: 'List files' }),
			powershell: getToolIntention('powershell', { command: 'Get-ChildItem', description: 'List files' }),
			shellNoDescription: getToolIntention('bash', { command: 'ls' }),
			shellEmptyDescription: getToolIntention('bash', { command: 'ls', description: '' }),
			// The `task` (subagent) tool also has a `description` argument, but it is
			// the subagent task description, not a shell intention — must be ignored.
			taskTool: getToolIntention('task', { description: 'Explore the codebase' }),
			viewTool: getToolIntention('view', { path: '/repo/file.ts', description: 'why' }),
			noArgs: getToolIntention('bash', undefined),
		}, {
			bash: 'List files',
			powershell: 'List files',
			shellNoDescription: undefined,
			shellEmptyDescription: undefined,
			taskTool: undefined,
			viewTool: undefined,
			noArgs: undefined,
		});
	});

	test('prefers nonblank SDK intention summaries for every tool', () => {
		assert.deepStrictEqual([
			getToolIntention('bash', { command: 'ls', description: 'Fallback' }, '  List project files \n'),
			getToolIntention('powershell', { command: 'Get-ChildItem' }, 'List project files'),
			getToolIntention('view', { path: '/repo/file.ts' }, 'Understand the entry point'),
			getToolIntention('bash', { command: 'ls', description: 'Fallback' }, ' \n'),
			getToolIntention('view', { path: '/repo/file.ts' }, ''),
		], [
			'List project files',
			'List project files',
			'Understand the entry point',
			'Fallback',
			undefined,
		]);
	});
});
