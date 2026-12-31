/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Pins every field of the model request body the bundled Copilot CLI sends per
 * model.
 *
 * The prompt is compiled into the SDK-owned Copilot runtime and only becomes
 * observable when the runtime serializes it onto the wire, so it is read off a
 * *replayed* turn — deterministic and tokenless. Recording is the
 * nondeterministic direction: it reaches live CAPI for the model catalog and
 * experiment assignment, either of which moves the prompt for reasons this
 * repository does not own, so a recording run never produces a baseline.
 *
 * A diff means the CLI changed (an SDK bump) or the host changed what it hands
 * the CLI. See the README's "Prompt snapshots" section for what is elided and
 * how to add a model.
 *
 * Run, then accept a new baseline and review the diff:
 *   ./scripts/test-integration.sh --run <this file>
 *   AGENT_HOST_UPDATE_AHP_SNAPSHOTS=1 ./scripts/test-integration.sh --run <this file>
 */

import assert from 'assert';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { rm } from 'fs/promises';
import { tmpdir } from 'os';
import { delimiter, join } from '../../../../../../base/common/path.js';
import { isWindows } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { assertSnapshot } from '../../../../../../base/test/common/snapshot.js';
import { CopilotCliConfigKey } from '../../../../common/copilotCliConfig.js';
import { ActionType } from '../../../../common/state/sessionActions.js';
import { MessageKind, ROOT_STATE_URI, ToolCallConfirmationReason } from '../../../../common/state/sessionState.js';
import { AgentHostE2EServerLease, createRealSession } from '../harness/agentHostE2ETestHarness.js';
import {
	AgentHostUpdateAhpSnapshotsEnvVar, AgentHostUpdateSnapshotsEnvVar, snapshotPathForTest,
} from '../harness/ahpSnapshot.js';
import { TestProtocolClient, defaultChatChannel } from '../../serverIntegrationTestHelpers.js';
import { COPILOT_CONFIG } from './copilotTestConfiguration.js';
import { createTestDirectory } from '../harness/testDirectories.js';
import { withAgentHostE2ESnapshotDiagnostics } from '../harness/agentHostE2EDiagnostics.js';

/** Only the replay-scoped flag accepts a baseline; the other one implies recording. */
const UPDATE_SNAPSHOTS = process.env[AgentHostUpdateAhpSnapshotsEnvVar] === '1';
const RECORDING = process.env[AgentHostUpdateSnapshotsEnvVar] === '1'
	|| process.env['AGENT_HOST_REPLAY_RECORD'] === '1';

/**
 * Includes the model families covered by the extension's `agentPrompt.spec.tsx`
 * plus newer families supported by the Agent Host. Several families share a
 * baseline, but they are kept per family so a future divergence names the family
 * that introduced it.
 *
 * Adding one takes an entry here, an entry in `capiStubs.ts` (a model missing
 * from `/models` is rejected before the CLI builds a request), a fixture in
 * `captures/`, and a committed baseline.
 *
 * `gpt-4.1` and `grok-code-fast-1` are absent because the CLI issues no model
 * request for either under replay. No unselected entry is pinned: the CLI would
 * rank the stub catalog itself, making the baseline a property of the fixture.
 */
const SNAPSHOT_MODELS = [
	'gpt-5',
	'gpt-5-mini',
	'gpt-5-codex',
	'gpt-5.1',
	'gpt-5.1-codex',
	'gpt-5.1-codex-mini',
	'gpt-5.6-sol',
	'gpt-5.6-luna',
	'gpt-5.6-terra',
	'claude-haiku-4.5',
	'claude-sonnet-4.5',
	'claude-opus-4.5',
	'claude-sonnet-4.6',
	'claude-opus-4.6',
	'claude-opus-4.7',
	'claude-sonnet-5',
	'claude-opus-5',
	'claude-opus-5.5',
	'gemini-2.0-flash',
] as const;

/**
 * Every tool definition the model receives on a replayed turn, in wire order.
 * Each entry costs input tokens on every request and, for the per-session cache
 * block, is paid again whenever the set changes, so this list is a reviewed
 * budget rather than a mirror of the baseline. Tool search is on, so only Claude
 * models receive the deferred tools, marked `defer_loading`; the others get just
 * the search tool. A new server tool fails here for Claude until it is added to
 * `HOST_SERVER_TOOL_NAMES`, and for every model when it is not deferred.
 * `test/node/serverToolGroups.test.ts` and `test/node/toolSearchDeferral.test.ts`
 * check the deferral itself. A runtime built-in adopted into
 * `COPILOT_ENABLED_BUILTIN_TOOL_NAMES` fails here until it is added below too.
 * See `src/vs/platform/agentHost/AGENTS.md` §9.
 */
const RUNTIME_TOOL_NAMES = ['bash', 'read_bash', 'stop_bash', 'list_bash', 'view', 'create', 'edit', 'web_fetch', 'skill', 'ask_user', 'sql', 'session_store_sql', 'read_agent', 'list_agents', 'write_agent', 'read_resource', 'grep', 'glob', 'task'] as const;
/** The Codex and GPT 5.6 families get the patch-based editing profile instead of `create`/`edit`/`grep`. */
const RUNTIME_PATCH_PROFILE_TOOL_NAMES = ['bash', 'read_bash', 'stop_bash', 'list_bash', 'apply_patch', 'view', 'web_fetch', 'skill', 'ask_user', 'sql', 'session_store_sql', 'read_agent', 'list_agents', 'write_agent', 'read_resource', 'rg', 'glob', 'task'] as const;
/** Sent only to Claude models, which load deferred tools natively from the full list. */
const HOST_SERVER_TOOL_NAMES = [
	'addComment', 'listComments', 'replyToComment', 'deleteComments', 'resolveComments', 'viewUnreviewedComments',
	'list_sessions', 'get_current_session', 'set_workspace', 'create_session', 'archive_chat', 'send_message', 'get_session_context', 'delete_session',
	'isolate_session', 'checkout_pr_session',
] as const;
/** The deferred routing proxy for the runtime's own GitHub MCP server. The suffix hashes its configuration. */
const GITHUB_MCP_ROUTE_TOOL_NAME = 'mcp_route_github-mcp-server_09ade44553024afc';

function expectedModelFacingToolNames(model: typeof SNAPSHOT_MODELS[number]): readonly string[] {
	const runtimeTools = model.includes('codex') || model.startsWith('gpt-5.6') ? RUNTIME_PATCH_PROFILE_TOOL_NAMES : RUNTIME_TOOL_NAMES;
	if (model.startsWith('claude')) {
		return [...runtimeTools, GITHUB_MCP_ROUTE_TOOL_NAME, ...HOST_SERVER_TOOL_NAMES, 'tool_search_tool'];
	}
	return model.startsWith('gpt-5.6') ? ['tool_search', ...runtimeTools] : [...runtimeTools, 'tool_search_tool'];
}

suite('Agent Host E2E — Copilot prompts', function () {

	let client: TestProtocolClient;
	let lease: AgentHostE2EServerLease | undefined;
	let toolsDirectory: string | undefined;
	const createdSessions: string[] = [];
	const tempDirs: string[] = [];

	suiteSetup(function () {
		toolsDirectory = createTestDirectory(join(tmpdir(), 'copilot-prompt-tools-'));
		// Pin discovery so the runtime's gh guidance does not depend on worker-installed tools.
		writeFileSync(join(toolsDirectory, isWindows ? 'gh.cmd' : 'gh'), isWindows
			? '@echo off\r\necho Unexpected gh invocation in prompt snapshot test 1>&2\r\nexit /b 1\r\n'
			: '#!/bin/sh\necho "Unexpected gh invocation in prompt snapshot test" >&2\nexit 1\n', { mode: 0o755 });
		lease = new AgentHostE2EServerLease(COPILOT_CONFIG, { env: { PATH: `${toolsDirectory}${delimiter}${process.env.PATH ?? ''}` } });
	});

	setup(async function () {
		this.timeout(60_000);
		if (!lease) {
			throw new Error('Lease not initialized');
		}
		({ client } = await lease.acquire(this.currentTest?.title ?? 'unknown'));
	});

	teardown(async function () {
		this.timeout(90_000);
		if (!lease) {
			throw new Error('Lease not initialized');
		}
		// A failed test can leave a mid-turn session that wedges the shared host,
		// cascading into the next model; restart it rather than reusing it.
		const failed = this.currentTest?.state === 'failed';
		if (failed) {
			lease.dumpRuntimeLogsOnFailure(this.currentTest?.title ?? 'unknown');
		}
		try {
			await lease.release(createdSessions, failed);
		} finally {
			for (const dir of tempDirs) {
				try { await rm(dir, { recursive: true, force: true }); } catch { /* best effort */ }
			}
			tempDirs.length = 0;
		}
	});

	suiteTeardown(async function () {
		this.timeout(30_000);
		try {
			await lease?.dispose();
		} finally {
			for (const dir of tempDirs) {
				try { await rm(dir, { recursive: true, force: true }); } catch { /* best effort */ }
			}
			tempDirs.length = 0;
			if (toolsDirectory) {
				await rm(toolsDirectory, { recursive: true, force: true });
			}
		}
	});

	for (const model of SNAPSHOT_MODELS) {
		// POSIX-only: the Windows prompt carries PowerShell-only sections rather
		// than being a renaming of this one, and one is gated on a machine probe.
		// SDK drift is provider-wide, so POSIX runners already catch it. See
		// KNOWN_ISSUES.md.
		(process.platform === 'win32' ? test.skip : test)(model, async function () {
			this.timeout(120_000);

			const workspaceDir = createTestDirectory(`${tmpdir()}/ahp-prompt-snap-`);
			tempDirs.push(workspaceDir);
			mkdirSync(join(workspaceDir, '.github'));
			writeFileSync(join(workspaceDir, '.github', 'copilot-instructions.md'), 'COPILOT_PROMPT_WORKSPACE_INSTRUCTIONS');
			writeFileSync(join(workspaceDir, 'AGENTS.md'), 'COPILOT_PROMPT_WORKSPACE_AGENTS');

			const sessionUri = await createRealSession(client, COPILOT_CONFIG, `prompt-snap-${model}`, createdSessions, URI.file(workspaceDir));
			await driveTurnWithModel(client, sessionUri, model);

			// Taking the last keeps this meaningful if the CLI inserts a preflight request.
			const body = lease!.observedModelRequestBodies.at(-1);
			assert.ok(body, 'no model request body was captured — the turn never reached the model');
			const request = JSON.parse(body) as IWireRequest;
			const systemPrompt = readSystemPrompt(request);
			assert.deepStrictEqual({
				copilotInstructions: systemPrompt.includes('COPILOT_PROMPT_WORKSPACE_INSTRUCTIONS'),
				agentsInstructions: systemPrompt.includes('COPILOT_PROMPT_WORKSPACE_AGENTS'),
			}, { copilotInstructions: true, agentsInstructions: true });
			// Recording uses live model profiles and experiment assignments (for example
			// the allow-listed `execution_subagent`), so the inventory is pinned in replay only.
			if (!RECORDING) {
				assert.deepStrictEqual(
					request.tools?.map(tool => tool.name ?? tool.type),
					expectedModelFacingToolNames(model),
					'The model-facing tool set changed. A new host server tool: add it to HOST_SERVER_TOOL_NAMES in this file and keep it deferred; only Claude models receive deferred tools, and serverToolGroups.test.ts checks their deferral. A new runtime built-in: the default fix is to leave it off the built-in allow-list (add it to KNOWN_LEFT_OFF in providerIntegration/copilotBuiltinToolAllowlist.integrationTest.ts). If the runtime renamed a tool listed here, replace the old name with the new one. Adopting a new runtime built-in is a decision for the tool budget owners (see src/vs/platform/agentHost/AGENTS.md §9).',
				);
			}

			await assertPromptSnapshot(this.test!, formatPromptSnapshot(body));
		});
	}

	// The rendered Windows system message has separate PowerShell-only sections,
	// so keep this prompt-shape assertion on the same POSIX scope as the snapshots.
	(process.platform === 'win32' ? test.skip : test)('skill character budget caps descriptions while keeping all skills available', async function () {
		this.timeout(120_000);

		const workspaceDir = createTestDirectory(`${tmpdir()}/ahp-skill-budget-`);
		tempDirs.push(workspaceDir);
		for (let index = 0; index < 40; index++) {
			const name = `budget-skill-${String(index).padStart(2, '0')}`;
			const skillDirectory = join(workspaceDir, '.github', 'skills', name);
			mkdirSync(skillDirectory, { recursive: true });
			writeFileSync(join(skillDirectory, 'SKILL.md'), [
				'---',
				`name: ${name}`,
				`description: BUDGET_SKILL_DESCRIPTION_${String(index).padStart(2, '0')}_${'x'.repeat(900)}`,
				'---',
				'Use this skill when measuring the skill menu character budget.',
			].join('\n'));
		}

		const defaultBudgetSessionUri = await createRealSession(
			client,
			COPILOT_CONFIG,
			'skill-char-budget-default',
			createdSessions,
			URI.file(workspaceDir),
			undefined,
			async () => setSkillCharBudget(client, 15_000, 10_000),
		);
		await driveTurnWithModel(client, defaultBudgetSessionUri, 'gpt-5.6-sol');
		const defaultBudgetBody = lease!.observedModelRequestBodies.at(-1);
		assert.ok(defaultBudgetBody, 'no model request body was captured for the 15000-character budget');
		const defaultBudgetCounts = countIncludedBudgetSkills(defaultBudgetBody);

		const peer = await lease!.connectClient();
		let configuredBudgetCounts: ReturnType<typeof countIncludedBudgetSkills>;
		try {
			const configuredBudgetSessionUri = await createRealSession(
				peer,
				COPILOT_CONFIG,
				'skill-char-budget-configured',
				createdSessions,
				URI.file(workspaceDir),
				undefined,
				async () => setSkillCharBudget(peer, 25_000, 10_001),
			);
			await driveTurnWithModel(peer, configuredBudgetSessionUri, 'gpt-5.6-sol');
			const configuredBudgetBody = lease!.observedModelRequestBodies.at(-1);
			assert.ok(configuredBudgetBody, 'no model request body was captured for the 25000-character budget');
			configuredBudgetCounts = countIncludedBudgetSkills(configuredBudgetBody);
		} finally {
			peer.close();
		}

		assert.deepStrictEqual({
			default15000Budget: defaultBudgetCounts,
			configured25000Budget: configuredBudgetCounts,
		}, {
			default15000Budget: { skills: 40, descriptions: 14 },
			configured25000Budget: { skills: 40, descriptions: 23 },
		});
	});
});

function setSkillCharBudget(c: TestProtocolClient, budget: number, clientSeq: number): void {
	c.dispatch({
		channel: ROOT_STATE_URI,
		clientSeq,
		action: { type: ActionType.RootConfigChanged, config: { [CopilotCliConfigKey.SkillCharBudget]: budget } },
	});
}

function countIncludedBudgetSkills(rawBody: string): { skills: number; descriptions: number } {
	const request = JSON.parse(rawBody) as IWireRequest;
	const system = readSystemPrompt(request);
	const skillSurface = `${system}\n${JSON.stringify(request.tools ?? [])}`;
	const countUnique = (pattern: RegExp) => new Set([...skillSurface.matchAll(pattern)].map(match => match[1])).size;
	return {
		skills: countUnique(/budget-skill-(\d{2})/g),
		descriptions: countUnique(/BUDGET_SKILL_DESCRIPTION_(\d{2})/g),
	};
}

/** Dispatches a turn with an explicit model selection and waits for completion. */
async function driveTurnWithModel(c: TestProtocolClient, sessionUri: string, model: string): Promise<void> {
	const chatUri = defaultChatChannel(sessionUri);
	c.clearReceived();
	c.dispatch({
		channel: chatUri,
		clientSeq: 1,
		action: {
			type: ActionType.ChatTurnStarted,
			turnId: `turn-${model}`,
			startedAt: new Date().toISOString(),
			message: {
				text: 'Say exactly "ok"',
				origin: { kind: MessageKind.User },
				model: { id: model },
			},
		},
	});

	// Drive until turnComplete, auto-confirming any tool calls.
	const seenNotifications = new Set<object>();
	let nextClientSeq = 2;
	while (true) {
		const n = await c.waitForNotification(notification => {
			if (seenNotifications.has(notification as object)) { return false; }
			const envelope = notification as { params?: { action?: { type?: string } } };
			const type = envelope?.params?.action?.type;
			return type === ActionType.ChatTurnComplete || type === ActionType.ChatToolCallReady || type === ActionType.ChatError;
		}, 60_000);
		seenNotifications.add(n as object);

		const envelope = n as { params?: { action?: { type?: string; turnId?: string; toolCallId?: string; message?: unknown } } };
		const type = envelope?.params?.action?.type;
		if (type === ActionType.ChatError) {
			// The request may still have reached the proxy, so failing here is what
			// keeps a broken turn from being snapshotted as a good prompt.
			throw new Error(`turn for model '${model}' failed: ${JSON.stringify(envelope.params?.action?.message ?? envelope.params?.action)}`);
		}
		if (type === ActionType.ChatTurnComplete) {
			break;
		}
		if (type === ActionType.ChatToolCallReady) {
			c.dispatch({
				channel: chatUri,
				clientSeq: nextClientSeq++,
				action: {
					type: ActionType.ChatToolCallConfirmed,
					turnId: envelope.params!.action!.turnId!,
					toolCallId: envelope.params!.action!.toolCallId!,
					approved: true,
					confirmed: ToolCallConfirmationReason.Setting,
				},
			});
		}
	}
}

async function assertPromptSnapshot(test: Mocha.Runnable, content: string): Promise<void> {
	if (RECORDING) {
		return;
	}
	const snapshotPath = snapshotPathForTest(test, 'prompt', 'md');
	if (UPDATE_SNAPSHOTS) {
		writeFileSync(snapshotPath, content);
		return;
	}
	// `assertSnapshot` would create the missing file and pass, greening a model
	// against a baseline nobody wrote.
	if (!existsSync(snapshotPath)) {
		throw new Error(`no committed prompt baseline at ${snapshotPath}. Generate it with ${AgentHostUpdateAhpSnapshotsEnvVar}=1 and commit the result.`);
	}
	await withAgentHostE2ESnapshotDiagnostics(() => assertSnapshot(content, { name: 'prompt', extension: 'md' }));
}

/** A partial view for the shape guard; the cast strips nothing from the serialized body. */
interface IWireRequest {
	/** Anthropic Messages uses `system`; Responses uses `instructions` or system-role input messages. */
	readonly system?: unknown;
	readonly instructions?: unknown;
	/** Anthropic Messages carries the turn in `messages`; Responses uses `input`. */
	readonly messages?: ReadonlyArray<{ readonly role?: string; readonly content?: unknown }>;
	readonly input?: unknown;
	readonly tools?: ReadonlyArray<{ readonly name?: string; readonly type?: string }>;
}

function formatPromptSnapshot(rawBody: string): string {
	const request = JSON.parse(rawBody) as IWireRequest;
	const system = readSystemPrompt(request);
	const tools = request.tools;
	const messages = readMessages(request).filter(message => message.role !== 'system' && message.role !== 'developer');
	const emptyMessage = messages.find(message => message.text.length === 0);

	// A hollow capture would otherwise become a small, plausible-looking baseline.
	assert.ok(system.length > 0, 'the model request carried no system prompt — the wire shape likely changed');
	assert.ok(Array.isArray(tools) && tools.length > 0, 'the model request carried no tool definitions — the wire shape likely changed');
	assert.ok(messages.length > 0, 'the model request carried no turn messages — the wire shape likely changed');
	assert.ok(!emptyMessage, `the '${emptyMessage?.role ?? 'unknown'}' turn message was empty — the wire shape likely changed`);

	const lines: string[] = ['```json'];
	lines.push(JSON.stringify(normalizeVolatileValues(request), null, 2));
	lines.push('```');
	lines.push('');

	return lines.join('\n');
}

/** Runs before serialization: the normalizers expect real newlines, not `\n` escapes. */
function normalizeVolatileValues(value: unknown): unknown {
	if (typeof value === 'string') {
		return normalizeVolatile(value);
	}
	if (Array.isArray(value)) {
		return value.map(normalizeVolatileValues);
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeVolatileValues(item)]));
	}
	return value;
}

function readSystemPrompt(request: IWireRequest): string {
	return [
		extractText(request.instructions ?? request.system),
		...readMessages(request).filter(message => message.role === 'system').map(message => message.text),
	].filter(Boolean).join('\n');
}

/** Reads the turn's messages per dialect, for the shape guard only — never rendered. */
function readMessages(request: IWireRequest): { role: string; text: string }[] {
	if (request.messages !== undefined) {
		if (!Array.isArray(request.messages)) {
			return [];
		}
		return request.messages.map(message => ({ role: message.role ?? 'unknown', text: extractMessageContent(message.content) }));
	}
	if (typeof request.input === 'string') {
		return [{ role: 'user', text: request.input }];
	}
	if (!Array.isArray(request.input)) {
		return [];
	}
	const messages: { role: string; text: string }[] = [];
	for (const raw of request.input) {
		const item = raw as { type?: string; role?: string; content?: unknown; name?: string; arguments?: string; output?: unknown };
		switch (item.type) {
			case undefined:
			case 'message':
				messages.push({ role: item.role ?? 'user', text: extractMessageContent(item.content) });
				break;
			case 'function_call':
				messages.push({ role: 'assistant', text: `[tool_use ${item.name ?? '(unnamed)'}] ${item.arguments ?? ''}` });
				break;
			case 'function_call_output':
				messages.push({ role: 'user', text: `[tool_result] ${extractMessageContent(item.output)}` });
				break;
		}
	}
	return messages;
}

/** Reduces a content block to text for the shape guard's emptiness check. */
function extractMessageContent(content: unknown): string {
	if (typeof content === 'string') {
		return content;
	}
	if (Array.isArray(content)) {
		return content.map(extractMessageContent).filter(Boolean).join('\n');
	}
	if (!content || typeof content !== 'object') {
		return '';
	}
	const block = content as { type?: string; text?: unknown; name?: unknown; input?: unknown; content?: unknown };
	if (typeof block.text === 'string') {
		return block.text;
	}
	if (block.type === 'tool_use') {
		return `[tool_use ${typeof block.name === 'string' ? block.name : '(unnamed)'}] ${JSON.stringify(block.input ?? {})}`;
	}
	if (block.type === 'tool_result') {
		return `[tool_result] ${extractMessageContent(block.content)}`;
	}
	return Object.keys(block).length > 0 ? JSON.stringify(block) : '';
}

/** Flattens a string, a content-block list, or a single block down to its text. */
function extractText(content: unknown): string {
	if (typeof content === 'string') {
		return content;
	}
	if (Array.isArray(content)) {
		return content.map(extractText).filter(Boolean).join('\n');
	}
	if (content && typeof content === 'object') {
		const text = (content as { text?: unknown }).text;
		return typeof text === 'string' ? text : '';
	}
	return '';
}

/**
 * Elides what `CapiReplayProxy._normalize` does not: values that differ between
 * two correct runs, plus two that are stable but belong to another file's change
 * budget — the injected repository instructions, and the model catalog the CLI
 * inlines into the `Task` schema, either of which would otherwise rewrite every
 * baseline here on an unrelated edit. Each keeps its label or wrapper, so a
 * change to the shape of these lines, or their disappearance, still fails.
 */
function normalizeVolatile(text: string): string {
	return text
		.replaceAll('\r\n', '\n')
		.replace(/(session-state\/)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '$1${session_id}')
		.replace(/<current_datetime>[^<]*<\/current_datetime>/g, '<current_datetime>${datetime}</current_datetime>')
		.replace(/^\* Operating System: .*$/gm, '* Operating System: ${os}')
		.replace(/^\* Available tools: .*$/gm, '* Available tools: ${available_tools}')
		.replace(/^\* You can install (?:Linux, )?Python, JavaScript and Go packages with the (?:`apt`, )?`pip`, `npm` and `go` commands\.$/gm, '* You can install ${platform_packages}.')
		.replace(/<custom_instruction>[\s\S]*?<\/custom_instruction>/g, '<custom_instruction>${repository_instructions}</custom_instruction>')
		.replace(/\(\d+ models available\)/g, '(${model_count} models available)')
		.replace(/(Available models:)(?:\n {2}- '[^']*' \([^)]*\)[^\n]*)+/g, '$1${model_catalog}')
		// Last, so the labelled ids above keep their own placeholders.
		.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '${uuid}');
}

suite('Copilot prompt snapshot formatting', () => {
	test('rejects incomplete request body shapes', () => {
		const validBody = {
			system: 'System prompt',
			tools: [{ name: 'example', input_schema: { type: 'object' } }],
			messages: [{ role: 'user', content: 'Hello' }],
		};
		const cases: readonly [body: object, expected: RegExp][] = [
			[{ ...validBody, system: '' }, /carried no system prompt/],
			[{ ...validBody, tools: [] }, /carried no tool definitions/],
			[{ ...validBody, tools: 'not-an-array' }, /carried no tool definitions/],
			[{ ...validBody, messages: [] }, /carried no turn messages/],
			[{ ...validBody, messages: 'not-an-array' }, /carried no turn messages/],
			[{ ...validBody, messages: [{ role: 'user', content: '' }] }, /turn message was empty/],
			[{ tools: validBody.tools, input: [{ type: 'message', role: 'system', content: [{ type: 'input_text', text: 'System prompt' }] }] }, /carried no turn messages/],
		];

		for (const [body, expected] of cases) {
			assert.throws(() => formatPromptSnapshot(JSON.stringify(body)), expected);
		}
	});

	test('accepts system-role Responses input and preserves prompt cache metadata', () => {
		const body = {
			model: 'gpt-5.6-sol',
			input: [
				{ type: 'message', role: 'system', content: [{ type: 'input_text', text: 'System prompt', prompt_cache_breakpoint: { mode: 'explicit' } }] },
				{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] },
			],
			tools: [{ name: 'example', type: 'function', parameters: { type: 'object' } }],
		};
		assert.strictEqual(formatPromptSnapshot(JSON.stringify(body)), `\`\`\`json\n${JSON.stringify(body, null, 2)}\n\`\`\`\n`);
	});

	test('renders the request body whole, normalizing volatile values in place', () => {
		const body = {
			model: 'claude-opus-5',
			system: 'System prompt\n* Operating System: Frobnitz 9\n<current_datetime>2026-01-01</current_datetime>',
			tools: [{ name: 'example', input_schema: { type: 'object' } }, { type: 'web_search' }],
			messages: [{
				role: 'assistant',
				content: [{ type: 'tool_use', id: 'call-1', name: 'example', input: { value: 1 } }],
			}],
			parallel_tool_calls: true,
			thinking: { type: 'enabled', budget_tokens: 4096 },
			metadata: { session_id: '12345678-1234-1234-1234-123456789abc' },
		};
		const snapshot = formatPromptSnapshot(JSON.stringify(body));

		const lines = snapshot.split('\n');
		assert.deepStrictEqual(JSON.parse(lines.slice(1, lines.indexOf('```', 1)).join('\n')), {
			...body,
			system: 'System prompt\n* Operating System: ${os}\n<current_datetime>${datetime}</current_datetime>',
			metadata: { session_id: '${uuid}' },
		});
	});
});
