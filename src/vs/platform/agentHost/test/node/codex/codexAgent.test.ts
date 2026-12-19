/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { AgentChatMigrationDeferred, AgentSession, CODEX_AGENT_PROVIDER_ID, type AgentProvider, type AuthenticateParams, type IAgentChatContext, type IAgentDiscoveredChat, type IAgentChatOwnerRef, fixedChatOwnerRef } from '../../../common/agent.js';
import { AgentSystemNotificationKind, toAgentSystemNotificationMeta } from '../../../common/meta/agentSystemNotificationMeta.js';
import { ActionType, isChatAction, type ChatAction } from '../../../common/state/sessionActions.js';
import { CustomizationEnablementKind, CustomizationType, McpServerStatus, type McpServerCustomization } from '../../../common/state/protocol/channels-session/state.js';
import { chatReducer } from '../../../common/state/protocol/reducers.js';
import { buildDefaultChatUri, ChatOriginKind, createActiveTurn, ResponsePartKind, MessageAttachmentKind, MessageKind, SessionStatus, ToolCallStatus, type ChatState, type MessageAttachment, type PendingMessage } from '../../../common/state/sessionState.js';
import { AuthenticateTargetKind } from '../../../common/state/sessionProtocol.js';
import { AgentHostStateManager } from '../../../node/agentHostStateManager.js';
import { getCustomizationEnablementKey, type CustomizationEnablementResolution, type ICustomizationEnablementTarget } from '../../../node/agentHostCustomizationEnablementService.js';
import { CodexAgent } from '../../../node/codex/codexAgent.js';
import { createCodexSessionMapState, extractUserInputText, mapItemCompleted, mapItemStarted } from '../../../node/codex/codexMapAppServerEvents.js';
import { CodexClientCustomizationStore, type ICodexClientPlugin } from '../../../node/codex/codexClientCustomizations.js';
import type { ICodexMcpServerConfigJson, ICodexMcpServerEntry } from '../../../node/codex/codexMcpServers.js';
import type { CommandExecutionApprovalDecision, CommandExecutionRequestApprovalParams, CommandExecutionRequestApprovalResponse, FileChangeRequestApprovalParams, GuardianWarningNotification, ItemGuardianApprovalReviewCompletedNotification, PermissionsRequestApprovalParams, ThreadItem, ToolRequestUserInputQuestion, UserInput } from '../../../node/codex/protocol/generated/codexProtocol.js';
import { PendingRequestRegistry } from '../../../common/pendingRequestRegistry.js';
import { toToolCallMeta } from '../../../common/meta/agentToolCallMeta.js';
import { targetForMcpServer } from '../../../node/shared/customizationEnablementGate.js';
import { McpCustomizationController, type IMcpCustomizationControllerOptions } from '../../../node/shared/mcpCustomizationController.js';
import { createGitHubMcpServerConfiguration, getGitHubMcpTools } from '../../../node/shared/githubMcpServer.js';
import { requireMintedTestChatOwner } from '../../common/mintedChatUri.js';

/**
 * Exactly the state `_resolveConversationSession` reads: the provider id it
 * mints canonical session URIs with, and the chat→runtime bindings it recorded.
 * Notably NOT the session map — resolution answers with the canonical URI of
 * the bound runtime id rather than echoing whatever URI an entry happens to
 * carry, so a stale or mis-stamped entry cannot redirect a chat.
 */
interface ICodexConversationResolverHarness {
	readonly id: AgentProvider;
	readonly _sessionIdByChatUri: Map<string, string>;
}

interface ICodexMcpControllerSession {
	readonly sessionId: string;
	readonly sessionUri: URI;
	readonly owner: IAgentChatOwnerRef;
	chatChannel: URI | undefined;
	readonly clientCustomizations: CodexClientCustomizationStore;
	mcpController: McpCustomizationController | undefined;
}

interface ICodexMcpControllerHarness {
	readonly id: AgentProvider;
	readonly _instantiationService: {
		createInstance(ctor: typeof McpCustomizationController, options: IMcpCustomizationControllerOptions): McpCustomizationController;
	};
	readonly _customizationEnablementService: {
		resolve(session: string, target: ICustomizationEnablementTarget): CustomizationEnablementResolution;
	};
	readonly _emitMcpCustomizationAction: (...args: readonly unknown[]) => void;
	readonly _preferredMcpPublisher: (ownerSession: URI) => ICodexMcpControllerSession | undefined;
	readonly _switchMcpPublisher: (session: ICodexMcpControllerSession) => void;
}

interface ICodexMcpRequestHarness {
	readonly _sessionIdByChatUri: Map<string, string>;
	readonly _sessions: Map<string, { readonly chatChannel: URI | undefined; readonly threadId?: string }>;
	readonly _mcpInventory: {
		forThread(threadId: string | undefined): ReadonlyMap<string, ICodexMcpServerEntry>;
	};
}

interface ICodexGitHubMcpHarness {
	_buildSessionMcpServers(session: {
		readonly sessionId: string;
		readonly workingDirectory: URI;
		readonly agentMergeTurn?: boolean;
	}): Record<string, ICodexMcpServerConfigJson>;
}

interface ICodexMcpAuthenticationHarness extends ICodexGitHubMcpHarness {
	handleAuthenticationToken(params: AuthenticateParams): Promise<boolean>;
}

interface ICodexGitHubEndpointChangeHarness {
	_handleGitHubEndpointChange(): void;
}

interface ICodexAuthenticateHarness {
	authenticate(resource: string, token: string): Promise<boolean>;
}

interface ICodexGuardianWarningHarness {
	readonly _logService: NullLogService;
}

interface ICodexGuardianWarningSession {
	readonly sessionId: string;
	readonly currentTurnId: string | undefined;
}

interface ICodexGuardianReviewSession {
	readonly sessionId: string;
	readonly sessionUri: URI;
	readonly currentTurnId: string | undefined;
	readonly hostTurnIdByAppTurnId: Map<string, string>;
	readonly handledGuardianReviews: Set<string>;
}

interface ICodexGuardianReviewHarness {
	readonly _logService: NullLogService;
	readonly _sessionIdByThreadId: Map<string, string>;
	readonly _sessions: Map<string, ICodexGuardianReviewSession>;
	_hostTurnId(session: ICodexGuardianReviewSession, appTurnId: string): string;
	_fire(sessionUri: URI, action: ChatAction): void;
}

interface ICodexCommandApprovalHarness {
	_handleCommandApprovalRequestRpc(params: CommandExecutionRequestApprovalParams): Promise<{ readonly result: CommandExecutionRequestApprovalResponse }>;
	_handleFileChangeApprovalRequestRpc(params: FileChangeRequestApprovalParams): Promise<unknown>;
	_handlePermissionsApprovalRequestRpc(params: PermissionsRequestApprovalParams): Promise<unknown>;
	_handleMcpToolApprovalViaCard(session: { readonly sessionUri: URI }, question: ToolRequestUserInputQuestion, entry: { readonly toolCallId: string; readonly turnId: string; readonly toolName: string }): Promise<unknown>;
	respondToPermissionRequest(requestId: string, approved: boolean): void;
}

function createCommandApprovalHarness() {
	const actions: ChatAction[] = [];
	const session = {
		sessionId: 'session',
		sessionUri: AgentSession.uri(CODEX_AGENT_PROVIDER_ID, 'session'),
		agentMergeTurn: false,
		acceptedForSession: new Set<string>(),
		pendingCommandApprovals: new PendingRequestRegistry<CommandExecutionApprovalDecision>(),
		mapState: createCodexSessionMapState(),
	};
	const agent: ICodexCommandApprovalHarness = Object.assign(Object.create(CodexAgent.prototype), {
		_logService: new NullLogService(),
		_subagentsByThreadId: new Map(),
		_sessionIdByThreadId: new Map([['thread', session.sessionId]]),
		_sessions: new Map([[session.sessionId, session]]),
		_fire: (_sessionUri: URI, action: ChatAction) => actions.push(action),
	});
	/** Starts a request for `./test.sh` that differs from the others only in where it runs. */
	const request = (itemId: string, cwd: string, environmentId: string | null = 'local', reason: string | null = 'Run the tests') => {
		session.mapState.itemToToolCall.set(itemId, { toolCallId: itemId, turnId: 'turn', toolName: 'shell', output: '', meta: toToolCallMeta({ toolKind: 'terminal' }) });
		return agent._handleCommandApprovalRequestRpc({
			kind: 'command', threadId: 'thread', turnId: 'app-turn', itemId, startedAtMs: 0, environmentId,
			command: `/bin/zsh -lc './test.sh'`, cwd, reason,
		});
	};
	return { agent, actions, request, session };
}

function resolveConversationSession(harness: ICodexConversationResolverHarness, address: URI, context?: URI | IAgentChatContext): URI | undefined {
	const resolver = (CodexAgent.prototype as unknown as {
		_resolveConversationSession(this: ICodexConversationResolverHarness, address: URI, context?: URI | IAgentChatContext): URI | undefined;
	})._resolveConversationSession;
	return resolver.call(harness, address, context);
}

function getOrCreateMcpController(harness: ICodexMcpControllerHarness, session: ICodexMcpControllerSession): McpCustomizationController | undefined {
	const getOrCreate = (CodexAgent.prototype as unknown as {
		_getOrCreateMcpController(this: ICodexMcpControllerHarness, session: ICodexMcpControllerSession): McpCustomizationController | undefined;
	})._getOrCreateMcpController;
	return getOrCreate.call(harness, session);
}

function handleMcpRequest(harness: ICodexMcpRequestHarness, chat: URI): Promise<unknown> {
	const handler = (CodexAgent.prototype as unknown as {
		handleMcpRequest(this: ICodexMcpRequestHarness, chat: URI, serverName: string, method: string, params: undefined): Promise<unknown>;
	}).handleMcpRequest;
	return handler.call(harness, chat, 'server', 'tools/list', undefined);
}

function handleGuardianWarning(harness: ICodexGuardianWarningHarness, session: ICodexGuardianWarningSession, params: GuardianWarningNotification): ChatAction[] {
	const handler = (CodexAgent.prototype as unknown as {
		_handleGuardianWarning(this: ICodexGuardianWarningHarness, session: ICodexGuardianWarningSession, params: GuardianWarningNotification): ChatAction[];
	})._handleGuardianWarning;
	return handler.call(harness, session, params);
}

function handleGuardianReviewCompleted(harness: ICodexGuardianReviewHarness, params: ItemGuardianApprovalReviewCompletedNotification): Promise<void> {
	const handler = (CodexAgent.prototype as unknown as {
		_handleGuardianReviewCompleted(this: ICodexGuardianReviewHarness, client: never, params: ItemGuardianApprovalReviewCompletedNotification): Promise<void>;
	})._handleGuardianReviewCompleted;
	return handler.call(harness, undefined as never, params);
}

function emptyHarness(): ICodexConversationResolverHarness {
	return { id: CODEX_AGENT_PROVIDER_ID, _sessionIdByChatUri: new Map() };
}

suite('CodexAgent', () => {

	suite('steering input correlation', () => {
		function createHarness(turnReady = true) {
			const sessionUri = AgentSession.uri(CODEX_AGENT_PROVIDER_ID, 'steering-session');
			const session = {
				threadId: 'thread',
				currentAppTurnId: turnReady ? 'turn' : undefined,
				pendingSteeringFlips: new Map<string, { readonly pendingMessage: PendingMessage; readonly inputText: string }>(),
			};
			const inputs: UserInput[][] = [];
			const clientIds: string[] = [];
			const methods = CodexAgent.prototype as unknown as {
				setPendingMessages(this: object, chat: URI, steering: PendingMessage, queued: readonly PendingMessage[]): boolean;
				_sendSteering(this: object, chat: URI, steering: PendingMessage, handBack: boolean): boolean | Promise<boolean>;
				_takeMatchingPendingSteering(steeringSession: typeof session, text: string, clientId?: string | null): PendingMessage | undefined;
			};
			const harness = {
				_sessions: new Map([[AgentSession.id(sessionUri), session]]),
				_resolveConversationSession: () => sessionUri,
				_sendSteering: methods._sendSteering,
				_connection: {
					kind: 'ready',
					client: {
						request: (_method: string, params: { input: UserInput[]; clientUserMessageId: string }) => {
							inputs.push(params.input);
							clientIds.push(params.clientUserMessageId);
							return Promise.resolve({});
						},
					},
				},
			};
			return {
				send: (pending: PendingMessage) => methods.setPendingMessages.call(harness, URI.parse(buildDefaultChatUri(sessionUri.toString())), pending, []),
				take: (text: string, clientId?: string | null) => methods._takeMatchingPendingSteering(session, text, clientId),
				inputs,
				clientIds,
				ready: () => { session.currentAppTurnId = 'turn'; },
				pendingIds: () => [...session.pendingSteeringFlips.keys()],
			};
		}

		function message(id: string, attachments?: MessageAttachment[]): PendingMessage {
			return { id, message: { text: 'Please check this', origin: { kind: MessageKind.User }, attachments } };
		}

		function browserPages(text: string): MessageAttachment {
			return { type: MessageAttachmentKind.Simple, label: 'Browser Pages', modelRepresentation: text };
		}

		test('matches plain steering and ignores duplicate echoes', () => {
			const h = createHarness();
			const pending = message('plain');
			h.send(pending);
			h.send(pending);
			assert.strictEqual(h.inputs.length, 1, 'pending state synchronization must not send the same steer twice');
			assert.strictEqual(h.take(extractUserInputText(h.inputs[0])), pending);
			assert.strictEqual(h.take(pending.message.text), undefined);
		});

		test('defers steering until the app-server turn is ready without consuming the input', () => {
			const h = createHarness(false);
			const pending = message('early');
			const before = h.send(pending);
			h.ready();
			const after = h.send(pending);
			assert.deepStrictEqual({ before, after, clientIds: h.clientIds, pendingIds: h.pendingIds() }, {
				before: false, after: true, clientIds: ['early'], pendingIds: ['early'],
			});
		});

		test('correlates identical steering messages and duplicate echoes by submission ID', () => {
			const h = createHarness();
			const first = message('first');
			const second = message('second');
			h.send(first);
			h.send(second);
			assert.deepStrictEqual({
				sentIds: h.clientIds,
				second: h.take(second.message.text, 'second')?.id,
				duplicate: h.take(second.message.text, 'second'),
				unrelated: h.take(first.message.text, 'unknown'),
				remaining: h.pendingIds(),
				first: h.take(first.message.text, 'first')?.id,
			}, {
				sentIds: ['first', 'second'], second: 'second', duplicate: undefined,
				unrelated: undefined, remaining: ['first'], first: 'first',
			});
		});

		test('matches expanded browser context while preserving the original UI message', () => {
			const h = createHarness();
			const pending = message('browser', [browserPages('Shared browser page context')]);
			h.send(pending);
			const echo = extractUserInputText(h.inputs[0]);
			assert.strictEqual(echo, 'Please check this\n\nShared browser page context');
			assert.strictEqual(h.take(pending.message.text), undefined, 'raw prompt is not the input Codex consumed');
			assert.strictEqual(h.take(echo), pending, 'presentation must retain the original message and attachments');
		});

		test('distinguishes equal prompts with different attachments and out-of-order echoes', () => {
			const h = createHarness();
			const first = message('first', [browserPages('First page')]);
			const second = message('second', [browserPages('Second page')]);
			h.send(first);
			h.send(second);
			assert.strictEqual(h.take(extractUserInputText(h.inputs[1])), second);
			assert.deepStrictEqual(h.pendingIds(), ['first']);
			assert.strictEqual(h.take(extractUserInputText(h.inputs[0])), first);
			assert.deepStrictEqual(h.pendingIds(), []);
		});

		test('unrelated and duplicate echoes leave other pending steering untouched', () => {
			const h = createHarness();
			const first = message('first', [browserPages('First page')]);
			const second = message('second', [browserPages('Second page')]);
			h.send(first);
			h.send(second);
			assert.strictEqual(h.take('Unrelated turn opener'), undefined);
			const echo = extractUserInputText(h.inputs[0]);
			assert.strictEqual(h.take(echo), first);
			assert.strictEqual(h.take(echo), undefined);
			assert.deepStrictEqual(h.pendingIds(), ['second']);
		});

		test('matches the captured transport input without resolving mutated attachment context again', () => {
			const h = createHarness();
			const attachment = { type: MessageAttachmentKind.Simple, label: 'Browser Pages', modelRepresentation: 'Original page' } satisfies MessageAttachment;
			const pending = message('changed', [attachment]);
			h.send(pending);
			const echo = extractUserInputText(h.inputs[0]);
			attachment.modelRepresentation = 'Updated page';
			assert.strictEqual(h.take(echo), pending);
		});
	});


	ensureNoDisposablesAreLeakedInTestSuite();

	test('ignores guardian review outcome warnings handled by structured events', () => {
		const harness: ICodexGuardianWarningHarness = { _logService: new NullLogService() };
		const session: ICodexGuardianWarningSession = { sessionId: 'session', currentTurnId: 'turn' };

		for (const message of [
			'Automatic approval review approved (risk: low, authorization: high): Safe read.',
			'Automatic approval review denied (risk: high, authorization: unknown): Unsafe action.',
			'Automatic approval review timed out while evaluating the requested approval.',
		]) {
			assert.deepStrictEqual(handleGuardianWarning(harness, session, { threadId: 'thread', message }), []);
		}
	});

	test('surfaces guardian turn-interruption warnings', () => {
		const harness: ICodexGuardianWarningHarness = { _logService: new NullLogService() };
		const session: ICodexGuardianWarningSession = { sessionId: 'session', currentTurnId: 'turn' };
		const message = 'Automatic approval review rejected too many approval requests for this turn (5 consecutive, 5 in the last 10 reviews); interrupting the turn.';

		assert.deepStrictEqual(handleGuardianWarning(harness, session, { threadId: 'thread', message }), [{
			type: ActionType.ChatResponsePart,
			turnId: 'turn',
			part: {
				kind: ResponsePartKind.SystemNotification,
				content: message,
				_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.AutomaticApprovalReviewInterrupted }),
			},
		}]);
	});

	test('surfaces terminal guardian review failures once on their current turn', async () => {
		const actions: ChatAction[] = [];
		const session: ICodexGuardianReviewSession = {
			sessionId: 'session',
			sessionUri: URI.parse('codex:/session'),
			currentTurnId: 'host-turn',
			hostTurnIdByAppTurnId: new Map([
				['app-turn', 'host-turn'],
				['stale-app-turn', 'stale-host-turn'],
			]),
			handledGuardianReviews: new Set(),
		};
		const harness: ICodexGuardianReviewHarness = {
			_logService: new NullLogService(),
			_sessionIdByThreadId: new Map([['thread', session.sessionId]]),
			_sessions: new Map([[session.sessionId, session]]),
			_hostTurnId: (reviewSession, appTurnId) => reviewSession.hostTurnIdByAppTurnId.get(appTurnId) ?? appTurnId,
			_fire: (_sessionUri, action) => actions.push(action),
		};
		const notification = (reviewId: string, status: ItemGuardianApprovalReviewCompletedNotification['review']['status'], turnId = 'app-turn', rationale: string | null = null): ItemGuardianApprovalReviewCompletedNotification => ({
			threadId: 'thread',
			turnId,
			startedAtMs: 10,
			completedAtMs: 20,
			reviewId,
			targetItemId: null,
			decisionSource: 'agent',
			review: { status, riskLevel: null, userAuthorization: null, rationale },
			action: {
				type: 'networkAccess',
				target: 'https://example.com',
				host: 'example.com',
				protocol: 'https',
				port: 443,
			},
		});

		await handleGuardianReviewCompleted(harness, notification('approved', 'approved'));
		await handleGuardianReviewCompleted(harness, notification('in-progress', 'inProgress'));
		await handleGuardianReviewCompleted(harness, notification('stale', 'timedOut', 'stale-app-turn'));
		await handleGuardianReviewCompleted(harness, notification('timed-out', 'timedOut', 'app-turn', 'The reviewer did not respond in time.'));
		await handleGuardianReviewCompleted(harness, notification('timed-out', 'timedOut', 'app-turn', 'The reviewer did not respond in time.'));
		await handleGuardianReviewCompleted(harness, notification('aborted', 'aborted'));

		assert.deepStrictEqual({ actions, handledReviewIds: [...session.handledGuardianReviews] }, {
			actions: [
				{
					type: ActionType.ChatResponsePart,
					turnId: 'host-turn',
					part: {
						kind: ResponsePartKind.SystemNotification,
						content: 'Auto-review timed out\nRequested action: Network access `https://example.com`\n\nThe reviewer did not respond in time.',
						_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.AutomaticApprovalReviewTimedOut }),
					},
				},
				{
					type: ActionType.ChatResponsePart,
					turnId: 'host-turn',
					part: {
						kind: ResponsePartKind.SystemNotification,
						content: 'Auto-review stopped\nRequested action: Network access `https://example.com`',
						_meta: toAgentSystemNotificationMeta({ kind: AgentSystemNotificationKind.AutomaticApprovalReviewAborted }),
					},
				},
			],
			handledReviewIds: ['timed-out', 'aborted'],
		});
	});

	test('command approvals show where the command runs and keep their decisions', async () => {
		const { agent, actions, request } = createCommandApprovalHarness();
		const respond = (pending: Promise<{ readonly result: CommandExecutionRequestApprovalResponse }>, toolCallId: string, approved: boolean) => {
			agent.respondToPermissionRequest(toolCallId, approved);
			return pending;
		};

		const decisions = [
			await respond(request('web', '/work/web'), 'web', true),
			await respond(request('api', '/work/api'), 'api', false),
			await respond(request('remote', '/srv/app', 'remote'), 'remote', true),
		];

		const pendingConfirmation = (toolCallId: string, _meta: Record<string, unknown>): ChatAction => ({
			type: ActionType.ChatToolCallReady,
			turnId: 'turn',
			toolCallId,
			invocationMessage: 'Reason: Run the tests',
			toolInput: './test.sh',
			confirmationTitle: 'Run in terminal?',
			_meta,
		});
		assert.deepStrictEqual({ decisions, actions }, {
			decisions: [{ result: { decision: 'accept' } }, { result: { decision: 'decline' } }, { result: { decision: 'accept' } }],
			actions: [
				pendingConfirmation('web', { toolKind: 'terminal', 'vscode.terminalWorkingDirectory': '/work/web' }),
				pendingConfirmation('api', { toolKind: 'terminal', 'vscode.terminalWorkingDirectory': '/work/api' }),
				pendingConfirmation('remote', { toolKind: 'terminal', 'vscode.terminalWorkingDirectory': '/srv/app', 'vscode.terminalEnvironment': 'remote' }),
			],
		});
	});

	test('command approval preserves PowerShell highlighting after a coalesced pre-flight', async () => {
		const { agent, actions, session } = createCommandApprovalHarness();
		const { mapState } = session;
		const event = { threadId: 'thread', turnId: 'turn' };
		const preflight: Extract<ThreadItem, { type: 'commandExecution' }> = {
			type: 'commandExecution', id: 'preflight', command: 'pwsh -NoProfile -Command "Set-Content file.txt hello"',
			cwd: '/work', processId: null, source: 'agent', status: 'inProgress', pluginId: null, scriptPath: null,
			commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null,
		};
		const startedAt = new Date(0).toISOString();
		const chat: ChatState = {
			resource: buildDefaultChatUri(session.sessionUri.toString()),
			title: 'Test',
			status: SessionStatus.InProgress,
			modifiedAt: startedAt,
			origin: { kind: ChatOriginKind.User },
			turns: [],
			activeTurn: createActiveTurn(event.turnId, { text: 'Write a file', origin: { kind: MessageKind.User } }, startedAt),
		};
		const startActions = mapItemStarted(mapState, { ...event, item: preflight, startedAtMs: 0 });
		const running = startActions.filter(isChatAction).reduce((state, action) => chatReducer(state, action), chat);
		const runningPart = running.activeTurn?.responseParts[0];
		assert.ok(runningPart?.kind === ResponsePartKind.ToolCall);
		assert.strictEqual(runningPart.toolCall._meta?.language, 'powershell');
		assert.deepStrictEqual(mapItemCompleted(mapState, {
			...event, completedAtMs: 1,
			item: { ...preflight, status: 'completed', aggregatedOutput: '', exitCode: 0 },
		}), []);
		const rerun = { ...preflight, id: 'rerun' };
		assert.deepStrictEqual(mapItemStarted(mapState, { ...event, item: rerun, startedAtMs: 1 }), []);

		const pending = agent._handleCommandApprovalRequestRpc({
			kind: 'command', ...event, itemId: rerun.id, startedAtMs: 1, environmentId: 'local',
			command: rerun.command, cwd: rerun.cwd, reason: 'Write outside the sandbox',
		});
		agent.respondToPermissionRequest(preflight.id, true);
		assert.deepStrictEqual(await pending, { result: { decision: 'accept' } });
		const awaitingApproval = actions.reduce((state, action) => chatReducer(state, action), running);
		const approvalPart = awaitingApproval.activeTurn?.responseParts[0];
		assert.ok(approvalPart?.kind === ResponsePartKind.ToolCall);
		assert.strictEqual(approvalPart.toolCall.status, ToolCallStatus.PendingConfirmation);
		assert.strictEqual(approvalPart.toolCall._meta?.language, 'powershell');
		assert.deepStrictEqual(actions, [{
			type: ActionType.ChatToolCallReady,
			turnId: event.turnId,
			toolCallId: preflight.id,
			invocationMessage: 'Reason: Write outside the sandbox',
			toolInput: 'Set-Content file.txt hello',
			confirmationTitle: 'Run in terminal?',
			_meta: { toolKind: 'terminal', language: 'powershell', 'vscode.terminalWorkingDirectory': '/work' },
		}]);
	});

	test('approval prompts keep a short title and carry the whole reason in the message', async () => {
		const { agent, actions, request, session } = createCommandApprovalHarness();
		// Longer than any confirmation header, with Markdown the client must render literally.
		const reason = `Needs **network access** to [install](https://example.com) dependencies. ${'It must also write outside the workspace. '.repeat(12)}`.trim();
		const item = (itemId: string) => {
			session.mapState.itemToToolCall.set(itemId, { toolCallId: itemId, turnId: 'turn', toolName: 'tool', output: '' });
			return { threadId: 'thread', turnId: 'app-turn', itemId, startedAtMs: 0 };
		};
		const permissions = (itemId: string, itemReason: string | null) => agent._handlePermissionsApprovalRequestRpc({
			...item(itemId), environmentId: null, cwd: '/work', reason: itemReason, permissions: { network: null, fileSystem: null },
		});
		const mcp = (itemId: string, question: string, header: string) => {
			item(itemId);
			return agent._handleMcpToolApprovalViaCard(session, { id: `mcp_tool_call_approval_${itemId}`, header, question, isOther: false, isSecret: false, options: null }, { toolCallId: itemId, turnId: 'turn', toolName: 'github.list_issues' });
		};

		const pending = [
			request('shell-long', '/work', 'local', reason),
			request('shell-none', '/work', 'local', null),
			request('shell-blank', '/work', 'local', '  \n'),
			agent._handleFileChangeApprovalRequestRpc({ ...item('file-long'), reason: `  ${reason}\n` }),
			agent._handleFileChangeApprovalRequestRpc(item('file-none')),
			permissions('permissions-long', reason),
			permissions('permissions-none', null),
			mcp('mcp-long', reason, 'Approve app tool call?'),
			mcp('mcp-header', '', 'Approve app tool call?'),
			mcp('mcp-none', '', ''),
		];
		for (const action of actions) {
			if (action.type === ActionType.ChatToolCallReady) {
				agent.respondToPermissionRequest(action.toolCallId, false);
			}
		}
		await Promise.all(pending);

		assert.deepStrictEqual(actions.map(action => action.type === ActionType.ChatToolCallReady
			? { id: action.toolCallId, title: action.confirmationTitle, message: action.invocationMessage, input: action.toolInput }
			: undefined), [
			{ id: 'shell-long', title: 'Run in terminal?', message: `Reason: ${reason}`, input: './test.sh' },
			{ id: 'shell-none', title: 'Run in terminal?', message: './test.sh', input: './test.sh' },
			{ id: 'shell-blank', title: 'Run in terminal?', message: './test.sh', input: './test.sh' },
			// Item approvals leave the tool input alone, so the reason is not shown a second time as input.
			{ id: 'file-long', title: 'Apply file changes?', message: `Reason: ${reason}`, input: undefined },
			{ id: 'file-none', title: 'Apply file changes?', message: 'Codex wants to apply file changes.', input: undefined },
			{ id: 'permissions-long', title: 'Grant elevated permissions?', message: `Reason: ${reason}`, input: undefined },
			{ id: 'permissions-none', title: 'Grant elevated permissions?', message: 'Codex is requesting elevated permissions.', input: undefined },
			{ id: 'mcp-long', title: { markdown: 'Allow MCP tool github.list\\_issues?' }, message: reason, input: undefined },
			{ id: 'mcp-header', title: { markdown: 'Allow MCP tool github.list\\_issues?' }, message: 'Approve app tool call?', input: undefined },
			{ id: 'mcp-none', title: { markdown: 'Allow MCP tool github.list\\_issues?' }, message: 'Codex wants to call an MCP tool.', input: undefined },
		]);
	});

	test('the approve-anyway card for a denied command names the directory it would run in', async () => {
		const actions: ChatAction[] = [];
		const session = {
			sessionId: 'session',
			sessionUri: URI.parse('codex:/session'),
			currentTurnId: 'host-turn',
			hostTurnIdByAppTurnId: new Map([['app-turn', 'host-turn']]),
			handledGuardianReviews: new Set<string>(),
			pendingGuardianReviewCards: new Set<string>(),
			pendingCommandApprovals: new PendingRequestRegistry<CommandExecutionApprovalDecision>(),
		};
		const harness: ICodexGuardianReviewHarness = {
			_logService: new NullLogService(),
			_sessionIdByThreadId: new Map([['thread', session.sessionId]]),
			_sessions: new Map([[session.sessionId, session]]),
			_hostTurnId: (reviewSession, appTurnId) => reviewSession.hostTurnIdByAppTurnId.get(appTurnId) ?? appTurnId,
			_fire: (_sessionUri, action) => {
				actions.push(action);
				if (action.type === ActionType.ChatToolCallReady) {
					session.pendingCommandApprovals.respond(action.toolCallId, 'decline');
				}
			},
		};

		await handleGuardianReviewCompleted(harness, {
			threadId: 'thread', turnId: 'app-turn', startedAtMs: 10, completedAtMs: 20, reviewId: 'denied', targetItemId: null, decisionSource: 'agent',
			review: { status: 'denied', riskLevel: null, userAuthorization: null, rationale: null },
			action: { type: 'command', source: 'shell', command: `/bin/zsh -lc './test.sh'`, cwd: '/work/api' },
		});

		const card = actions.find(action => action.type === ActionType.ChatToolCallReady);
		assert.deepStrictEqual(card?.type === ActionType.ChatToolCallReady ? { title: card.confirmationTitle, message: card.invocationMessage } : undefined, {
			title: 'Approve anyway',
			message: { markdown: '```\n./test.sh\n```\n\nWorking directory: `/work/api`' },
		});
	});

	test('targeted MCP tokens and revocation affect only one server in one owning session', async () => {
		const resource = 'https://mcp.slack.com';
		const serverUrl = 'https://mcp.slack.com/mcp';
		const sessions = ['first', 'second'].map(sessionId => ({
			sessionId, owner: fixedChatOwnerRef(URI.parse(`ahp-session:/${sessionId}`)),
			workingDirectory: URI.file('/work'), disposed: false, threadId: `thread-${sessionId}`, firstTurnSent: true,
		}));
		const reloaded: string[] = [];
		const globalTokens = new Map([[serverUrl, 'legacy-token']]);
		const harness = Object.assign(Object.create(CodexAgent.prototype), {
			_sessions: new Map(sessions.map(session => [session.sessionId, session])),
			_configurationService: {
				getRootValue: () => ({
					'slack-a': { type: 'http', url: serverUrl }, 'slack-b': { type: 'http', url: serverUrl },
				})
			},
			_sessionMcpDiscoveries: new Map(), _enabledClientPlugins: () => [], _isMcpServerEnabledForSdk: () => true,
			_githubMcpServerEnabled: false, _mcpAuthTokens: globalTokens, _mcpAuthTokensBySession: new ResourceMap(),
			_mcpAuthServerUrlsByResource: new Map([[resource + '/', new Set([serverUrl])]]),
			_sessionForMcpControl: (target: URI) => sessions.find(session => isEqual(session.owner.get(), target)),
			_resolveMcpServerName: (_session: object, id: string) => id === 'id-a' ? 'slack-a' : id === 'id-b' ? 'slack-b' : undefined,
			_httpMcpServerUrls: () => new Map([['slack-a', serverUrl], ['slack-b', serverUrl]]),
			_markSessionForReload: (session: { sessionId: string }) => { reloaded.push(session.sessionId); },
			_logService: new NullLogService(),
		}) as ICodexMcpAuthenticationHarness;
		const authenticate = (session: string, customizationId: string, token: string) => harness.handleAuthenticationToken({
			resource, token, target: { kind: AuthenticateTargetKind.McpServer, session, customizationId },
		});
		const headers = () => sessions.map(session => Object.fromEntries(Object.entries(harness._buildSessionMcpServers(session))
			.map(([name, server]) => [name, server.http_headers?.Authorization])));
		const first = await authenticate('ahp-session:/first', 'id-a', 'token-a');
		const afterFirst = headers();
		const sibling = await authenticate('ahp-session:/first', 'id-b', 'token-b');
		const second = await authenticate('ahp-session:/second', 'id-a', 'other-account');
		const afterBothSessions = headers();
		const revoked = await authenticate('ahp-session:/first', 'id-a', '');
		const unknown = await authenticate('ahp-session:/missing', 'id-a', 'unknown');
		const unknownCustomization = await authenticate('ahp-session:/first', 'missing', 'unknown');
		const afterRevocation = headers();
		const legacy = await harness.handleAuthenticationToken({ resource, token: 'legacy-rotated' });
		assert.deepStrictEqual({ first, sibling, second, revoked, unknown, unknownCustomization, legacy, afterFirst, afterBothSessions, afterRevocation, afterLegacy: headers(), reloaded, globalTokens: [...globalTokens] }, {
			first: true, sibling: true, second: true, revoked: true, unknown: false, unknownCustomization: false, legacy: true,
			afterFirst: [
				{ 'slack-a': 'Bearer token-a', 'slack-b': 'Bearer legacy-token' },
				{ 'slack-a': 'Bearer legacy-token', 'slack-b': 'Bearer legacy-token' },
			],
			afterBothSessions: [
				{ 'slack-a': 'Bearer token-a', 'slack-b': 'Bearer token-b' },
				{ 'slack-a': 'Bearer other-account', 'slack-b': 'Bearer legacy-token' },
			],
			afterRevocation: [
				{ 'slack-a': undefined, 'slack-b': 'Bearer token-b' },
				{ 'slack-a': 'Bearer other-account', 'slack-b': 'Bearer legacy-token' },
			],
			afterLegacy: [
				{ 'slack-a': 'Bearer legacy-rotated', 'slack-b': 'Bearer legacy-rotated' },
				{ 'slack-a': 'Bearer legacy-rotated', 'slack-b': 'Bearer legacy-rotated' },
			],
			reloaded: ['first', 'first', 'second', 'first', 'first', 'second'], globalTokens: [[serverUrl, 'legacy-rotated']],
		});
	});

	test('GitHub MCP injection respects unowned server enablement', () => {
		const createHarness = (enabled: boolean, customizationEnabled: boolean, token: string | undefined): ICodexGitHubMcpHarness => Object.assign(Object.create(CodexAgent.prototype), {
			_configurationService: { getRootValue: () => undefined },
			_sessionMcpDiscoveries: new Map(),
			_enabledClientPlugins: () => [],
			_mcpAuthTokens: new Map(),
			_mcpAuthTokensBySession: new ResourceMap(),
			_launchOwner: () => URI.parse('ahp-session:/test'),
			_githubMcpServerEnabled: enabled,
			_githubToken: token,
			_gitHubMcpServerConfiguration: token ? createGitHubMcpServerConfiguration('https://api.githubcopilot.com') : undefined,
			_isMcpServerEnabledForSdk: (_session: unknown, name: string) => name !== 'github-mcp-server' || customizationEnabled,
		});

		const enabledServers = createHarness(true, true, 'token')._buildSessionMcpServers({ sessionId: 'enabled', workingDirectory: URI.file('/work') });
		const customizationDisabledServers = createHarness(true, false, 'token')._buildSessionMcpServers({ sessionId: 'customization-disabled', workingDirectory: URI.file('/work') });
		const settingDisabledServers = createHarness(false, true, 'token')._buildSessionMcpServers({ sessionId: 'setting-disabled', workingDirectory: URI.file('/work') });
		const unauthenticatedServers = createHarness(true, true, undefined)._buildSessionMcpServers({ sessionId: 'unauthenticated', workingDirectory: URI.file('/work') });

		assert.deepStrictEqual({
			enabled: enabledServers['github-mcp-server'],
			customizationDisabled: customizationDisabledServers['github-mcp-server'],
			settingDisabled: settingDisabledServers['github-mcp-server'],
			unauthenticated: unauthenticatedServers['github-mcp-server'],
		}, {
			enabled: {
				url: 'https://api.githubcopilot.com/mcp',
				http_headers: {
					'X-MCP-Features': 'remote_mcp_ui_apps,mcp_apps_disable_form_deferral',
					'X-MCP-Tools': getGitHubMcpTools(false).join(','),
				},
			},
			customizationDisabled: undefined,
			settingDisabled: undefined,
			unauthenticated: undefined,
		});

		const aliasedServers = Object.assign(Object.create(CodexAgent.prototype), {
			_configurationService: { getRootValue: () => ({ alias: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' } }) },
			_sessionMcpDiscoveries: new Map(),
			_enabledClientPlugins: () => [],
			_mcpAuthTokens: new Map(),
			_mcpAuthTokensBySession: new ResourceMap(),
			_launchOwner: () => URI.parse('ahp-session:/test'),
			_githubMcpServerEnabled: true,
			_githubToken: 'token',
			_gitHubMcpServerConfiguration: createGitHubMcpServerConfiguration('https://api.githubcopilot.com'),
			_isMcpServerEnabledForSdk: () => true,
		}) as ICodexGitHubMcpHarness;
		assert.deepStrictEqual(aliasedServers._buildSessionMcpServers({ sessionId: 'alias', workingDirectory: URI.file('/work') }), {
			alias: { url: 'https://api.githubcopilot.com/mcp/' },
		});
	});

	test('Agent Merge turns omit only GitHub MCP servers', () => {
		const harness = Object.assign(Object.create(CodexAgent.prototype), {
			_configurationService: {
				getRootValue: () => ({
					'component-explorer': { type: 'stdio', command: 'npm', args: ['exec', '--', 'component-explorer', 'mcp'] },
					corp: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
				}),
			},
			_sessionMcpDiscoveries: new Map(),
			_enabledClientPlugins: () => [],
			_mcpAuthTokens: new Map(),
			_mcpAuthTokensBySession: new ResourceMap(),
			_launchOwner: () => URI.parse('ahp-session:/test'),
			_githubMcpServerEnabled: true,
			_githubToken: 'token',
			_gitHubMcpServerConfiguration: createGitHubMcpServerConfiguration('https://api.githubcopilot.com'),
			_isMcpServerEnabledForSdk: () => true,
		}) as ICodexGitHubMcpHarness;
		const session = { sessionId: 'agent-merge', workingDirectory: URI.file('/work') };

		assert.deepStrictEqual({
			regularTurn: Object.keys(harness._buildSessionMcpServers(session)),
			agentMergeTurn: harness._buildSessionMcpServers({ ...session, agentMergeTurn: true }),
		}, {
			regularTurn: ['component-explorer', 'corp'],
			agentMergeTurn: {
				'component-explorer': { command: 'npm', args: ['exec', '--', 'component-explorer', 'mcp'] },
			},
		});
	});

	test('clears GitHub MCP credentials when the GitHub endpoint changes', () => {
		const proxyTokens: string[] = [];
		let modelRefreshes = 0;
		let reconciliations = 0;
		const harness = Object.assign(Object.create(CodexAgent.prototype), {
			_githubToken: 'token',
			_gitHubMcpServerConfiguration: createGitHubMcpServerConfiguration('https://api.enterprise.githubcopilot.com'),
			_connection: { kind: 'ready', proxyHandle: { setToken: (token: string) => proxyTokens.push(token) } },
			_queueModelRefresh: () => { modelRefreshes++; },
			_sessions: new Map([['session', {}]]),
			_reconcileMaterializedCustomizations: async () => { reconciliations++; },
		}) as ICodexGitHubEndpointChangeHarness & { _githubToken?: string; _gitHubMcpServerConfiguration?: object };

		harness._handleGitHubEndpointChange();

		assert.deepStrictEqual({
			token: harness._githubToken,
			configuration: harness._gitHubMcpServerConfiguration,
			proxyTokens,
			modelRefreshes,
			reconciliations,
		}, {
			token: undefined,
			configuration: undefined,
			proxyTokens: [''],
			modelRefreshes: 1,
			reconciliations: 1,
		});
	});

	test('does not commit stale GitHub authentication after an endpoint change', async () => {
		const resolution = new DeferredPromise<ReturnType<typeof createGitHubMcpServerConfiguration>>();
		const proxyTokens: string[] = [];
		let reconciliations = 0;
		const copilotResource = { resource: 'https://api.github.com/copilot_internal/user' };
		const harness = Object.assign(Object.create(CodexAgent.prototype), {
			_gitHubEndpointService: { getCopilotResource: () => copilotResource, getRepoResource: () => ({ resource: 'https://api.github.com' }) },
			_githubAuthenticationGeneration: 0,
			_githubToken: undefined,
			_gitHubMcpServerConfiguration: undefined,
			_resolveGitHubMcpServerConfiguration: async () => resolution.p,
			_connection: { kind: 'ready', proxyHandle: { setToken: (token: string) => proxyTokens.push(token) } },
			_queueModelRefresh: () => { },
			_sessions: new Map([['session', {}]]),
			_reconcileMaterializedCustomizations: async () => { reconciliations++; },
			_logService: new NullLogService(),
			_refreshProviderConfiguration: async () => { },
		}) as ICodexAuthenticateHarness & ICodexGitHubEndpointChangeHarness & { _githubToken?: string; _gitHubMcpServerConfiguration?: object };

		const authenticating = harness.authenticate(copilotResource.resource, 'old-token');
		harness._handleGitHubEndpointChange();
		resolution.complete(createGitHubMcpServerConfiguration('https://api.enterprise.githubcopilot.com'));
		await authenticating;

		assert.deepStrictEqual({
			token: harness._githubToken,
			configuration: harness._gitHubMcpServerConfiguration,
			proxyTokens,
			reconciliations,
		}, {
			token: undefined,
			configuration: undefined,
			proxyTokens: [''],
			reconciliations: 1,
		});
	});

	test('does not treat a transient host configuration scope as a chat backing', () => {
		const session = AgentSession.uri('codex', 'session-1');

		const result = resolveConversationSession(emptyHarness(), URI.parse('untitled:conversation'), {
			resource: URI.parse('untitled:conversation'),
			sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session),
		});

		assert.strictEqual(result, undefined);
	});

	test('resolves a bound conversation URI from the recorded session binding', () => {
		const session = AgentSession.uri('codex', 'session-2');
		const chat = URI.parse('untitled:bound');
		const harness: ICodexConversationResolverHarness = {
			id: CODEX_AGENT_PROVIDER_ID,
			_sessionIdByChatUri: new Map([[chat.toString(), 'session-2']]),
		};

		const result = resolveConversationSession(harness, chat);

		assert.strictEqual(result?.toString(), session.toString());
	});

	test('resolution uses only a recorded binding', () => {
		const session = AgentSession.uri('codex', 'session-3');
		const defaultChat = URI.parse(buildDefaultChatUri(session));

		assert.deepStrictEqual({
			// The legacy "a codex session URI addresses its own chat" adapter is
			// gone: an unbound session URI is not self-resolving any more.
			unboundSessionUri: resolveConversationSession(emptyHarness(), session)?.toString(),
			// Nor is a chat URI recognized by shape or by the configuration scope
			// supplied in host context. That scope does not identify a peer's
			// independent backing thread.
			unboundDefaultChat: resolveConversationSession(emptyHarness(), defaultChat)?.toString(),
			withHostContext: resolveConversationSession(emptyHarness(), defaultChat, { sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session), resource: defaultChat })?.toString(),
			foreignUri: resolveConversationSession(emptyHarness(), URI.parse('untitled:unknown'))?.toString(),
		}, {
			unboundSessionUri: undefined,
			unboundDefaultChat: undefined,
			withHostContext: undefined,
			foreignUri: undefined,
		});
	});

	test('creates MCP customization state only after a concrete chat is bound', () => {
		const store = new DisposableStore();
		const stateManager = store.add(new AgentHostStateManager(new NullLogService()));
		const customizations = new CodexClientCustomizationStore();
		const session: ICodexMcpControllerSession = {
			sessionId: 'session-1',
			sessionUri: AgentSession.uri('codex', 'session-1'),
			owner: fixedChatOwnerRef(AgentSession.uri('codex', 'session-1')),
			chatChannel: undefined,
			clientCustomizations: customizations,
			mcpController: undefined,
		};
		const pluginUri = 'file:///plugins/azure';
		const harness: ICodexMcpControllerHarness = {
			id: CODEX_AGENT_PROVIDER_ID,
			_instantiationService: {
				createInstance: (_ctor, options) => store.add(new McpCustomizationController(options, stateManager)),
			},
			_customizationEnablementService: {
				resolve: (_session, target) => ({
					kind: 'resolved',
					enablement: target.owningPluginSource?.toString() === pluginUri
						? [{ kind: CustomizationEnablementKind.Global, enabled: false }]
						: [],
					enabled: false,
					workingDirectory: { kind: 'workspaceless' },
				}),
			},
			_emitMcpCustomizationAction: () => { },
			_preferredMcpPublisher: () => session,
			_switchMcpPublisher: () => { },
		};
		const beforeChatBinding = getOrCreateMcpController(harness, session);
		session.chatChannel = URI.parse(buildDefaultChatUri(session.sessionUri));
		const controller = getOrCreateMcpController(harness, session);
		assert.ok(controller);
		const plugin = {
			synced: { customization: { id: 'azure-plugin', uri: pluginUri } },
			parsed: { mcpServers: [{ name: 'azure' }] },
		} as unknown as ICodexClientPlugin;

		customizations.setClient('client', [plugin]);
		customizations.setEnabled('azure-plugin', false);

		const topLevel: McpServerCustomization = {
			type: CustomizationType.McpServer,
			id: 'mcp-top-level:codex:session-1:azure',
			uri: 'mcp-top-level:codex:session-1:azure',
			name: 'azure',
			state: { kind: McpServerStatus.Starting },
		};
		const nested: McpServerCustomization = {
			...topLevel,
			id: 'mcp-child:azure',
			uri: `${pluginUri}/.mcp.json`,
		};
		const owner = controller.pluginMcpServerSources?.get('azure');
		controller.applyOne({ name: 'azure', state: { kind: McpServerStatus.Starting } });
		const topLevelEnablement = controller.topLevelCustomizations()[0]?.enablement;

		assert.deepStrictEqual({
			beforeChatBinding,
			owner,
			topLevelKey: getCustomizationEnablementKey(targetForMcpServer(topLevel, owner, false), CustomizationEnablementKind.Global),
			nestedKey: getCustomizationEnablementKey(targetForMcpServer(nested, pluginUri, false), CustomizationEnablementKind.Global),
			topLevelEnablement,
		}, {
			beforeChatBinding: undefined,
			owner: pluginUri,
			topLevelKey: `${pluginUri}#mcp=azure`,
			nestedKey: `${pluginUri}#mcp=azure`,
			topLevelEnablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }],
		});

		store.dispose();
	});

	test('routes MCP requests only to the exact bound chat', async () => {
		const session = AgentSession.uri('codex', 'session-1');
		const boundChat = URI.parse(buildDefaultChatUri(session));
		const staleChat = URI.parse(buildDefaultChatUri(AgentSession.uri('codex', 'stale')));
		const harness: ICodexMcpRequestHarness = {
			_sessionIdByChatUri: new Map([
				[boundChat.toString(), 'session-1'],
				[staleChat.toString(), 'session-1'],
			]),
			_sessions: new Map([['session-1', { chatChannel: boundChat }]]),
			_mcpInventory: {
				forThread: () => new Map([['server', {
					state: { kind: McpServerStatus.Ready },
					tools: [],
					resources: [],
					resourceTemplates: [],
				}]]),
			},
		};

		assert.deepStrictEqual({
			result: await handleMcpRequest(harness, boundChat),
			staleRejected: await handleMcpRequest(harness, staleChat).then(
				() => false,
				error => error instanceof Error && error.message.startsWith('Method not found: no active chat'),
			),
		}, {
			result: { tools: [] },
			staleRejected: true,
		});
	});

	test('listChatsToMigrate returns only known Codex chats without provenance', async () => {
		const knownInternal = AgentSession.uri('codex', 'known-internal');
		const knownExternal = AgentSession.uri('codex', 'known-external');
		const unknownExternal = AgentSession.uri('codex', 'unknown-external');
		const chats = [
			{ chat: URI.parse(buildDefaultChatUri(knownInternal)), startTime: 1, modifiedTime: 2 },
			{ chat: URI.parse(buildDefaultChatUri(knownExternal)), startTime: 3, modifiedTime: 4 },
			{ chat: URI.parse(buildDefaultChatUri(unknownExternal)), startTime: 5, modifiedTime: 6 },
		];
		const listChatsToMigrate = (CodexAgent.prototype as unknown as {
			listChatsToMigrate(this: {
				_activated: boolean;
				_isCatalogSdkAvailable(): Promise<boolean>;
				_markCatalogStartupContext(sdkAvailability: 'available' | 'unavailable' | 'unknown'): void;
				_listCodexChats(kind: 'migration' | 'discovery'): Promise<typeof chats | undefined>;
				_isKnownCodexChat(chat: (typeof chats)[number]): Promise<boolean>;
				_logService: { info(message: string): void };
			}): Promise<typeof chats | undefined | typeof AgentChatMigrationDeferred>;
		}).listChatsToMigrate;
		// Deferred while the SDK is absent: the catalog it reads lives inside one,
		// and fetching it is the user's call.
		let sdkIsLocal = false;
		const harness = {
			_activated: true,
			_logService: { info: () => { } },
			_isCatalogSdkAvailable: async () => sdkIsLocal,
			_markCatalogStartupContext: () => { },
			_listCodexChats: async () => chats,
			_isKnownCodexChat: async (chat: (typeof chats)[number]) => {
				const id = AgentSession.id(URI.parse(requireMintedTestChatOwner(chat.chat)));
				return id !== 'unknown-external';
			},
		};

		const inactive = await listChatsToMigrate.call({ ...harness, _activated: false });
		const cold = await listChatsToMigrate.call(harness);
		sdkIsLocal = true;
		const result = await listChatsToMigrate.call(harness);
		const empty = await listChatsToMigrate.call({ ...harness, _listCodexChats: async () => [], _isKnownCodexChat: async () => false });
		const unavailable = await listChatsToMigrate.call({ ...harness, _listCodexChats: async () => undefined });

		assert.deepStrictEqual({ inactive, cold, result, empty, unavailable }, {
			inactive: AgentChatMigrationDeferred,
			cold: AgentChatMigrationDeferred,
			result: chats.slice(0, 2),
			empty: [],
			unavailable: undefined,
		});
	});

	test('activated discovery classifies known Codex chats as internal and unknown chats as external', async () => {
		const knownInternal = AgentSession.uri('codex', 'known-internal');
		const knownExternal = AgentSession.uri('codex', 'known-external');
		const unknownExternal = AgentSession.uri('codex', 'unknown-external');
		const chats = [
			{ chat: URI.parse(buildDefaultChatUri(knownInternal)), startTime: 1, modifiedTime: 2 },
			{ chat: URI.parse(buildDefaultChatUri(knownExternal)), startTime: 3, modifiedTime: 4 },
			{ chat: URI.parse(buildDefaultChatUri(unknownExternal)), startTime: 5, modifiedTime: 6 },
		];
		const emitted: unknown[] = [];
		const emitCodexChats = (CodexAgent.prototype as unknown as {
			_emitCodexChats(this: {
				_isShuttingDown: boolean;
				_connectionGeneration: number;
				_discoveredCodexChats: Map<string, (typeof chats)[number]>;
				_store: { isDisposed: boolean };
				_listCodexChats(): Promise<typeof chats>;
				_isKnownCodexChat(chat: (typeof chats)[number]): Promise<boolean>;
				_onDidDiscoverChats: { fire(chats: readonly unknown[]): void };
				_logService: { warn(message: string): void };
				_recordFirstDiscoveryResult(chats: readonly IAgentDiscoveredChat[]): void;
			}): Promise<boolean>;
		})._emitCodexChats;

		const result = await emitCodexChats.call({
			_isShuttingDown: false,
			_connectionGeneration: 0,
			_discoveredCodexChats: new Map(),
			_store: { isDisposed: false },
			_listCodexChats: async () => chats,
			_isKnownCodexChat: async chat => {
				const id = AgentSession.id(URI.parse(requireMintedTestChatOwner(chat.chat)));
				return id !== 'unknown-external';
			},
			_onDidDiscoverChats: { fire: chats => emitted.push(...chats) },
			_logService: { warn: () => { } },
			_recordFirstDiscoveryResult: () => { },
		});

		assert.deepStrictEqual({ result, emitted }, {
			result: true,
			emitted: [
				{ ...chats[0], external: false },
				{ ...chats[1], external: false },
				{ ...chats[2], external: true },
			],
		});
	});
});
