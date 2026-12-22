/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Agent host end-to-end tests (Copilot).
 *
 * The cross-provider portion lives in {@link defineAgentHostE2ETests}; this
 * file layers on Copilot-specific assertions (cost metadata, cd-prefix
 * stripping).
 *
 * These run by default in deterministic replay mode against committed YAML
 * fixtures (no token, no network). To re-record the fixtures against real CAPI,
 * set `AGENT_HOST_REPLAY_RECORD=1`:
 *
 *   AGENT_HOST_REPLAY_RECORD=1 ./scripts/test-integration.sh --run src/vs/platform/agentHost/test/node/e2e/providers/copilotAgentHostE2E.integrationTest.ts
 *
 * Recording auth: the token is obtained from `gh auth token`, or override with
 * `GITHUB_TOKEN=ghp_xxx`. Replay needs no credential.
 *
 * SAFETY: Recording creates real agent sessions backed by the Copilot SDK.
 * Prompts are kept to read-only questions, safe `echo` commands, and isolated
 * temp directories.
 */

import assert from 'assert';
import { mkdir, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from '../../../../../../base/common/path.js';
import { URI } from '../../../../../../base/common/uri.js';
import { CollectAgentHostDebugLogsExtensionMethod, type IAgentHostExtensionCommandMap } from '../../../../common/agentHostExtensionProtocol.js';
import { AgentHostHandoffsEnabledConfigKey } from '../../../../common/agentHostSchema.js';
import { readToolCallMeta } from '../../../../common/meta/agentToolCallMeta.js';
import { ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, MessageAttachmentKind, MessageKind, PendingMessageKind, ResponsePartKind, ROOT_STATE_URI, ToolCallConfirmationReason, ToolCallContributorKind, ToolCallStatus, ToolResultContentType, TurnState, getErrorResponsePart, getInlineToolInput, type MessageAttachment } from '../../../../common/state/sessionState.js';
import { ActionType, type ChatErrorAction, type ChatInputRequestedAction, type ChatToolCallCompleteAction, type ChatToolCallDeltaAction, type ChatToolCallReadyAction, type ChatToolCallStartAction, type ChatUsageAction } from '../../../../common/state/sessionActions.js';
import { PROTOCOL_VERSION } from '../../../../common/state/protocol/version/registry.js';
import {
	AgentHostE2EServerLease, assertToolCallCompleteText, createRealSession, dispatchTurn,
	driveTurnToCompletion, driveTurnWithAttachmentsToCompletion, removeTempDirs, resolveGitHubToken, runAhpSnapshotTest,
} from '../harness/agentHostE2ETestHarness.js';
import { assertRecordedAhpSnapshot, waitForChatTurnComplete } from '../harness/ahpSnapshot.js';
import { summarizeAnthropicRequest, summarizeResponsesRequest } from '../harness/capiWireCodec.js';
import { defineAgentHostE2ETests } from '../suites/agentHostE2ESuites.js';
import { fetchSessionWithChat, getActionEnvelope, isActionNotification, TestProtocolClient, defaultChatChannel } from '../../serverIntegrationTestHelpers.js';
import { COPILOT_CONFIG } from './copilotTestConfiguration.js';
import { createTestDirectory } from '../harness/testDirectories.js';
import { agentModelConfigurationReportKey, readAgentModelConfigurationReport } from '../../../../common/agentModelConfiguration.js';

const RECORD_ONLY = process.env['AGENT_HOST_REPLAY_RECORD'] === '1';
const RECORD = RECORD_ONLY || process.env['AGENT_HOST_UPDATE_SNAPSHOTS'] === '1';
const isWindows = process.platform === 'win32';
type DebugLogsArtifactResult = IAgentHostExtensionCommandMap[typeof CollectAgentHostDebugLogsExtensionMethod]['result'];

defineAgentHostE2ETests(COPILOT_CONFIG);

suite('Agent Host E2E — Copilot (Copilot-specific)', function () {

	let client: TestProtocolClient;
	let lease: AgentHostE2EServerLease | undefined;
	const createdSessions: string[] = [];
	const tempDirs: string[] = [];

	// The lease fronts the server with the record/replay proxy: these tests
	// replay committed fixtures by default (tokenless) and record against real
	// CAPI with `AGENT_HOST_REPLAY_RECORD=1`, mirroring the shared suite. In
	// replay the lease reuses one server across the suite and swaps the fixture
	// per test; while recording it starts a fresh server per test.
	suiteSetup(function () {
		lease = new AgentHostE2EServerLease(COPILOT_CONFIG);
	});

	setup(async function () {
		this.timeout(60_000);
		if (!lease) {
			throw new Error('Agent Host E2E server lease was not initialized.');
		}
		({ client } = await lease.acquire(this.currentTest?.title ?? 'unknown'));
	});

	teardown(async function () {
		this.timeout(120_000);
		if (!lease) {
			throw new Error('Agent Host E2E server lease was not initialized.');
		}
		const failed = this.currentTest?.state === 'failed';
		if (failed) {
			lease.dumpRuntimeLogsOnFailure(this.currentTest?.title ?? 'unknown');
		}
		const errors: Error[] = [];
		try {
			await lease.release(createdSessions, failed);
		} catch (error) {
			errors.push(error instanceof Error ? error : new Error(String(error)));
		}
		try {
			await removeTempDirs(tempDirs);
		} catch (error) {
			errors.push(error instanceof Error ? error : new Error(String(error)));
		}
		if (errors.length > 0) {
			throw new AggregateError(errors, 'Failed to dispose Copilot-specific E2E test resources');
		}
	});

	test('materialized Copilot debug collection includes session event log', async function () {
		this.timeout(180_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'ahp-copilot-debug-logs-'));
		tempDirs.push(workingDirectory);
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, 'copilot-debug-logs', createdSessions, URI.file(workingDirectory));
		await driveTurnToCompletion(client, sessionUri, 'turn-copilot-debug-logs', 'Reply exactly "ready".', 1);

		const debugLogs = await client.call<DebugLogsArtifactResult>(CollectAgentHostDebugLogsExtensionMethod, {
			kind: 'archive',
			session: sessionUri,
		});
		await client.waitForNotification(notification => {
			if (!isActionNotification(notification, ActionType.SessionConfigChanged)) {
				return false;
			}
			const envelope = getActionEnvelope(notification);
			return envelope.channel === sessionUri && envelope.action.type === ActionType.SessionConfigChanged
				&& readAgentModelConfigurationReport(envelope.action.config, defaultChatChannel(sessionUri))?.current?.id === COPILOT_CONFIG.createSessionModelTarget;
		});
		const state = await fetchSessionWithChat(client, sessionUri);
		const report = readAgentModelConfigurationReport(state.config?.values, defaultChatChannel(sessionUri));

		assert.deepStrictEqual({
			providerLogsIncluded: debugLogs.providerLogsIncluded,
			hasEventsLog: debugLogs.entries.some(entry => entry.path === 'events.jsonl'),
			modelReportReadOnly: state.config?.schema.properties[agentModelConfigurationReportKey]?.readOnly,
			reportedModel: report?.current?.id,
			reportedModelReadOnly: report?.models[COPILOT_CONFIG.createSessionModelTarget!]?.readOnly,
		}, {
			providerLogsIncluded: true,
			hasEventsLog: true,
			modelReportReadOnly: true,
			reportedModel: COPILOT_CONFIG.createSessionModelTarget,
			reportedModelReadOnly: [],
		});
	});

	test('structured ask_user collects multiple answers in one request', async function () {
		this.timeout(180_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'ahp-copilot-bulk-input-'));
		tempDirs.push(workingDirectory);
		const session = await createRealSession(client, COPILOT_CONFIG, 'copilot-bulk-input', createdSessions, URI.file(workingDirectory));
		const turnId = 'turn-bulk-input';
		const result = await driveTurnToCompletion(client, session, turnId,
			'Call ask_user exactly once with message "Choose preferences" and two string fields in requestedSchema.properties: fruit with enum ["Apple", "Banana"], then color with enum ["Blue", "Green"]. After both answers, reply exactly "preferences collected". Do not call any other tool.',
			1);
		const requests = client.receivedNotifications(notification => isActionNotification(notification, ActionType.ChatInputRequested))
			.map(notification => (getActionEnvelope(notification).action as ChatInputRequestedAction).request);

		assertToolCallCompleteText(client, {
			channel: defaultChatChannel(session),
			turnId,
			toolNames: ['ask_user'],
			expected: [/\bFruit:\s*Apple\b/, /\bColor:\s*Blue\b/],
			success: true,
		});
		assert.deepStrictEqual({
			requestCount: requests.length,
			questions: requests[0]?.questions?.map(question => ({ id: question.id, kind: question.kind })),
			response: result.responseText.trim(),
		}, {
			requestCount: 1,
			questions: [
				{ id: 'fruit', kind: ChatInputQuestionKind.SingleSelect },
				{ id: 'color', kind: ChatInputQuestionKind.SingleSelect },
			],
			response: 'preferences collected',
		});
	});

	test('custom agent handoff runs the authored prompt after approval', async function () {
		this.timeout(180_000);
		assert.ok(lease);
		const workspace = createTestDirectory(join(tmpdir(), 'ahp-copilot-handoff-'));
		tempDirs.push(workspace);
		const agents = join(workspace, '.github', 'agents');
		await mkdir(agents, { recursive: true });
		const planner = join(agents, 'planner.agent.md');
		const implementer = join(agents, 'implementer.agent.md');
		const followup = 'Reply with the exact sentinel from your agent instructions.';
		await writeFile(planner, [
			'---',
			'name: Planner',
			'description: Makes a short plan',
			'tools: [view]',
			'handoffs:',
			'  - label: Start Implementation',
			'    agent: Implementer',
			`    prompt: ${followup}`,
			'    send: false',
			'---',
			'Make a one-step plan. Offer the configured handoff as your final action.',
		].join('\n'));
		await writeFile(implementer, '---\nname: Implementer\ndescription: Returns an implementation sentinel\n---\nReply exactly "HANDOFF_IMPLEMENTER_OK". Do not call tools.');

		async function setHandoffsEnabled(enabled: boolean, clientSeq: number): Promise<void> {
			const applied = client.waitForNotification(n =>
				isActionNotification(n, ActionType.RootConfigChanged)
				&& getActionEnvelope(n).channel === ROOT_STATE_URI
				&& getActionEnvelope(n).origin?.clientSeq === clientSeq,
				30_000,
			);
			client.dispatch({
				channel: ROOT_STATE_URI,
				clientSeq,
				action: { type: ActionType.RootConfigChanged, config: { [AgentHostHandoffsEnabledConfigKey]: enabled } },
			});
			await applied;
		}

		try {
			const session = await createRealSession(client, COPILOT_CONFIG, 'copilot-handoff', createdSessions, URI.file(workspace), async () => {
				await client.call('subscribe', { channel: ROOT_STATE_URI });
				await setHandoffsEnabled(true, 1);
			});
			const chat = defaultChatChannel(session);
			const firstTurnId = 'turn-plan';
			client.dispatch({
				channel: chat,
				clientSeq: 2,
				action: {
					type: ActionType.ChatTurnStarted,
					turnId: firstTurnId,
					startedAt: new Date().toISOString(),
					message: { text: 'Plan how to greet a visitor.', origin: { kind: MessageKind.User }, agent: { uri: URI.file(planner).toString() } },
				},
			});
			const input = await client.waitForNotification(n =>
				isActionNotification(n, ActionType.ChatInputRequested) && getActionEnvelope(n).channel === chat, 90_000);
			const { request } = getActionEnvelope(input).action as ChatInputRequestedAction;
			const question = request.questions?.[0];
			assert.ok(question?.kind === ChatInputQuestionKind.SingleSelect);
			const paused = await fetchSessionWithChat(client, session);
			assert.deepStrictEqual({
				options: question.options.map(option => ({ label: option.label, includesPrompt: option.description?.includes(followup) })),
				messageIncludesPrompt: question.message.includes(followup),
				activeTurn: paused.activeTurn?.id,
				queued: paused.queuedMessages ?? [],
				generatedInstructionsReachedModel: lease.observedModelRequestBodies.some(body => body.includes('## Handoffs') && body.includes(followup)),
			}, {
				options: [{ label: 'Start Implementation', includesPrompt: true }],
				messageIncludesPrompt: false,
				activeTurn: firstTurnId,
				queued: [],
				generatedInstructionsReachedModel: true,
			});

			client.dispatch({
				channel: chat,
				clientSeq: 3,
				action: {
					type: ActionType.ChatInputCompleted,
					requestId: request.id,
					response: ChatInputResponseKind.Accept,
					answers: {
						[question.id]: {
							state: ChatInputAnswerState.Submitted,
							value: { kind: ChatInputAnswerValueKind.Selected, value: question.options[0].id },
						},
					},
				},
			});
			const next = getActionEnvelope(await client.waitForNotification(n => {
				if (!isActionNotification(n, ActionType.ChatTurnStarted)) {
					return false;
				}
				const { channel, action } = getActionEnvelope(n);
				return channel === chat && action.type === ActionType.ChatTurnStarted && action.turnId !== firstTurnId;
			}, 90_000)).action;
			assert.ok(next.type === ActionType.ChatTurnStarted);
			await waitForChatTurnComplete(client, chat, next.turnId);
			const finished = await fetchSessionWithChat(client, session);
			assert.deepStrictEqual({
				turns: finished.turns.map(turn => ({ id: turn.id, state: turn.state })),
				followup: next.message.text,
				origin: next.message.origin.kind,
				agent: next.message.agent?.uri,
				targetInstructionsReachedModel: lease.observedModelRequestBodies.at(-1)?.includes('HANDOFF_IMPLEMENTER_OK'),
				response: finished.turns[1]?.responseParts.flatMap(part => part.kind === ResponsePartKind.Markdown ? [part.content] : []).join('').trim(),
			}, {
				turns: [{ id: firstTurnId, state: TurnState.Complete }, { id: next.turnId, state: TurnState.Complete }],
				followup,
				origin: MessageKind.Tool,
				agent: URI.file(implementer).toString(),
				targetInstructionsReachedModel: true,
				response: 'HANDOFF_IMPLEMENTER_OK',
			});
		} finally {
			await setHandoffsEnabled(false, 4);
		}
	});

	test('client tool reaches ready after start and completes', async function () {
		this.timeout(180_000);
		await runAhpSnapshotTest(client, COPILOT_CONFIG, this.test!, createdSessions, tempDirs, {
			// Sandbox metadata can arrive on either side of tool registration.
			ignoredActionTypes: [ActionType.ChatUsage, ActionType.SessionMetaChanged],
		});

		const start = client.receivedNotifications(n => isActionNotification(n, 'chat/toolCallStart'))
			.map(n => getActionEnvelope(n).action as ChatToolCallStartAction)
			.find(action => action.toolName === 'get_magic_word');
		const ready = start && client.receivedNotifications(n => isActionNotification(n, 'chat/toolCallReady'))
			.map(n => getActionEnvelope(n).action as ChatToolCallReadyAction)
			.find(action => action.toolCallId === start.toolCallId);
		const deltas = start && client.receivedNotifications(n => isActionNotification(n, 'chat/toolCallDelta'))
			.map(n => getActionEnvelope(n).action as ChatToolCallDeltaAction)
			.filter(action => action.toolCallId === start.toolCallId);

		// The AHP snapshot projects contributor metadata only on Start, so Ready ownership needs an explicit assertion.
		assert.deepStrictEqual({
			startContributor: start?.contributor,
			readyContributor: ready?.contributor,
			deltaCount: deltas?.length,
		}, {
			startContributor: { kind: ToolCallContributorKind.Client, clientId: 'copilot-client-tool' },
			readyContributor: { kind: ToolCallContributorKind.Client, clientId: 'copilot-client-tool' },
			deltaCount: 0,
		});
	});

	// Windows restores the failed turn as cancelled and drops its persisted request error.
	(isWindows ? test.skip : test)('request error survives a host restart', async function () {
		this.timeout(180_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-error-restart-'));
		tempDirs.push(workingDirectory);
		const clientId = 'copilot-error-restart';
		const prompt = 'Reply exactly "unreachable".';
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, clientId, createdSessions, URI.file(workingDirectory));
		const chatUri = defaultChatChannel(sessionUri);

		await driveTurnToCompletion(client, sessionUri, 'turn-error-seed', 'Reply exactly "READY".', 1);
		if (!lease) {
			throw new Error('Agent Host E2E server lease was not initialized.');
		}
		if (RECORD) {
			lease.setRecordingModelResponse({
				status: 500,
				headers: {
					'content-type': 'application/json',
					'x-request-id': 'agent-host-e2e-error',
				},
				body: '{"type":"error","error":{"type":"api_error","message":"deterministic Agent Host E2E failure"}}',
			});
		}

		dispatchTurn(client, sessionUri, 'turn-error-restart', prompt, 2);
		const liveNotification = await client.waitForNotification(notification =>
			isActionNotification(notification, 'chat/error')
			&& getActionEnvelope(notification).channel === chatUri,
			90_000,
		);
		const liveErrorPart = (getActionEnvelope(liveNotification).action as ChatErrorAction).part;
		assert.strictEqual(liveErrorPart.resumable, true);

		client = await lease.restart();
		client.setWorkingDirectory(workingDirectory);
		await client.call('initialize', { channel: ROOT_STATE_URI, protocolVersions: [PROTOCOL_VERSION], clientId: `${clientId}-reopened` }, 30_000);
		await client.call('authenticate', {
			channel: ROOT_STATE_URI,
			resource: 'https://api.github.com',
			token: COPILOT_CONFIG.githubToken ?? resolveGitHubToken(),
		}, 30_000);

		const reopened = await fetchSessionWithChat(client, sessionUri);
		const restoredTurn = reopened.turns.find(turn => turn.message.text === prompt);
		assert.deepStrictEqual({
			state: restoredTurn?.state,
			error: getErrorResponsePart(restoredTurn)?.error,
			resumable: getErrorResponsePart(restoredTurn)?.resumable,
		}, {
			state: TurnState.Error,
			error: liveErrorPart.error,
			resumable: true,
		});
	});

	test('resumes a failed turn in place', async function () {
		this.timeout(180_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-failed-turn-resume-'));
		tempDirs.push(workingDirectory);
		const prompt = '$error';
		if (!lease) {
			throw new Error('Agent Host E2E server lease was not initialized.');
		}
		await lease.release([], true);
		await lease.dispose();
		lease = new AgentHostE2EServerLease(COPILOT_CONFIG);
		({ client } = await lease.acquire(this.test!.title));
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, 'copilot-failed-turn-resume', createdSessions, URI.file(workingDirectory));
		const chatUri = defaultChatChannel(sessionUri);
		const turnId = 'turn-failed-resume';
		client.dispatch({
			channel: sessionUri,
			clientSeq: 1,
			action: { type: ActionType.SessionTitleChanged, title: 'Recovery test' },
		});
		await client.waitForNotification(notification =>
			isActionNotification(notification, ActionType.SessionTitleChanged)
			&& getActionEnvelope(notification).channel === sessionUri,
			30_000,
		);

		client.beginAhpSnapshotRound();
		dispatchTurn(client, sessionUri, turnId, prompt, 2);
		const errorNotification = await client.waitForNotification(notification =>
			isActionNotification(notification, ActionType.ChatError)
			&& getActionEnvelope(notification).channel === chatUri,
			90_000,
		);
		const errorEnvelope = getActionEnvelope(errorNotification);
		const errorAction = errorEnvelope.action as ChatErrorAction;
		assert.strictEqual(errorAction.part.resumable, true);

		const peerClientId = 'copilot-failed-turn-resume-peer';
		const peer = await lease.connectClient();
		await peer.call('initialize', { channel: ROOT_STATE_URI, protocolVersions: [PROTOCOL_VERSION], clientId: peerClientId }, 30_000);
		await peer.call('subscribe', { channel: chatUri }, 30_000);
		const modelRequestCountBeforeResume = lease.observedModelRequestBodies.length;

		try {
			client.beginAhpSnapshotRound();
			const primaryResumeObserved = client.waitForNotification(notification =>
				isActionNotification(notification, ActionType.ChatTurnResume)
				&& getActionEnvelope(notification).channel === chatUri
				&& getActionEnvelope(notification).origin?.clientId === 'copilot-failed-turn-resume'
				&& getActionEnvelope(notification).origin?.clientSeq === 3,
				30_000,
			);
			const peerResumeObserved = client.waitForNotification(notification =>
				isActionNotification(notification, ActionType.ChatTurnResume)
				&& getActionEnvelope(notification).channel === chatUri
				&& getActionEnvelope(notification).origin?.clientId === peerClientId
				&& getActionEnvelope(notification).origin?.clientSeq === 1,
				30_000,
			);
			client.dispatch({
				channel: chatUri,
				clientSeq: 3,
				action: { type: ActionType.ChatTurnResume, turnId },
			});
			peer.dispatch({
				channel: chatUri,
				clientSeq: 1,
				action: { type: ActionType.ChatTurnResume, turnId },
			});
			await Promise.all([
				primaryResumeObserved,
				peerResumeObserved,
				...[client, peer].map(resumeClient => waitForChatTurnComplete(resumeClient, chatUri, turnId, errorEnvelope.serverSeq)),
			]);
			await assertRecordedAhpSnapshot(this.test!, client, { profile: 'behavior' });

			const [finalState, peerFinalState] = await Promise.all([
				fetchSessionWithChat(client, sessionUri),
				fetchSessionWithChat(peer, sessionUri),
			]);
			const resumeEnvelopes = client.receivedNotifications(notification =>
				isActionNotification(notification, ActionType.ChatTurnResume)
				&& getActionEnvelope(notification).channel === chatUri
				&& (getActionEnvelope(notification).action as { readonly turnId: string }).turnId === turnId,
			).map(getActionEnvelope);
			const acceptedResumes = resumeEnvelopes.filter(envelope => envelope.rejectionReason === undefined);
			const rejectedResumes = resumeEnvelopes.filter(envelope => envelope.rejectionReason !== undefined);
			const resumedRequest = lease.observedModelRequestBodies.at(-1);
			assert.ok(resumedRequest);
			const summarizedRequest = summarizeAnthropicRequest(resumedRequest) ?? summarizeResponsesRequest(resumedRequest);
			assert.ok(summarizedRequest);
			const promptOccurrences = summarizedRequest.messages
				.filter(message => message.role === 'user')
				.reduce((count, message) => count + (JSON.stringify(message.content).split(prompt).length - 1), 0);
			const summarizeTurns = (turns: typeof finalState.turns) => turns.map(turn => ({
				id: turn.id,
				message: turn.message.text,
				state: turn.state,
				errorCount: turn.responseParts.filter(part => part.kind === ResponsePartKind.Error).length,
			}));

			assert.deepStrictEqual({
				acceptedResumeCount: acceptedResumes.length,
				rejectedResumeCount: rejectedResumes.length,
				resumeOriginClientIds: resumeEnvelopes.map(envelope => envelope.origin?.clientId).sort(),
				continuationModelRequestCount: lease.observedModelRequestBodies.length - modelRequestCountBeforeResume,
				promptOccurrences,
				activeTurns: [finalState.activeTurn, peerFinalState.activeTurn],
				clientTurns: summarizeTurns(finalState.turns),
				peerTurns: summarizeTurns(peerFinalState.turns),
			}, {
				acceptedResumeCount: 1,
				rejectedResumeCount: 1,
				resumeOriginClientIds: ['copilot-failed-turn-resume', peerClientId],
				continuationModelRequestCount: 1,
				promptOccurrences: 1,
				activeTurns: [undefined, undefined],
				clientTurns: [{
					id: turnId,
					message: prompt,
					state: TurnState.Complete,
					errorCount: 1,
				}],
				peerTurns: [{
					id: turnId,
					message: prompt,
					state: TurnState.Complete,
					errorCount: 1,
				}],
			});
		} finally {
			peer.close();
		}
	});

	test('resumes the same turn after repeated failures', async function () {
		this.timeout(180_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-repeated-failed-turn-resume-'));
		tempDirs.push(workingDirectory);
		const prompt = '$error';
		if (!lease) {
			throw new Error('Agent Host E2E server lease was not initialized.');
		}
		await lease.release([], true);
		await lease.dispose();
		lease = new AgentHostE2EServerLease(COPILOT_CONFIG);
		({ client } = await lease.acquire(this.test!.title));
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, 'copilot-repeated-failed-turn-resume', createdSessions, URI.file(workingDirectory));
		const chatUri = defaultChatChannel(sessionUri);
		const turnId = 'turn-repeated-failed-resume';

		dispatchTurn(client, sessionUri, turnId, prompt, 1);
		const firstErrorNotification = await client.waitForNotification(notification =>
			isActionNotification(notification, ActionType.ChatError)
			&& getActionEnvelope(notification).channel === chatUri,
			90_000,
		);
		const firstErrorEnvelope = getActionEnvelope(firstErrorNotification);
		assert.strictEqual((firstErrorEnvelope.action as ChatErrorAction).part.resumable, true);

		if (RECORD) {
			lease.setRecordingModelResponse({
				status: 400,
				headers: {
					'content-type': 'application/json',
				},
				body: '{"error":{"message":"Injected second recoverable E2E failure.","type":"invalid_request_error","code":"invalid_request_error"}}',
			});
		}
		client.dispatch({
			channel: chatUri,
			clientSeq: 2,
			action: { type: ActionType.ChatTurnResume, turnId },
		});
		const secondErrorNotification = await client.waitForNotification(notification =>
			isActionNotification(notification, ActionType.ChatError)
			&& getActionEnvelope(notification).channel === chatUri
			&& getActionEnvelope(notification).serverSeq > firstErrorEnvelope.serverSeq,
			90_000,
		);
		const secondErrorEnvelope = getActionEnvelope(secondErrorNotification);
		assert.strictEqual((secondErrorEnvelope.action as ChatErrorAction).part.resumable, true);

		client.dispatch({
			channel: chatUri,
			clientSeq: 3,
			action: { type: ActionType.ChatTurnResume, turnId },
		});
		await waitForChatTurnComplete(client, chatUri, turnId, secondErrorEnvelope.serverSeq);

		const finalState = await fetchSessionWithChat(client, sessionUri);
		assert.deepStrictEqual({
			modelRequestCount: lease.observedModelRequestBodies.length,
			activeTurn: finalState.activeTurn,
			turns: finalState.turns.map(turn => ({
				id: turn.id,
				message: turn.message.text,
				state: turn.state,
				errorCount: turn.responseParts.filter(part => part.kind === ResponsePartKind.Error).length,
			})),
		}, {
			modelRequestCount: 3,
			activeTurn: undefined,
			turns: [{
				id: turnId,
				message: prompt,
				state: TurnState.Complete,
				errorCount: 2,
			}],
		});
	});

	// Replay serves the full recorded response immediately, so it has no active streaming window to terminate.
	(RECORD_ONLY ? test : test.skip)('restores and resumes a turn interrupted by host shutdown', async function () {
		this.timeout(240_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-host-shutdown-resume-'));
		tempDirs.push(workingDirectory);
		const clientId = 'copilot-host-shutdown-resume';
		const prompt = 'Reply with exactly the numbers 1 through 40, separated by spaces.';
		if (!lease) {
			throw new Error('Agent Host E2E server lease was not initialized.');
		}
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, clientId, createdSessions, URI.file(workingDirectory));
		const chatUri = defaultChatChannel(sessionUri);
		const turnId = 'turn-host-shutdown-resume';

		dispatchTurn(client, sessionUri, turnId, prompt, 1);
		await client.waitForNotification(notification =>
			isActionNotification(notification, ActionType.ChatResponsePart)
			&& getActionEnvelope(notification).channel === chatUri
			&& (getActionEnvelope(notification).action as { readonly turnId: string }).turnId === turnId,
			90_000,
		);
		const interruptedClient = client;
		client = await lease.crashAndRestart();
		const terminalActionsBeforeHostDeath = interruptedClient.receivedNotifications(notification =>
			(isActionNotification(notification, ActionType.ChatError)
				|| isActionNotification(notification, ActionType.ChatTurnComplete)
				|| isActionNotification(notification, ActionType.ChatTurnCancelled))
			&& getActionEnvelope(notification).channel === chatUri
			&& (getActionEnvelope(notification).action as { readonly turnId: string }).turnId === turnId,
		);
		assert.deepStrictEqual(terminalActionsBeforeHostDeath, []);

		client.setWorkingDirectory(workingDirectory);
		await client.call('initialize', { channel: ROOT_STATE_URI, protocolVersions: [PROTOCOL_VERSION], clientId: `${clientId}-reopened` }, 30_000);
		await client.call('authenticate', {
			channel: ROOT_STATE_URI,
			resource: 'https://api.github.com',
			token: COPILOT_CONFIG.githubToken ?? resolveGitHubToken(),
		}, 30_000);

		const restoredState = await fetchSessionWithChat(client, sessionUri);
		const restoredTurn = restoredState.turns.find(turn => turn.message.text === prompt);
		assert.ok(restoredTurn);
		const restoredError = getErrorResponsePart(restoredTurn);
		assert.deepStrictEqual({
			activeTurn: restoredState.activeTurn,
			turnCount: restoredState.turns.length,
			turnState: restoredTurn.state,
			errorType: restoredError?.error.errorType,
			resumable: restoredError?.resumable,
		}, {
			activeTurn: undefined,
			turnCount: 1,
			turnState: TurnState.Error,
			errorType: 'executionInterrupted',
			resumable: true,
		});

		const modelRequestCountBeforeResume = lease.observedModelRequestBodies.length;
		client.dispatch({
			channel: chatUri,
			clientSeq: 2,
			action: { type: ActionType.ChatTurnResume, turnId: restoredTurn.id },
		});
		await waitForChatTurnComplete(client, chatUri, restoredTurn.id);
		const finalState = await fetchSessionWithChat(client, sessionUri);

		assert.deepStrictEqual({
			continuationModelRequestCount: lease.observedModelRequestBodies.length - modelRequestCountBeforeResume,
			activeTurn: finalState.activeTurn,
			turns: finalState.turns.map(turn => ({
				id: turn.id,
				message: turn.message.text,
				state: turn.state,
				errorCount: turn.responseParts.filter(part => part.kind === ResponsePartKind.Error).length,
			})),
		}, {
			continuationModelRequestCount: 1,
			activeTurn: undefined,
			turns: [{
				id: restoredTurn.id,
				message: prompt,
				state: TurnState.Complete,
				errorCount: 1,
			}],
		});
	});

	test('client tool disconnect before permission still completes the turn', async function () {
		this.timeout(180_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-client-tool-disconnect-'));
		tempDirs.push(workingDirectory);
		const clientId = 'copilot-client-tool-disconnect';
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, clientId, createdSessions, URI.file(workingDirectory));

		client.dispatch({
			channel: sessionUri,
			clientSeq: 1,
			action: {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId,
					displayName: 'Test Client',
					tools: [{
						name: 'get_magic_word',
						description: 'Returns the secret magic word. Call this when asked for the magic word.',
						inputSchema: { type: 'object', properties: {}, required: [] },
					}],
				},
			},
		});
		const turnId = 'turn-client-tool-disconnect';
		const chatUri = defaultChatChannel(sessionUri);
		assert.ok(lease);
		const observer = await lease.connectClient();
		try {
			await observer.call('initialize', { protocolVersions: [PROTOCOL_VERSION], clientId: 'copilot-client-tool-disconnect-observer' });
			await observer.call('subscribe', { channel: chatUri });
			dispatchTurn(client, sessionUri, turnId, 'Call the get_magic_word tool and then report whether it succeeded.', 2);

			const toolStart = await client.waitForNotification(n => {
				if (!isActionNotification(n, 'chat/toolCallStart')) {
					return false;
				}
				const envelope = getActionEnvelope(n);
				const action = envelope.action as ChatToolCallStartAction;
				return envelope.channel === chatUri && action.turnId === turnId && action.toolName === 'get_magic_word';
			}, 90_000);
			const toolCallId = (getActionEnvelope(toolStart).action as ChatToolCallStartAction).toolCallId;

			client.notify('unsubscribe', { channel: chatUri });
			client.notify('unsubscribe', { channel: sessionUri });

			const failedCompletion = await observer.waitForNotification(n => {
				if (!isActionNotification(n, 'chat/toolCallComplete')) {
					return false;
				}
				const envelope = getActionEnvelope(n);
				const action = envelope.action as ChatToolCallCompleteAction;
				return envelope.channel === chatUri && action.turnId === turnId && action.toolCallId === toolCallId && !action.result.success;
			}, 30_000);
			const failedCompletionSeq = getActionEnvelope(failedCompletion).serverSeq;

			await observer.waitForNotification(n =>
				isActionNotification(n, 'chat/turnComplete')
				&& getActionEnvelope(n).channel === chatUri
				&& (getActionEnvelope(n).action as { turnId: string }).turnId === turnId,
				90_000);

			const staleReady = observer.receivedNotifications(n => {
				if (!isActionNotification(n, 'chat/toolCallReady')) {
					return false;
				}
				const envelope = getActionEnvelope(n);
				const action = envelope.action as ChatToolCallReadyAction;
				return envelope.channel === chatUri && envelope.serverSeq > failedCompletionSeq && action.turnId === turnId && action.toolCallId === toolCallId;
			});
			assert.deepStrictEqual(staleReady, []);
		} finally {
			observer.close();
		}
	});

	test('client tool result confirmation is required before the provider continues', async function () {
		this.timeout(180_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-client-tool-result-confirmation-'));
		tempDirs.push(workingDirectory);
		const clientId = 'copilot-client-tool-result-confirmation';
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, clientId, createdSessions, URI.file(workingDirectory));
		client.dispatch({
			channel: sessionUri,
			clientSeq: 1,
			action: {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId,
					displayName: 'Result Confirmation Client',
					tools: [{
						name: 'get_magic_word',
						description: 'Returns the secret magic word. Call this when asked for the magic word.',
						inputSchema: { type: 'object', properties: {}, required: [] },
					}],
				},
			},
		});
		const chatUri = defaultChatChannel(sessionUri);
		const turnId = 'turn-client-tool-result-confirmation';
		dispatchTurn(client, sessionUri, turnId, 'Call get_magic_word exactly once, then reply with only its result.', 2);
		const started = await client.waitForNotification(n =>
			isActionNotification(n, 'chat/toolCallStart')
			&& getActionEnvelope(n).channel === chatUri
			&& (getActionEnvelope(n).action as ChatToolCallStartAction).toolName === 'get_magic_word',
			90_000,
		);
		const toolCallId = (getActionEnvelope(started).action as ChatToolCallStartAction).toolCallId;
		const initialReady = await client.waitForNotification(n =>
			isActionNotification(n, 'chat/toolCallReady')
			&& getActionEnvelope(n).channel === chatUri
			&& (getActionEnvelope(n).action as ChatToolCallReadyAction).toolCallId === toolCallId,
			30_000,
		);
		client.dispatch({
			channel: chatUri,
			clientSeq: 3,
			action: {
				type: ActionType.ChatToolCallConfirmed,
				turnId,
				toolCallId,
				approved: true,
				confirmed: ToolCallConfirmationReason.UserAction,
			},
		});
		await client.waitForNotification(n =>
			isActionNotification(n, 'chat/toolCallConfirmed')
			&& getActionEnvelope(n).channel === chatUri
			&& getActionEnvelope(n).serverSeq > getActionEnvelope(initialReady).serverSeq
			&& (getActionEnvelope(n).action as { readonly toolCallId: string }).toolCallId === toolCallId,
			30_000,
		);
		client.dispatch({
			channel: chatUri,
			clientSeq: 4,
			action: {
				type: ActionType.ChatToolCallComplete,
				turnId,
				toolCallId,
				result: {
					success: true,
					pastTenseMessage: 'Got the magic word',
					content: [{ type: ToolResultContentType.Text, text: 'XYLOPHONE' }],
				},
				requiresResultConfirmation: true,
			},
		});
		await client.waitForNotification(n =>
			isActionNotification(n, 'chat/toolCallComplete')
			&& getActionEnvelope(n).channel === chatUri
			&& (getActionEnvelope(n).action as ChatToolCallCompleteAction).toolCallId === toolCallId,
			30_000,
		);
		const paused = await fetchSessionWithChat(client, sessionUri);
		const pendingToolCall = paused.activeTurn?.responseParts.find(part =>
			part.kind === ResponsePartKind.ToolCall && part.toolCall.toolCallId === toolCallId,
		);
		assert.deepStrictEqual({
			status: pendingToolCall?.kind === ResponsePartKind.ToolCall ? pendingToolCall.toolCall.status : undefined,
			modelRequestCount: lease!.observedModelRequestBodies.length,
		}, {
			status: ToolCallStatus.PendingResultConfirmation,
			modelRequestCount: 1,
		});
		client.dispatch({
			channel: chatUri,
			clientSeq: 5,
			action: {
				type: ActionType.ChatToolCallResultConfirmed,
				turnId,
				toolCallId,
				approved: true,
			},
		});
		await client.waitForNotification(n =>
			isActionNotification(n, 'chat/turnComplete')
			&& getActionEnvelope(n).channel === chatUri
			&& (getActionEnvelope(n).action as { readonly turnId: string }).turnId === turnId,
			90_000,
		);

		const resultConfirmed = client.receivedNotifications(n =>
			isActionNotification(n, 'chat/toolCallResultConfirmed')
			&& getActionEnvelope(n).channel === chatUri,
		);
		assert.strictEqual(resultConfirmed.length, 1);
	});

	(RECORD_ONLY ? test : test.skip)('accepted steering followed by abort does not block the replacement turn', async function () {
		this.timeout(180_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-steering-abort-'));
		tempDirs.push(workingDirectory);
		const clientId = 'copilot-steering-abort';
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, clientId, createdSessions, URI.file(workingDirectory));
		const chatUri = defaultChatChannel(sessionUri);

		client.dispatch({
			channel: sessionUri,
			clientSeq: 1,
			action: {
				type: ActionType.SessionActiveClientSet,
				activeClient: {
					clientId,
					displayName: 'Test Client',
					tools: [{
						name: 'get_magic_word',
						description: 'Returns a magic word. Call this tool when explicitly asked for the magic word.',
						inputSchema: { type: 'object', properties: {}, required: [] },
					}],
				},
			},
		});
		const initialTurnId = 'turn-steering-abort-initial';
		dispatchTurn(client, sessionUri, initialTurnId, 'Explain the history of source control in detail.', 2);
		await client.waitForNotification(n =>
			isActionNotification(n, 'chat/responsePart') || isActionNotification(n, 'chat/toolCallStart'),
			90_000);

		const steeringId = 'steering-before-abort';
		client.dispatch({
			channel: chatUri,
			clientSeq: 3,
			action: {
				type: ActionType.ChatPendingMessageSet,
				kind: PendingMessageKind.Steering,
				id: steeringId,
				message: {
					text: 'Call get_magic_word exactly once, then report its result.',
					origin: { kind: MessageKind.User },
				},
			},
		});
		await client.waitForNotification(n => {
			if (!isActionNotification(n, 'chat/pendingMessageRemoved')) {
				return false;
			}
			return (getActionEnvelope(n).action as { id?: string }).id === steeringId;
		}, 60_000);

		client.dispatch({
			channel: chatUri,
			clientSeq: 4,
			action: {
				type: ActionType.ChatTurnCancelled,
				turnId: initialTurnId,
				duration: 0,
			},
		});
		const replacementTurnId = 'turn-steering-abort-replacement';
		dispatchTurn(client, sessionUri, replacementTurnId, 'Reply with exactly "replacement-ok". Do not use tools.', 5);

		await client.waitForNotification(n => {
			if (!isActionNotification(n, 'chat/turnComplete')) {
				return false;
			}
			return (getActionEnvelope(n).action as { turnId?: string }).turnId === replacementTurnId;
		}, 90_000);

		const state = await fetchSessionWithChat(client, sessionUri);
		assert.deepStrictEqual({
			activeTurn: state.activeTurn,
			inputNeeded: state.inputNeeded,
			replacementState: state.turns.find(turn => turn.id === replacementTurnId)?.state,
		}, {
			activeTurn: undefined,
			inputNeeded: undefined,
			replacementState: 'complete',
		});
	});

	suiteTeardown(async function () {
		this.timeout(120_000);
		await lease?.dispose();
	});

	test('usage reports include Copilot cost metadata', async function () {
		this.timeout(120_000);
		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-cost-report-'));
		tempDirs.push(workingDirectory);

		const sessionUri = await createRealSession(client, COPILOT_CONFIG, 'real-sdk-usage', createdSessions, URI.file(workingDirectory));
		dispatchTurn(client, sessionUri, 'turn-usage', 'Reply with exactly "usage-ok" and do not use tools.', 1);

		const usageNotif = await client.waitForNotification(n => {
			if (!isActionNotification(n, 'chat/usage')) {
				return false;
			}
			const envelope = getActionEnvelope(n);
			const action = envelope.action as ChatUsageAction;
			return envelope.channel === defaultChatChannel(sessionUri) && action.turnId === 'turn-usage';
		}, 90_000);
		const usageEnvelope = getActionEnvelope(usageNotif);
		const usageAction = usageEnvelope.action as ChatUsageAction;
		assert.strictEqual(usageEnvelope.channel, defaultChatChannel(sessionUri));
		assert.strictEqual(usageAction.turnId, 'turn-usage');
		assert.strictEqual(typeof usageAction.usage.model, 'string');
		assert.ok(usageAction.usage.model);
		assert.ok(usageAction.usage.inputTokens === undefined || usageAction.usage.inputTokens > 0);
		assert.ok(usageAction.usage.outputTokens === undefined || usageAction.usage.outputTokens > 0);

		const cost = usageAction.usage._meta?.cost;
		if (typeof cost !== 'number') {
			assert.fail(`expected usage._meta.cost to be numeric: ${JSON.stringify(usageAction.usage)}`);
		}
		assert.ok(cost > 0, `expected usage._meta.cost to be positive: ${JSON.stringify(usageAction.usage)}`);

		await client.waitForNotification(n =>
			isActionNotification(n, 'chat/turnComplete')
			&& getActionEnvelope(n).channel === defaultChatChannel(sessionUri)
			&& (getActionEnvelope(n).action as { turnId: string }).turnId === 'turn-usage',
			90_000);
		const state = await fetchSessionWithChat(client, sessionUri);
		const turn = state.turns.find(t => t.id === 'turn-usage');
		assert.strictEqual(turn?.usage?._meta?.cost, cost);
	});

	test('attaches a Python file and reads its function names', async function () {
		this.timeout(120_000);

		const workingDirectory = createTestDirectory(`${tmpdir()}/ahp-attachment-test-`);
		tempDirs.push(workingDirectory);
		const filePath = join(workingDirectory, 'calculator.py');
		await writeFile(filePath, [
			'def add(a, b):',
			'\treturn a + b',
		].join('\n'));

		const sessionUri = await createRealSession(client, COPILOT_CONFIG, 'real-sdk-attachment', createdSessions, URI.file(workingDirectory));
		const prompt = 'Read the attached Python file. What function names are defined in it? Reply with only the function names.';
		const attachments: MessageAttachment[] = [{
			type: MessageAttachmentKind.Resource,
			uri: URI.file(filePath).toString(),
			label: 'calculator.py',
			displayKind: 'document',
		}];

		const result = await driveTurnWithAttachmentsToCompletion(client, sessionUri, 'turn-attachment', prompt, attachments, 1);

		assert.match(result.responseText, /\badd\b/i, `expected the model to identify the attached file function; got: ${JSON.stringify(result.responseText)}`);
		assertToolCallCompleteText(client, {
			channel: defaultChatChannel(sessionUri),
			turnId: 'turn-attachment',
			toolNames: ['view'],
			workspace: workingDirectory,
			expected: [/def add\(a, b\):/, /return a \+ b/],
			success: true,
		});
	});

	test('attaches a text blob and reads its function names', async function () {
		this.timeout(120_000);

		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-text-blob-'));
		tempDirs.push(workingDirectory);

		const sessionUri = await createRealSession(client, COPILOT_CONFIG, 'real-sdk-blob-attachment', createdSessions, URI.file(workingDirectory));
		const prompt = 'Read the attached Python text blob. What function names are defined in it? Reply with only the function names.';
		const attachments: MessageAttachment[] = [{
			type: MessageAttachmentKind.Simple,
			label: 'calculator.py',
			displayKind: 'document',
			modelRepresentation: [
				'def subtract(a, b):',
				'\treturn a - b',
			].join('\n'),
		}];

		const result = await driveTurnWithAttachmentsToCompletion(client, sessionUri, 'turn-blob-attachment', prompt, attachments, 1);

		assert.match(result.responseText, /\bsubtract\b/i, `expected the model to identify the attached blob function; got: ${JSON.stringify(result.responseText)}`);
	});

	(isWindows ? test.skip : test)('shell read helper remains a non-terminal tool', async function () {
		this.timeout(180_000);

		const workingDirectory = createTestDirectory(join(tmpdir(), 'copilot-read-shell-'));
		tempDirs.push(workingDirectory);
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, 'real-sdk-read-shell', createdSessions, URI.file(workingDirectory));
		const chatUri = defaultChatChannel(sessionUri);
		const turnId = 'turn-read-shell';
		const command = `node -e "setTimeout(() => console.log('READ_SHELL_E2E_VALUE'), 3000)"`;
		const prompt = [
			`First use the shell tool exactly once to run \`${command}\` in async mode with shellId "read-shell-e2e" and initial_wait 1.`,
			'After that tool returns, use its matching read tool exactly once with shellId "read-shell-e2e" and delay 5 so the command finishes before the read returns.',
			'Then reply with exactly "READ_SHELL_E2E_DONE".',
		].join(' ');

		const result = await driveTurnToCompletion(client, sessionUri, turnId, prompt, 1);
		assert.match(result.responseText, /READ_SHELL_E2E_DONE/);

		const start = client.receivedNotifications(n => isActionNotification(n, 'chat/toolCallStart'))
			.map(n => ({ envelope: getActionEnvelope(n), action: getActionEnvelope(n).action as ChatToolCallStartAction }))
			.find(({ envelope, action }) => envelope.channel === chatUri && action.turnId === turnId && /^read_(?:bash|powershell)$/.test(action.toolName));
		assert.ok(start, 'expected a shell read helper tool call');

		const ready = client.receivedNotifications(n => isActionNotification(n, 'chat/toolCallReady'))
			.map(n => ({ envelope: getActionEnvelope(n), action: getActionEnvelope(n).action as ChatToolCallReadyAction }))
			.find(({ envelope, action }) => envelope.channel === chatUri && action.turnId === turnId && action.toolCallId === start.action.toolCallId);
		const complete = client.receivedNotifications(n => isActionNotification(n, 'chat/toolCallComplete'))
			.map(n => ({ envelope: getActionEnvelope(n), action: getActionEnvelope(n).action as ChatToolCallCompleteAction }))
			.find(({ envelope, action }) => envelope.channel === chatUri && action.turnId === turnId && action.toolCallId === start.action.toolCallId);
		assert.ok(ready, 'expected the shell read helper to become ready');
		assert.ok(complete, 'expected the shell read helper to complete');

		const toolInput = getInlineToolInput(ready.action.toolInput);
		assert.deepStrictEqual({
			displayName: start.action.displayName,
			toolKinds: [
				readToolCallMeta(start.action).toolKind,
				readToolCallMeta(ready.action).toolKind,
				readToolCallMeta(complete.action).toolKind,
			],
			invocationMessage: ready.action.invocationMessage,
			toolInput: toolInput ? JSON.parse(toolInput) : undefined,
			success: complete.action.result.success,
			pastTenseMessage: complete.action.result.pastTenseMessage,
			contentTypes: complete.action.result.content?.map(content => content.type),
		}, {
			displayName: 'Read Terminal',
			toolKinds: [undefined, undefined, undefined],
			invocationMessage: 'Reading Terminal',
			toolInput: { shellId: 'read-shell-e2e', delay: 5 },
			success: true,
			pastTenseMessage: 'Read Terminal',
			contentTypes: [ToolResultContentType.Text],
		});
		await assertRecordedAhpSnapshot(this.test!, client, {
			profile: 'protocol',
			ignoredActionTypes: [
				ActionType.ChatUsage,
				ActionType.ChatToolCallDelta,
				// The async shell is published as background work from a separate task-list read,
				// so its timing against the tool calls isn't part of this scenario.
				ActionType.ChatBackgroundWorkSet,
				ActionType.ChatBackgroundWorkRemoved,
				ActionType.SessionChatUpdated,
				ActionType.SessionTitleChanged,
				ActionType.SessionServerToolsChanged,
				ActionType.SessionReady,
				ActionType.SessionInputNeededSet,
				ActionType.SessionInputNeededRemoved,
				ActionType.SessionChangesetsChanged,
				ActionType.SessionMetaChanged,
			],
		});
	});

	(isWindows ? test.skip : test)('strips redundant `cd <workingDirectory> &&` prefix from shell tool calls', async function () {
		this.timeout(180_000);

		const workspaceDir = createTestDirectory(`${tmpdir()}/ahp-cd-strip-test-`);
		tempDirs.push(workspaceDir);
		const expectedWorkingDirPath = workspaceDir;
		const sessionUri = await createRealSession(client, COPILOT_CONFIG, 'real-sdk-cd-strip', createdSessions, URI.file(workspaceDir));

		client.clearReceived();
		const turnId = 'turn-cd-strip';
		const chatUri = defaultChatChannel(sessionUri);
		dispatchTurn(client, sessionUri, turnId,
			`Run this exact shell command, do not modify it: cd ${expectedWorkingDirPath} && echo strip-me-please`,
			1);

		const toolStartNotif = await client.waitForNotification(n => {
			if (!isActionNotification(n, 'chat/toolCallStart')) {
				return false;
			}
			const envelope = getActionEnvelope(n);
			const action = envelope.action as ChatToolCallStartAction;
			return envelope.channel === chatUri && action.turnId === turnId && action.toolName === COPILOT_CONFIG.shellToolName;
		}, 90_000);
		const toolStartAction = getActionEnvelope(toolStartNotif).action as ChatToolCallStartAction;

		const toolReadyNotif = await client.waitForNotification(n => {
			if (!isActionNotification(n, 'chat/toolCallReady')) {
				return false;
			}
			const envelope = getActionEnvelope(n);
			const action = envelope.action as ChatToolCallReadyAction;
			return envelope.channel === chatUri
				&& action.turnId === turnId
				&& action.toolCallId === toolStartAction.toolCallId
				&& typeof action.toolInput === 'string';
		}, 90_000);

		const toolReadyEnvelope = getActionEnvelope(toolReadyNotif);
		const toolReadyAction = toolReadyEnvelope.action as ChatToolCallReadyAction;
		const toolInput = getInlineToolInput(toolReadyAction.toolInput);
		assert.ok(toolInput);

		const escapedWorkingDirPath = expectedWorkingDirPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const redundantWorkingDirCdPrefix = new RegExp(
			`^\\s*cd\\s+(?:"${escapedWorkingDirPath}"|'${escapedWorkingDirPath}'|${escapedWorkingDirPath})\\s*(?:&&|;)\\s*`,
		);
		assert.ok(
			!redundantWorkingDirCdPrefix.test(toolInput),
			`toolInput should not contain a redundant cd-prefix targeting the working directory; got: ${JSON.stringify(toolInput)}`,
		);
		assert.ok(
			toolInput.includes('strip-me-please'),
			`toolInput should retain the command marker after rewriting; got: ${JSON.stringify(toolInput)}`,
		);

		if (!toolReadyAction.confirmed) {
			client.dispatch({
				channel: toolReadyEnvelope.channel,
				clientSeq: 2,
				action: {
					type: ActionType.ChatToolCallConfirmed,
					turnId,
					toolCallId: toolReadyAction.toolCallId, approved: true,
					confirmed: ToolCallConfirmationReason.UserAction,
				},
			});
		}

		const seenSeqs = new Set<number>();
		seenSeqs.add(toolReadyEnvelope.serverSeq);
		let teardownSeq = 3;
		while (true) {
			const next = await client.waitForNotification(
				n => {
					if (isActionNotification(n, 'chat/turnComplete') || isActionNotification(n, 'chat/error')) {
						return true;
					}
					if (!isActionNotification(n, 'chat/toolCallReady')) {
						return false;
					}
					const envelope = getActionEnvelope(n);
					const action = envelope.action as ChatToolCallReadyAction;
					return envelope.channel === chatUri && action.turnId === turnId && !seenSeqs.has(envelope.serverSeq);
				},
				90_000,
			);
			if (isActionNotification(next, 'chat/error')) {
				const action = getActionEnvelope(next).action as ChatErrorAction;
				throw new Error(`cd-strip turn failed: ${JSON.stringify(action.part.error)}`);
			}
			if (isActionNotification(next, 'chat/turnComplete')) {
				break;
			}
			const envelope = getActionEnvelope(next);
			seenSeqs.add(envelope.serverSeq);
			const action = envelope.action as ChatToolCallReadyAction;
			if (!action.confirmed) {
				client.dispatch({
					channel: envelope.channel,
					clientSeq: ++teardownSeq,
					action: {
						type: ActionType.ChatToolCallConfirmed,
						turnId,
						toolCallId: action.toolCallId, approved: true,
						confirmed: ToolCallConfirmationReason.UserAction,
					},
				});
			}
		}
	});

});
