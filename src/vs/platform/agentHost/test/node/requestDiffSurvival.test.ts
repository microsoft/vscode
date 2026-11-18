/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { observableValue, type ISettableObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE } from '../../common/agentHostCheckpointService.js';
import type { IAgentHostChatContributionContext, IChatMementoKey, ISessionMementoKey, IOutgoingTurn } from '../../common/agentHostChatContributionsService.js';
import { NullAgentEditAttributionService, type IRecordedAgentEdit } from '../../common/fileEditAttribution.js';
import { IDiffComputeService } from '../../common/diffComputeService.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { createSessionState, MessageKind, SessionStatus, ToolCallCancellationReason, type URI as ProtocolURI } from '../../common/state/sessionState.js';
import { ActionType, type ChatAction } from '../../common/state/sessionActions.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { RequestDiffSurvivalContribution, RequestDiffSurvivalExpiryScheduler } from '../../node/chatContributions/requestDiffSurvival/requestDiffSurvivalContribution.js';
import { RequestDiffSurvivalBudgetError, RequestDiffSurvivalInputBudget, requestDiffSurvivalLimits } from '../../node/chatContributions/requestDiffSurvival/requestDiffSurvivalLimits.js';
import { RequestDiffSurvivalCostObservation, type IRequestDiffSurvivalSizeDetails } from '../../node/chatContributions/requestDiffSurvival/requestDiffSurvivalCost.js';
import { createNoopGitService as createBaseGitService } from '../common/sessionTestHelpers.js';
import { type computeRequestCharacterDiffSurvivalMetric, type IRequestCharacterRepositoryDiff } from '../../node/chatContributions/requestDiffSurvival/requestCharacterDiffSurvival.js';
import { InProcessDiffComputeService } from './inProcessDiffComputeService.js';
import { computeSurvivalDiff } from '../../node/survivalDiff.js';
import { RequestDiffSurvivalDiagnostics, type RequestDiffSurvivalDiagnosticRecord } from '../../node/chatContributions/requestDiffSurvival/requestDiffSurvivalDiagnostics.js';

function createNoopGitService(): IAgentHostGitService {
	return {
		...createBaseGitService(),
		revParse: async (_repository, expression) => expression.replace(/\^\{tree\}$/, ''),
	};
}

class TestAttributionService extends NullAgentEditAttributionService {
	override isEnabled = true;
	readonly edits = new Emitter<IRecordedAgentEdit>();
	override readonly onDidRecordEdit = this.edits.event;
	readonly disabled = new Emitter<void>();
	override readonly onDidDisable = this.disabled.event;

	dispose(): void {
		this.edits.dispose();
		this.disabled.dispose();
	}
}

/** Existing diff/expiry tests explicitly simulate an eligible edit at each turn start. */
class EnrolledRequestDiffSurvivalContribution extends RequestDiffSurvivalContribution {
	readonly attribution: TestAttributionService;
	enrolledFiles = ['/repo/file'];

	constructor(context: IAgentHostChatContributionContext, log: NullLogService, checkpoint: IAgentHostCheckpointService, git: IAgentHostGitService, state: AgentHostStateManager, diff: IDiffComputeService) {
		const attribution = new TestAttributionService();
		super(context, log, checkpoint, git, state, diff, attribution);
		this.attribution = this._register(attribution);
	}

	override onOutgoingTurn(turn: IOutgoingTurn): undefined {
		super.onOutgoingTurn(turn);
		const files = turn.workingDirectories?.map(root => URI.joinPath(root, 'file').fsPath) ?? this.enrolledFiles;
		for (const filePath of files) {
			this.attribution.edits.fire({
				ownerSessionUri: turn.session, chatUri: turn.chat, turnId: turn.turnId, toolCallId: 'eligible-edit', filePath,
			});
		}
		return undefined;
	}
}

suite('Agent Host Request Diff Survival', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let previousDiagnostics: string | undefined;
	setup(() => {
		previousDiagnostics = process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS;
		delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS;
	});
	teardown(() => {
		sinon.restore();
		if (previousDiagnostics === undefined) {
			delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS;
		} else {
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS = previousDiagnostics;
		}
	});

	function createStateManager(provider = 'copilotcli'): AgentHostStateManager {
		const manager = disposables.add(new AgentHostStateManager(new NullLogService()));
		sinon.stub(manager, 'getSessionState').returns({
			...createSessionState({ resource: 'session', provider, title: '', status: SessionStatus.Idle, createdAt: '', modifiedAt: '' }),
			turns: [],
		});
		return manager;
	}

	for (const scenario of [
		{ name: 'no tools', expected: false },
		{ name: 'parent executed edit', executed: true, expected: true },
		{ name: 'nested executed edit', toolChat: 'grandchild', executed: true, expected: true },
		{ name: 'failed or no-op executed edit', executed: true, failed: true, expected: true },
		{ name: 'terminal-only execution', executed: false, expected: false },
		{ name: 'denied before execution', denied: true, expected: false },
		{ name: 'rejected execution action', executed: true, rejected: true, expected: null },
		{ name: 'unsupported executed tool', tool: true, expected: null },
		{ name: 'unfinished proposed tool', tool: true, unfinished: true, expected: null },
		{ name: 'unsupported provider', provider: 'codex', expected: null },
		{ name: 'resumable failure', executed: true, resumable: true, expected: true },
	] satisfies readonly {
		name: string; expected: boolean | null; executed?: boolean; toolChat?: string; failed?: boolean;
		denied?: boolean; rejected?: boolean; tool?: boolean; unfinished?: boolean; provider?: string; resumable?: boolean;
	}[]) {
		test(`freezes originating edit-tool evidence before queued checkpoints: ${scenario.name}`, async () => {
			const previousValue = process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '1';
			try {
				const start = new DeferredPromise<void>();
				const repository = URI.file('/repo');
				const log = new RecordingObservationLogService();
				const contribution = disposables.add(new EnrolledRequestDiffSurvivalContribution(
					new TestContributionContext(), log,
					{
						...NULL_CHECKPOINT_SERVICE,
						getTurnStartCheckpointState: async () => {
							await start.p;
							return [{ repository, tree: 'before' }];
						},
						waitForTurnCheckpointPair: async () => ({ parent: 'before', current: 'after' }),
					},
					createNoopGitService(), createStateManager(scenario.provider), new InProcessDiffComputeService(),
				));
				const send = (turnId: string) => contribution.onOutgoingTurn({
					session: 'session', chat: 'chat', turnId,
					message: { text: 'request', origin: { kind: MessageKind.User } },
				});
				const dispatch = (action: ChatAction, channel = 'chat', rejected = false) => contribution.onDidDispatchAction({
					session: 'session', channel, action, rejectionReason: rejected ? 'rejected' : undefined,
				});
				const requestMeta = { 'vscode.toolRequest': { chat: 'chat', turnId: 'base' } };
				const completion = (executed: boolean | undefined): ChatAction => ({
					type: ActionType.ChatToolCallComplete, toolCallId: 'tool', turnId: 'child-turn',
					result: { success: !scenario.failed, pastTenseMessage: 'finished' },
					_meta: { ...requestMeta, 'vscode.editToolExecution': executed },
				});
				send('base');
				if (scenario.executed !== undefined || scenario.tool || scenario.denied) {
					dispatch({
						type: ActionType.ChatToolCallStart, toolCallId: 'tool', toolName: 'edit', displayName: 'Edit',
						turnId: 'child-turn', _meta: requestMeta,
					}, scenario.toolChat);
					if (scenario.denied) {
						dispatch({
							type: ActionType.ChatToolCallConfirmed, toolCallId: 'tool', turnId: 'child-turn',
							approved: false, reason: ToolCallCancellationReason.Denied,
						}, scenario.toolChat);
						dispatch(completion(undefined), scenario.toolChat);
					} else if (!scenario.unfinished) {
						dispatch(completion(scenario.executed), scenario.toolChat, scenario.rejected);
					}
				}
				if (scenario.resumable) {
					contribution.onTurnEnd({
						session: 'session', channel: 'chat', turnId: 'base',
						reason: { kind: 'error', error: { errorType: 'requestFailed', message: 'retry' }, resumable: true },
					});
				}
				const ended = log.whenRequestEnds('base');
				contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'base', reason: { kind: 'success' } });
				await start.complete();
				await ended;
				const laterEnded = log.whenRequestEnds('later');
				send('later');
				dispatch(completion(true), 'grandchild');
				contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'later', reason: { kind: 'cancelled' } });
				await laterEnded;
				const project = (records: readonly IRecordedObservation[]) => records.map(record => ({
					request: record.originatingRequestId,
					used: record.originalRequestUsedEditTool,
					otherSourceFlag: Object.hasOwn(record, 'originalRequestHadOtherSourceEdits'),
				}));
				const expected = [
					{ request: 'base', used: scenario.expected, otherSourceFlag: false },
					{ request: 'base', used: scenario.expected, otherSourceFlag: false },
					{ request: 'later', used: scenario.provider === 'codex' ? null : false, otherSourceFlag: false },
				];
				assert.deepStrictEqual(project(log.characterObservations), expected);
			} finally {
				if (previousValue === undefined) {
					delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
				} else {
					process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = previousValue;
				}
			}
		});
	}

	for (const scenario of [
		{ name: 'inherited', explicit: undefined, effective: 'kimi-k3', expected: 'kimi-k3' },
		{ name: 'explicit override', explicit: 'gpt-5', effective: 'kimi-k3', expected: 'gpt-5' },
		{ name: 'unknown', explicit: undefined, effective: undefined, expected: null },
		{ name: 'Auto selection', explicit: undefined, effective: 'auto', expected: 'auto' },
		{ name: 'Fusion selection', explicit: undefined, effective: 'hydrafusion', expected: 'hydrafusion' },
	]) {
		test(`captures effective model metadata at the request boundary: ${scenario.name}`, async () => {
			const previousValue = process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '1';
			try {
				const repository = URI.file('/repo');
				const logService = new RecordingObservationLogService();
				const contribution = disposables.add(new EnrolledRequestDiffSurvivalContribution(
					new TestContributionContext(), logService,
					{
						...NULL_CHECKPOINT_SERVICE,
						getTurnStartCheckpointState: async () => [{ repository, tree: 'before' }],
						waitForTurnCheckpointPair: async () => ({ parent: 'before', current: 'after' }),
					},
					createNoopGitService(), createStateManager(), new InProcessDiffComputeService(),
				));
				const ended = logService.whenRequestEnds('base');
				const effectiveModel = scenario.effective === undefined ? undefined : { id: scenario.effective };
				contribution.onOutgoingTurn({
					session: 'session', chat: 'chat', turnId: 'base', effectiveModel,
					message: { text: 'base', origin: { kind: MessageKind.User }, model: scenario.explicit === undefined ? undefined : { id: scenario.explicit } },
				});
				if (effectiveModel) {
					effectiveModel.id = 'changed-after-boundary';
				}
				contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'base', reason: { kind: 'success' } });
				await ended;
				const laterEnded = logService.whenRequestEnds('later');
				contribution.onOutgoingTurn({
					session: 'session', chat: 'chat', turnId: 'later', effectiveModel: { id: 'later-model' },
					message: { text: 'later', origin: { kind: MessageKind.User } },
				});
				contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'later', reason: { kind: 'success' } });
				await laterEnded;
				const project = (records: readonly IRecordedObservation[]) => records.map(record => ({
					base: record.baseModel, observing: record.observationModel, origin: record.originatingRequestId,
					request: record.observationRequestId, boundary: record.observationBoundary,
				}));
				const expected = [
					{ base: scenario.expected, observing: scenario.expected, origin: 'base', request: 'base', boundary: 'requestEnd' },
					{ base: scenario.expected, observing: 'later-model', origin: 'base', request: 'later', boundary: 'requestEnd' },
					{ base: 'later-model', observing: 'later-model', origin: 'later', request: 'later', boundary: 'requestEnd' },
				];
				assert.deepStrictEqual(project(logService.characterObservations), expected);
			} finally {
				if (previousValue === undefined) {
					delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
				} else {
					process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = previousValue;
				}
			}
		});
	}

	test('logs models and timestamps without derived state labels', async () => {
		const environmentVariable = 'VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG';
		const previousValue = process.env[environmentVariable];
		process.env[environmentVariable] = '1';
		try {
			const repository = URI.file('/repo');
			const logService = new ObservationLogService();
			const checkpointService: IAgentHostCheckpointService = {
				...NULL_CHECKPOINT_SERVICE,
				getTurnStartCheckpointState: async (_session, _chat, turnId) => [{ repository, tree: `${turnId}-start` }],
				waitForTurnCheckpointPair: async (_session, _chat, turnId) => ({ parent: `${turnId}-start`, current: `${turnId}-end` }),
			};
			const gitService: IAgentHostGitService = {
				...createNoopGitService(),
				computeFileDiffsBetweenRefs: async () => [],
			};
			const contribution = disposables.add(new EnrolledRequestDiffSurvivalContribution(
				new TestContributionContext(),
				logService,
				checkpointService,
				gitService,
				createStateManager(), new InProcessDiffComputeService(),
			));
			const session = 'ahp-session:/session';
			const chat = 'ahp-chat:/chat';

			contribution.onOutgoingTurn({
				session,
				chat,
				turnId: 'base-request',
				message: { text: 'base', origin: { kind: MessageKind.User }, model: { id: 'kimi-k3' } },
			});
			contribution.onTurnEnd({ session, channel: chat, turnId: 'base-request', reason: { kind: 'success' } });
			const baseObservation = JSON.parse(await logService.firstObservation.p);

			contribution.onOutgoingTurn({
				session,
				chat,
				turnId: 'later-request',
				message: { text: 'later', origin: { kind: MessageKind.User }, model: { id: 'gpt-5' } },
			});
			contribution.onTurnEnd({ session, channel: chat, turnId: 'later-request', reason: { kind: 'success' } });
			const laterObservation = JSON.parse(await logService.secondObservation.p);

			assert.deepStrictEqual({
				base: observationShape(baseObservation),
				later: observationShape(laterObservation),
				baseTimestampsMatchAcrossObservations:
					baseObservation.baseStartTimestamp === laterObservation.baseStartTimestamp
					&& baseObservation.baseEndTimestamp === laterObservation.baseEndTimestamp,
			}, {
				base: {
					schemaVersion: 7,
					originatingRequestId: 'base-request',
					observationRequestId: 'base-request',
					baseModel: 'kimi-k3',
					observationModel: 'kimi-k3',
					observationBoundary: 'requestEnd',
					observationIndex: 0,
					hasIsoTimestamps: true,
					baseTimestampsOrdered: true,
					indexZeroTimestampMatchesBaseEnd: true,
					hasStates: false,
					diffKeys: ['files', 'errors'],
				},
				later: {
					schemaVersion: 7,
					originatingRequestId: 'base-request',
					observationRequestId: 'later-request',
					baseModel: 'kimi-k3',
					observationModel: 'gpt-5',
					observationBoundary: 'requestEnd',
					observationIndex: 1,
					hasIsoTimestamps: true,
					baseTimestampsOrdered: true,
					indexZeroTimestampMatchesBaseEnd: true,
					hasStates: false,
					diffKeys: ['files', 'errors'],
				},
				baseTimestampsMatchAcrossObservations: true,
			});
		} finally {
			if (previousValue === undefined) {
				delete process.env[environmentVariable];
			} else {
				process.env[environmentVariable] = previousValue;
			}
		}
	});

	test('observes only request ends and stops each originating request after ten follow-ups', async () => {
		const previousValue = process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
		process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '1';
		try {
			const repository = URI.file('/repo');
			const logService = new RecordingObservationLogService();
			let comparisonCount = 0;
			const startOnlyWork: { records: number; comparisons: number }[] = [];
			const contribution = disposables.add(new EnrolledRequestDiffSurvivalContribution(
				new TestContributionContext(),
				logService,
				{
					...NULL_CHECKPOINT_SERVICE,
					getTurnStartCheckpointState: async (_session, _chat, turnId) => [{ repository, tree: `${turnId}-start` }],
					waitForTurnCheckpointPair: async (_session, _chat, turnId) => ({ parent: `${turnId}-start`, current: `${turnId}-end` }),
				},
				{
					...createNoopGitService(),
					computeFileDiffsBetweenRefs: async () => {
						comparisonCount++;
						return [];
					},
				},
				createStateManager(), new InProcessDiffComputeService(),
			));
			for (let index = 0; index < 12; index++) {
				const turnId = `request-${index}`;
				const ended = logService.whenRequestEnds(turnId);
				const recordsBeforeStart = logService.characterObservations.length;
				const comparisonsBeforeStart = comparisonCount;
				contribution.onOutgoingTurn({
					session: 'ahp-session:/session',
					chat: 'ahp-chat:/chat',
					turnId,
					message: { text: 'request', origin: { kind: MessageKind.User } },
				});
				await timeout(0);
				startOnlyWork.push({
					records: logService.characterObservations.length - recordsBeforeStart,
					comparisons: comparisonCount - comparisonsBeforeStart,
				});
				contribution.onTurnEnd({ session: 'ahp-session:/session', channel: 'ahp-chat:/chat', turnId, reason: { kind: 'success' } });
				await ended;
			}
			assert.deepStrictEqual({
				startOnlyWork,
				base: logService.characterObservations.filter(observation => observation.originatingRequestId === 'request-0').map(observation => ({
					index: observation.observationIndex,
					maximum: observation.maximumObservationCount,
					followUps: observation.maximumFollowUpCount,
					final: observation.isFinalObservation,
					boundary: observation.observationBoundary,
					ratio: observation.survival.ratio,
				})),
				lastBoundaryRecords: logService.characterObservations.filter(observation => observation.observationRequestId === 'request-11').length,
			}, {
				startOnlyWork: Array.from({ length: 12 }, () => ({ records: 0, comparisons: 0 })),
				base: Array.from({ length: 11 }, (_, index) => ({
					index, maximum: 11, followUps: 10, final: index === 10, boundary: 'requestEnd', ratio: null,
				})),
				lastBoundaryRecords: 11,
			});
		} finally {
			if (previousValue === undefined) {
				delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
			} else {
				process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = previousValue;
			}
		}
	});

	test('keeps follow-up horizons separate between chats', async () => {
		const previousValue = process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
		process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '1';
		try {
			const repository = URI.file('/repo');
			const log = new RecordingObservationLogService();
			const contribution = disposables.add(new EnrolledRequestDiffSurvivalContribution(
				new TestContributionContext(), log,
				{
					...NULL_CHECKPOINT_SERVICE,
					getTurnStartCheckpointState: async () => [{ repository, tree: 'before' }],
					waitForTurnCheckpointPair: async () => ({ parent: 'before', current: 'after' }),
				},
				{ ...createNoopGitService(), computeFileDiffsBetweenRefs: async () => [] },
				createStateManager(), new InProcessDiffComputeService(),
			));
			for (const [index, chat] of ['first', 'second', 'first'].entries()) {
				const turnId = `request-${index}`;
				const ended = log.whenRequestEnds(turnId);
				contribution.onOutgoingTurn({ session: 'session', chat, turnId, message: { text: 'request', origin: { kind: MessageKind.User } } });
				contribution.onTurnEnd({ session: 'session', channel: chat, turnId, reason: { kind: 'success' } });
				await ended;
			}
			assert.deepStrictEqual(log.characterObservations.map(record => ({
				chat: record.chatId, origin: record.originatingRequestId, request: record.observationRequestId, index: record.observationIndex,
			})), [
				{ chat: 'first', origin: 'request-0', request: 'request-0', index: 0 },
				{ chat: 'second', origin: 'request-1', request: 'request-1', index: 0 },
				{ chat: 'first', origin: 'request-0', request: 'request-2', index: 1 },
				{ chat: 'first', origin: 'request-2', request: 'request-2', index: 0 },
			]);
		} finally {
			if (previousValue === undefined) {
				delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
			} else {
				process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = previousValue;
			}
		}
	});

	test('logs only character diffs and reports incomplete calculations explicitly', async () => {
		const previousValue = process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
		process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '1';
		try {
			const repository = URI.file('/repo');
			const logService = new RecordingObservationLogService();
			let blobReads = 0;
			let missingBlob = false;
			const contribution = disposables.add(new EnrolledRequestDiffSurvivalContribution(
				new TestContributionContext(), logService,
				{
					...NULL_CHECKPOINT_SERVICE,
					getTurnStartCheckpointState: async () => [{ repository, tree: 'before' }],
					waitForTurnCheckpointPair: async () => ({ parent: 'before', current: 'after' }),
				},
				{
					...createNoopGitService(),
					computeFileDiffsBetweenRefs: async () => [{
						before: { uri: 'file:///repo/file', content: { uri: 'before' } },
						after: { uri: 'file:///repo/file', content: { uri: 'after' } },
						diff: { added: 1, removed: 1 },
					}],
					showBlob: async (_repository, ref) => {
						blobReads++;
						return missingBlob ? undefined : VSBuffer.fromString(ref === 'before' ? 'base' : 'base中文');
					},
					getBlobSize: async (_repository, ref) => VSBuffer.fromString(ref === 'before' ? 'base' : 'base中文').byteLength,
				},
				createStateManager(), new InProcessDiffComputeService(),
			));
			const ended = logService.whenRequestEnds('request');
			contribution.onOutgoingTurn({ session: 'session', chat: 'chat', turnId: 'request', message: { text: 'request', origin: { kind: MessageKind.User }, model: { id: 'model' } } });
			contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'request', reason: { kind: 'success' } });
			await ended;
			const character = logService.characterObservations[0];
			assert.deepStrictEqual({
				blobReads,
				unit: character.unit,
				complete: character.complete,
				survival: character.survival,
				ranges: character.diffs!.originalRequest.files[0].plus,
			}, {
				blobReads: 2,
				unit: 'utf16CodeUnit', complete: true,
				survival: { survivingAdditions: 2, survivingDeletions: 0, totalAdditions: 2, totalDeletions: 0, totalSurviving: 2, totalEdits: 2, ratio: 1 },
				ranges: [{ path: `${repository.toString()}#file`, offset: 4, length: 2, text: '中文' }],
			});
			missingBlob = true;
			const finished = logService.whenRequestEnds('blob-error');
			contribution.onOutgoingTurn({ session: 'session', chat: 'chat', turnId: 'blob-error', message: { text: 'request', origin: { kind: MessageKind.User } } });
			contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'blob-error', reason: { kind: 'success' } });
			await finished;
			const incomplete = logService.characterObservations.find(record => record.originatingRequestId === 'blob-error' && record.observationIndex === 0)!;
			assert.deepStrictEqual({
				complete: incomplete.complete, hasErrors: incomplete.diffs!.originalRequest.errors.length > 0,
			}, { complete: false, hasErrors: true });
		} finally {
			if (previousValue === undefined) {
				delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
			} else {
				process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = previousValue;
			}
		}
	});
	suite('budget safeguards', () => {
		let previousEnvironmentValue: string | undefined;
		setup(() => {
			previousEnvironmentValue = process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '1';
		});
		teardown(() => {
			if (previousEnvironmentValue === undefined) {
				delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
			} else {
				process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = previousEnvironmentValue;
			}
		});

		function fixture(repositories: readonly URI[] = [URI.file('/repo')], lifetime = false) {
			const context = new TestContributionContext();
			const log = new RecordingObservationLogService();
			const git = {
				...createNoopGitService(),
				computeFileDiffsBetweenRefs: sinon.stub().resolves([{
					after: { uri: 'file:///repo/file', content: { uri: 'after' } },
					diff: { added: 1, removed: 0 },
				}]),
				getBlobSize: sinon.stub().resolves(2),
				showBlob: sinon.stub().resolves(VSBuffer.fromString('ab')),
			};
			const checkpoint = {
				...NULL_CHECKPOINT_SERVICE,
				getTurnStartCheckpointState: async (_session, _chat, turnId) => repositories.map(repository => ({ repository, tree: `${turnId}-start` })),
				waitForTurnCheckpointPair: async (_session, _chat, turnId) => ({ parent: `${turnId}-start`, current: `${turnId}-end` }),
			} satisfies IAgentHostCheckpointService;
			const Contribution = lifetime ? TestLifetimeContribution : EnrolledRequestDiffSurvivalContribution;
			const diffService = new InProcessDiffComputeService();
			const contribution = disposables.add(new Contribution(context, log, checkpoint, git, createStateManager(), diffService));
			contribution.enrolledFiles = repositories.map(root => URI.joinPath(root, 'file').fsPath);
			const send = (turnId: string, chat = 'chat') => contribution.onOutgoingTurn({
				session: 'session', chat, turnId, message: { text: 'request', origin: { kind: MessageKind.User } },
			});
			const finish = async (turnId: string, chat = 'chat') => {
				const ended = log.whenRequestEnds(turnId);
				contribution.onTurnEnd({ session: 'session', channel: chat, turnId, reason: { kind: 'success' } });
				await ended;
			};
			const begin = (turnId: string, chat = 'chat') => {
				contribution.onOutgoingTurn({ session: 'session', chat, turnId, message: { text: 'request', origin: { kind: MessageKind.User } } });
				contribution.onTurnEnd({ session: 'session', channel: chat, turnId, reason: { kind: 'success' } });
			};
			const end = async (turnId: string, chat = 'chat') => {
				const ended = log.whenRequestEnds(turnId);
				begin(turnId, chat);
				await ended;
			};
			return {
				context, log, git, checkpoint, contribution, begin, end, send, finish, diffService,
				clock: contribution instanceof TestLifetimeContribution ? contribution.clock : undefined,
			};
		}

		function terminalShape(record: IRecordedCharacterObservation) {
			return {
				status: record.status, complete: record.complete, final: record.isFinalObservation,
				flags: [record.fileInputBudgetExceeded, record.observationInputBudgetExceeded],
				survival: Object.values(record.survival), hasDiffs: Object.hasOwn(record, 'diffs'),
			};
		}

		const terminal = {
			status: 'budgetExceeded', complete: false, final: true,
			survival: [-1, -1, -1, -1, -1, -1, -1], hasDiffs: false,
		};

		test('empty cohorts skip before survival discovery, sizes, content, or worker dispatch', async () => {
			const f = fixture();
			f.contribution.enrolledFiles = [];
			const compute = sinon.spy(f.diffService, 'computeSurvivalDiff');
			await f.end('shell-only');
			await f.end('still-empty');
			assert.deepStrictEqual({
				records: f.log.characterObservations.map(record => ({
					request: record.originatingRequestId, status: record.status, reason: record.skipReason,
					hasMetric: Object.hasOwn(record, 'survival'),
				})),
				discovery: f.git.computeFileDiffsBetweenRefs.callCount,
				sizes: f.git.getBlobSize.callCount, reads: f.git.showBlob.callCount, workers: compute.callCount,
			}, {
				records: [
					{ request: 'shell-only', status: 'skipped', reason: 'noEligibleEdits', hasMetric: false },
					{ request: 'still-empty', status: 'skipped', reason: 'noEligibleEdits', hasMetric: false },
				],
				discovery: 0, sizes: 0, reads: 0, workers: 0,
			});
		});

		test('deduplicates and seals each origin cohort instead of adopting later request files', async () => {
			const f = fixture();
			f.git.computeFileDiffsBetweenRefs.resolves([]);
			f.contribution.enrolledFiles = ['/repo/one', '/repo/one'];
			await f.end('base');
			f.contribution.enrolledFiles = ['/repo/two'];
			await f.end('later');
			assert.deepStrictEqual(f.git.computeFileDiffsBetweenRefs.getCalls().map(call => ({
				from: call.args[1].fromRef, to: call.args[1].toRef, paths: call.args[1].paths,
			})), [
				{ from: 'base-start', to: 'base-end', paths: ['one'] },
				{ from: 'base-start', to: 'base-end', paths: ['one'] },
				{ from: 'base-start', to: 'later-end', paths: ['one'] },
				{ from: 'base-end', to: 'later-end', paths: ['one'] },
				{ from: 'later-start', to: 'later-end', paths: ['two'] },
			]);
		});

		test('uses the deepest matching checkout and never discovers un-enrolled repositories', async () => {
			const f = fixture([URI.file('/repo'), URI.file('/repo/nested'), URI.file('/other-repo')]);
			f.git.computeFileDiffsBetweenRefs.resolves([]);
			f.contribution.enrolledFiles = ['/repo/nested/file'];
			await f.end('base');
			f.contribution.enrolledFiles = [];
			await f.end('later');
			assert.deepStrictEqual(f.git.computeFileDiffsBetweenRefs.getCalls().map(call =>
				[call.args[0].path, call.args[1].paths]), [
				['/repo/nested', ['file']],
				['/repo/nested', ['file']], ['/repo/nested', ['file']], ['/repo/nested', ['file']],
			]);
		});

		test('missing checkpoint ownership skips rather than measuring an incomplete cohort', async () => {
			const f = fixture();
			f.contribution.enrolledFiles = ['/repo/file', '/missing/file'];
			await f.end('base');
			assert.deepStrictEqual({
				status: f.log.characterObservations[0].status, reason: f.log.characterObservations[0].skipReason,
				discovery: f.git.computeFileDiffsBetweenRefs.callCount,
			}, { status: 'skipped', reason: 'missingRepository', discovery: 0 });
		});

		test('routes a nested supported tool record to its originating request before sealing', async () => {
			const f = fixture();
			f.contribution.enrolledFiles = [];
			f.send('base');
			f.contribution.onDidDispatchAction({
				session: 'session', channel: 'child',
				action: {
					type: ActionType.ChatToolCallStart, turnId: 'child-turn', toolCallId: 'child-tool',
					toolName: 'edit', displayName: 'Edit',
					_meta: { 'vscode.toolRequest': { chat: 'chat', turnId: 'base' } },
				},
			});
			f.contribution.attribution.edits.fire({
				ownerSessionUri: 'session', chatUri: 'child', turnId: 'child-turn',
				toolCallId: 'child-tool', filePath: '/repo/file',
			});
			await f.finish('base');
			f.contribution.attribution.edits.fire({
				ownerSessionUri: 'session', chatUri: 'child', turnId: 'child-turn',
				toolCallId: 'child-tool', filePath: '/repo/too-late',
			});
			await f.end('later');
			assert.deepStrictEqual({
				paths: f.git.computeFileDiffsBetweenRefs.getCalls().map(call => call.args[1].paths),
				base: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => record.trackedFileCount),
				later: f.log.characterObservations.at(-1)?.skipReason,
			}, { paths: [['file'], ['file'], ['file'], ['file']], base: [1, 1], later: 'noEligibleEdits' });
		});

		test('an executed tool without a recorded changed file is not an enrollment', async () => {
			const f = fixture();
			f.contribution.enrolledFiles = [];
			f.send('noop');
			f.contribution.onDidDispatchAction({
				session: 'session', channel: 'chat', action: {
					type: ActionType.ChatToolCallComplete, toolCallId: 'noop-edit', turnId: 'noop',
					result: { success: false, pastTenseMessage: 'Failed' },
					_meta: { 'vscode.editToolExecution': true },
				},
			});
			await f.finish('noop');
			const record = f.log.characterObservations[0];
			assert.deepStrictEqual({
				executed: record.originalRequestUsedEditTool, status: record.status,
				reason: record.skipReason, discovery: f.git.computeFileDiffsBetweenRefs.callCount,
			}, { executed: true, status: 'skipped', reason: 'noEligibleEdits', discovery: 0 });
		});

		test('bounds file-cohort metadata without reporting partial survival', async () => {
			const f = fixture();
			f.contribution.enrolledFiles = Array.from({ length: requestDiffSurvivalLimits.maximumTrackedFileCount + 1 }, (_, index) => `/repo/file-${index}`);
			await f.end('too-many');
			assert.deepStrictEqual({
				status: f.log.characterObservations[0].status, reason: f.log.characterObservations[0].skipReason,
				discovery: f.git.computeFileDiffsBetweenRefs.callCount,
			}, { status: 'skipped', reason: 'fileLimitExceeded', discovery: 0 });
		});

		test('hashChange compares S1 with each S2, not with the preceding observation', async () => {
			const f = fixture();
			let head: string | undefined = 's1';
			f.git.revParse = async (_repository, expression) => expression === 'HEAD' ? head : expression.replace(/\^\{tree\}$/, '');
			await f.end('base');
			f.contribution.enrolledFiles = [];
			head = 'commit';
			await f.end('first');
			await f.contribution.attribution.flushSession('session');
			await f.end('same-commit');
			head = 's1';
			await f.end('returned');
			head = undefined;
			await f.end('unknown');
			assert.deepStrictEqual(
				f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => record.hashChange),
				[0, 1, 1, 0, null],
			);
		});

		test('multi-repository hashChange prefers known change over unknown and scopes paths per root', async () => {
			const f = fixture([URI.file('/repo'), URI.file('/other-repo')]);
			f.git.computeFileDiffsBetweenRefs.resolves([]);
			let changed = false;
			f.git.revParse = async (repository, expression) => expression !== 'HEAD'
				? expression.replace(/\^\{tree\}$/, '')
				: repository.path === '/repo' ? undefined : changed ? 'changed' : 'original';
			await f.end('base');
			changed = true;
			f.contribution.enrolledFiles = [];
			await f.end('later');
			assert.deepStrictEqual({
				flags: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => record.hashChange),
				paths: f.git.computeFileDiffsBetweenRefs.getCalls().map(call => [call.args[0].path, call.args[1].paths]),
			}, {
				flags: [null, 1],
				paths: [
					['/repo', ['file']], ['/other-repo', ['file']],
					['/repo', ['file']], ['/other-repo', ['file']],
					['/repo', ['file']], ['/other-repo', ['file']],
					['/repo', ['file']], ['/other-repo', ['file']],
				],
			});
		});

		test('named-branch switches retire origins, but detachment and commits do not', async () => {
			const f = fixture();
			let branch: string | undefined = 'main';
			let head = 'original';
			f.git.getCurrentBranchName = async () => branch;
			f.git.revParse = async (_repository, expression) => expression === 'HEAD' ? head : expression.replace(/\^\{tree\}$/, '');
			const resolutions = sinon.spy(f.git, 'revParse');
			await f.end('base');
			branch = undefined;
			head = 'detached';
			await f.end('detached');
			branch = 'main';
			head = 'commit';
			await f.end('commit');
			branch = 'feature';
			await f.end('switched');
			assert.deepStrictEqual({
				baseFlags: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => record.hashChange),
				retired: f.log.sizeObservations.filter(record => record.reason === 'branchChange').map(record => record.originatingRequestId),
				switched: f.log.characterObservations.filter(record => record.observationRequestId === 'switched').map(record => record.originatingRequestId),
				headReads: resolutions.args.filter(([, expression]) => expression === 'HEAD').length,
			}, { baseFlags: [0, 1, 1], retired: ['base', 'detached', 'commit'], switched: ['switched'], headReads: 8 });
		});

		test('a branch boundary during worker execution discards stale results and cannot revive an origin', async () => {
			const f = fixture();
			let branch = 'main';
			f.git.getCurrentBranchName = async () => branch;
			const dispatched = new DeferredPromise<void>();
			const finish = new DeferredPromise<void>();
			sinon.stub(f.diffService, 'computeSurvivalDiff').callsFake(async (before, after, timeoutMs) => {
				dispatched.complete();
				await finish.p;
				return computeSurvivalDiff(before, after, timeoutMs ?? 5000);
			});
			const ended = f.log.whenComputeEnds('base');
			f.begin('base');
			await dispatched.p;
			branch = 'feature';
			f.contribution.enrolledFiles = [];
			const retired = f.log.whenRetires('base');
			f.send('switched');
			await retired;
			finish.complete();
			await ended;
			await f.finish('switched');
			assert.deepStrictEqual({
				base: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').length,
				retirements: f.log.sizeObservations.filter(record => record.reason === 'branchChange').length,
				remaining: f.log.characterObservations.map(record => [record.originatingRequestId, record.status]),
			}, { base: 0, retirements: 1, remaining: [['switched', 'skipped']] });
		});

		test('a named-branch change during the originating request skips its mixed-branch baseline', async () => {
			const f = fixture();
			let branch = 'main';
			f.git.getCurrentBranchName = async () => branch;
			const captured = new DeferredPromise<void>();
			f.checkpoint.getTurnStartCheckpointState = async () => {
				return [{ repository: URI.file('/repo'), tree: 'before' }];
			};
			const read = f.git.getCurrentBranchName;
			f.git.getCurrentBranchName = async () => {
				const value = await read(URI.file('/repo'));
				captured.complete();
				return value;
			};
			f.send('base');
			await captured.p;
			branch = 'feature';
			await f.finish('base');
			assert.deepStrictEqual({
				status: f.log.characterObservations[0].status, reason: f.log.characterObservations[0].skipReason,
				discovery: f.git.computeFileDiffsBetweenRefs.callCount,
			}, { status: 'skipped', reason: 'branchChange', discovery: 0 });
		});

		test('a branch switch in an un-enrolled repository does not invalidate the origin', async () => {
			const f = fixture([URI.file('/repo'), URI.file('/other-repo')]);
			f.contribution.enrolledFiles = ['/repo/file'];
			let otherBranch = 'main';
			const ready = new DeferredPromise<void>();
			f.git.getCurrentBranchName = async repository => {
				if (repository.path !== '/other-repo') {
					return 'main';
				}
				const value = otherBranch;
				ready.complete();
				return value;
			};
			f.send('base');
			await ready.p;
			otherBranch = 'feature';
			await f.finish('base');
			assert.deepStrictEqual({
				status: f.log.characterObservations[0].status,
				repositories: f.git.computeFileDiffsBetweenRefs.getCalls().map(call => call.args[0].path),
			}, { status: 'measured', repositories: ['/repo'] });
		});

		test('disablement cancels queued collection without reviving an evicted cohort', async () => {
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS = '1';
			const f = fixture();
			const blocked = new DeferredPromise<void>();
			const entered = new DeferredPromise<void>();
			f.checkpoint.getTurnStartCheckpointState = async () => {
				entered.complete();
				await blocked.p;
				return [{ repository: URI.file('/repo'), tree: 'before' }];
			};
			const ended = f.log.whenDiagnosticTaskEnds('base');
			f.begin('base');
			await entered.p;
			f.contribution.attribution.isEnabled = false;
			f.contribution.attribution.disabled.fire();
			blocked.complete();
			await ended;
			assert.deepStrictEqual({
				observations: f.log.characterObservations.length,
				discovery: f.git.computeFileDiffsBetweenRefs.callCount, reads: f.git.showBlob.callCount,
			}, { observations: 0, discovery: 0, reads: 0 });
		});

		test('hybrid uses the service for initial and follow-up comparisons with correlated costs', async () => {
			const f = fixture();
			const calls = sinon.spy(f.diffService, 'computeSurvivalDiff');
			await f.end('base');
			await f.end('later');
			assert.deepStrictEqual({
				timeouts: calls.args.map(args => args[2]),
				observations: f.log.characterObservations.map(record => [record.originatingRequestId, record.observationIndex, record.complete]),
			}, {
				timeouts: Array(5).fill(5000),
				observations: [['base', 0, true], ['base', 1, true], ['later', 0, true]],
			});
		});

		test('hybrid rejects oversized metadata before dispatching any worker job', async () => {
			const f = fixture();
			const calls = sinon.spy(f.diffService, 'computeSurvivalDiff');
			f.git.getBlobSize.resolves(requestDiffSurvivalLimits.maximumFileInputBytes + 1);
			await f.end('base');
			assert.deepStrictEqual({
				calls: calls.callCount, reads: f.git.showBlob.callCount, status: f.log.characterObservations[0].status,
			}, { calls: 0, reads: 0, status: 'budgetExceeded' });
		});

		test('reconstructs the originating A to B after later edits and stores only checkpoint metadata', async () => {
			const f = fixture();
			const textByRef: Record<string, string> = {
				'base-start': 'header\nold\n', 'b-tree': 'header\nnew\n',
				'later-start': 'header\nnew\n', 'c-tree': 'header\nnext\n',
			};
			const resolve = sinon.stub(f.git, 'revParse').callsFake(async (_repository, expression) =>
				expression === 'base-end^{tree}' ? 'b-tree' : 'c-tree');
			f.git.computeFileDiffsBetweenRefs.resolves([{
				before: { uri: 'file:///repo/file', content: { uri: 'before' } },
				after: { uri: 'file:///repo/file', content: { uri: 'after' } }, diff: { added: 1, removed: 1 },
			}]);
			f.git.getBlobSize.callsFake(async (_repository: URI, ref: string) => VSBuffer.fromString(textByRef[ref]).byteLength);
			f.git.showBlob.callsFake(async (_repository: URI, ref: string) => VSBuffer.fromString(textByRef[ref]));
			await f.end('base');
			const initial = f.log.characterObservations[0].diffs!.originalRequest;
			f.git.computeFileDiffsBetweenRefs.resetHistory();
			await f.end('later');
			const followUp = f.log.characterObservations.find(record => record.originatingRequestId === 'base' && record.observationIndex === 1)!;
			const snapshot = f.context.snapshot();
			assert.deepStrictEqual({
				resolutions: resolve.args.map(args => args[1]),
				pairs: f.git.computeFileDiffsBetweenRefs.args.map(args => [args[1].fromRef, args[1].toRef]),
				sameOriginal: followUp.diffs!.originalRequest,
				ready: snapshot.includes('"initialObservationReady":true'),
				retainsDiff: /"(?:retainedBytes|plus|minus|beforeText|afterText)"\s*:/.test(snapshot),
				cohortRetained: snapshot.includes('"files":[["file:///repo",["file"]]]'),
				schemas: [
					followUp, f.log.computeObservations[0], f.log.sizeObservations[0],
				].map(record => [record.schemaVersion, record.storageStrategy]),
			}, {
				resolutions: ['HEAD', 'HEAD', 'base-end^{tree}', 'HEAD', 'HEAD', 'later-end^{tree}'],
				pairs: [['base-start', 'b-tree'], ['base-start', 'c-tree'], ['b-tree', 'c-tree'], ['later-start', 'c-tree']],
				sameOriginal: initial, ready: true, retainsDiff: false, cohortRetained: true,
				schemas: [[7, 'checkpointIds'], [3, 'checkpointIds'], [2, 'checkpointIds']],
			});
		});

		test('initial log failure never marks a tracker ready or schedules an expiry measurement', async () => {
			const f = fixture();
			const failed = new DeferredPromise<void>();
			sinon.stub(f.log, 'info').callThrough().withArgs(sinon.match(message =>
				typeof message === 'string' && message.startsWith('[RequestCharacterDiffSurvivalObservation] '))).callsFake(() => {
					failed.complete();
					throw new Error('initial log failed');
				});
			await f.contribution.onOutgoingTurn({ session: 'session', chat: 'chat', turnId: 'base', message: { text: 'request', origin: { kind: MessageKind.User } } });
			f.contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'base', reason: { kind: 'success' } });
			await failed.p;
			await timeout(0);
			assert.deepStrictEqual({
				ready: f.context.snapshot().includes('"initialObservationReady":true'),
				trackersEmpty: f.context.snapshot().includes('"trackers":[]'),
				retirements: f.log.sizeObservations.filter(event => event.phase === 'retirement').map(event => event.reason),
			}, { ready: false, trackersEmpty: true, retirements: ['failed'] });
		});

		test('unresolvable end checkpoint is explicit and does not create a tracker', async () => {
			const f = fixture();
			sinon.stub(f.git, 'revParse').resolves(undefined);
			await f.contribution.onOutgoingTurn({ session: 'session', chat: 'chat', turnId: 'base', message: { text: 'request', origin: { kind: MessageKind.User } } });
			const warned = new DeferredPromise<void>();
			sinon.stub(f.log, 'warn').callsFake(() => { warned.complete(); });
			f.contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'base', reason: { kind: 'success' } });
			await warned.p;
			await timeout(0);
			assert.deepStrictEqual({
				observations: f.log.characterObservations.length, reads: f.git.showBlob.callCount,
				trackersEmpty: f.context.snapshot().includes('"trackers":[]'),
			}, { observations: 0, reads: 0, trackersEmpty: true });
		});

		test('missing originating checkpoint objects are incomplete, not an empty successful original', async () => {
			const f = fixture();
			await f.end('base');
			f.git.getBlobSize.callsFake(async (_repository: URI, ref: string) => ref === 'base-end' ? undefined : 2);
			await f.end('later');
			const record = f.log.characterObservations.find(record => record.originatingRequestId === 'base' && record.observationIndex === 1)!;
			assert.deepStrictEqual({
				complete: record.complete, originalErrors: record.diffs?.originalRequest.errors,
				resultErrors: record.diffs?.requestResultToLatest.errors,
			}, {
				complete: false, originalErrors: ['Failed to materialize file:///repo/file: Unable to read Git blob size'],
				resultErrors: [],
			});
		});

		for (const outcome of ['timedOut', 'failed', 'transportFailed'] as const) {
			test(`worker ${outcome} terminates unavailable and retires tracking`, async () => {
				const f = fixture();
				const compute = sinon.stub(f.diffService, 'computeSurvivalDiff');
				if (outcome === 'transportFailed') {
					compute.rejects(new Error('worker exited'));
				} else {
					compute.resolves({
						status: outcome, error: 'computation failed',
						measurement: { elapsedMs: 5, cpuMeasurementStatus: 'available', cpuUserMs: 3, cpuSystemMs: 1 },
					});
				}
				await f.end('base');
				await f.end('later');
				assert.deepStrictEqual({
					observations: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => ({
						status: record.status, complete: record.complete, reason: record.unavailableReason, final: record.isFinalObservation,
						survival: Object.values(record.survival), hasDiffs: Object.hasOwn(record, 'diffs'),
					})),
					retired: f.log.sizeObservations.filter(event => event.phase === 'retirement').length,
				}, {
					observations: [{
						status: 'unavailable', complete: false, reason: 'computationFailed', final: true,
						survival: [-1, -1, -1, -1, -1, -1, -1], hasDiffs: false,
					}],
					retired: 2,
				});
			});
		}

		test('retirement during worker execution discards the result without reviving tracking', async () => {
			const f = fixture();
			const dispatched = new DeferredPromise<void>();
			const finish = new DeferredPromise<void>();
			sinon.stub(f.diffService, 'computeSurvivalDiff').callsFake(async (before, after, timeoutMs) => {
				dispatched.complete();
				await finish.p;
				return computeSurvivalDiff(before, after, timeoutMs ?? 5000);
			});
			const ended = f.log.whenComputeEnds('base');
			f.begin('base');
			await dispatched.p;
			f.context.evict('chat');
			await finish.complete();
			await ended;
			assert.deepStrictEqual({
				observations: f.log.characterObservations.length,
				retired: f.log.sizeObservations.filter(event => event.phase === 'retirement').length,
			}, { observations: 0, retired: 1 });
		});

		suite('tracker lifetime', () => {
			function lifetimeFixture() {
				const f = fixture([URI.file('/repo')], true);
				assert.ok(f.clock);
				const clock = f.clock;
				const capture = sinon.stub().resolves('expiry-tree');
				f.git.captureWorkingTreeAsTree = capture;
				const send = (turnId: string, chat = 'chat', repository = URI.file('/repo')) => f.contribution.onOutgoingTurn({
					session: 'session', chat, turnId, workingDirectories: [repository],
					message: { text: 'request', origin: { kind: MessageKind.User } },
				});
				return { ...f, clock, capture, send };
			}

			function expiryShape(record: IRecordedCharacterObservation) {
				return {
					index: record.observationIndex, request: record.observationRequestId, boundary: record.observationBoundary,
					final: record.isFinalObservation, status: record.status, reason: record.terminalReason,
					unavailable: record.unavailableReason, complete: record.complete, ratio: record.survival.ratio,
				};
			}

			test('diagnostics include expiry capture tasks and correlate their terminal observations', async () => {
				process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS = '1';
				const f = lifetimeFixture();
				const ended = f.log.whenDiagnosticTaskEnds('base');
				await f.end('base');
				await ended;
				const expired = f.log.whenDiagnosticTaskEnds('base', 'expiry');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await expired;
				const task = f.log.diagnostics.filter(record => record.phase === 'task').find(record => record.taskKind === 'expiry');
				const observation = f.log.diagnostics.find(record => record.phase === 'observation' && record.observationBoundary === 'expiry');
				assert.deepStrictEqual({
					task: task?.phase === 'task' ? task.taskKind : undefined,
					observation: observation?.phase === 'observation' ? [observation.originatingRequestId, observation.observationIndex, observation.status, observation.taskId === task?.taskId] : undefined,
					captures: f.capture.callCount,
				}, { task: 'expiry', observation: ['base', 1, 'completed', true], captures: 1 });
			});

			test('uses centralized production durations and expires at the exact idle deadline without another request', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs - 1);
				assert.deepStrictEqual({
					durations: [requestDiffSurvivalLimits.idleExpiryMs, requestDiffSurvivalLimits.maximumTrackerAgeMs],
					records: f.log.characterObservations.length, captures: f.capture.callCount,
				}, { durations: [3_600_000, 86_400_000], records: 1, captures: 0 });
				f.clock.advance(1);
				await expired;
				const record = f.log.characterObservations[1];
				const comparisonRefs = f.git.computeFileDiffsBetweenRefs.getCalls().slice(1).map(call => call.args[1]);
				assert.deepStrictEqual({
					record: expiryShape(record), captures: f.capture.callCount,
					refs: comparisonRefs.map(ref => [ref.fromRef, ref.toRef]),
					retirements: f.log.sizeObservations.filter(record => record.reason === 'idleExpired').map(record => record.observationIndex),
				}, {
					record: {
						index: 1, request: 'base', boundary: 'expiry', final: true, status: 'measured',
						reason: 'idleExpired', unavailable: undefined, complete: true, ratio: 1
					},
					captures: 1, refs: [['base-start', 'base-end'], ['base-start', 'expiry-tree'], ['base-end', 'expiry-tree']],
					retirements: [1],
				});
				f.clock.advance(requestDiffSurvivalLimits.maximumTrackerAgeMs);
				await f.end('later');
				assert.deepStrictEqual(f.log.characterObservations.filter(record => record.originatingRequestId === 'base').length, 2);
			});

			test('suspends idle expiry during a running request and resets it on request end', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs - 1);
				f.send('running');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs + 1);
				assert.deepStrictEqual(f.capture.callCount, 0);
				const ended = f.log.whenRequestEnds('running');
				f.contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'running', reason: { kind: 'success' } });
				await ended;
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs - 1);
				assert.deepStrictEqual(f.capture.callCount, 0);
				const expired = f.log.whenExpires('base');
				f.clock.advance(1);
				await expired;
				assert.deepStrictEqual(f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => ({
					index: record.observationIndex, boundary: record.observationBoundary,
				})), [{ index: 0, boundary: 'requestEnd' }, { index: 1, boundary: 'requestEnd' }, { index: 2, boundary: 'expiry' }]);
			});

			test('fresh expiry state measures edits removed after the last request rather than reusing its 100% result', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				f.git.computeFileDiffsBetweenRefs.callsFake(async (_repository: URI, options: { fromRef: string; toRef: string }) =>
					options.toRef === 'base-end' ? [{
						after: { uri: 'file:///repo/file', content: { uri: 'after' } }, diff: { added: 2, removed: 0 },
					}] : options.fromRef === 'base-start' ? [] : [{
						before: { uri: 'file:///repo/file', content: { uri: 'before' } }, diff: { added: 0, removed: 2 },
					}]);
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await expired;
				assert.deepStrictEqual(f.log.characterObservations.map(record => ({
					status: record.status, complete: record.complete, ratio: record.survival.ratio,
					surviving: record.survival.totalSurviving,
				})), [
					{ status: 'measured', complete: true, ratio: 1, surviving: 2 },
					{ status: 'measured', complete: true, ratio: 0, surviving: 0 },
				]);
			});

			test('expiry does not wait behind a blocked queued checkpoint for another request', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				const started = new DeferredPromise<void>();
				const checkpoint = new DeferredPromise<void>();
				f.checkpoint.getTurnStartCheckpointState = async () => {
					started.complete();
					await checkpoint.p;
					return [{ repository: URI.file('/repo'), tree: 'queued-start' }];
				};
				f.begin('queued');
				await started.p;
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await expired;
				assert.deepStrictEqual({
					records: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').length,
					captures: f.capture.callCount,
				}, { records: 2, captures: 1 });
				checkpoint.complete();
				await timeout(0);
			});

			test('a terminal log failure is reported without retrying the terminal or leaking retention', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				const warning = new DeferredPromise<void>();
				sinon.stub(f.log, 'warn').callsFake(() => { warning.complete(); });
				const info = sinon.stub(f.log, 'info').callThrough();
				info.withArgs(sinon.match((message: string) => message.startsWith('[RequestCharacterDiffSurvivalObservation] ')))
					.throws(new Error('terminal log failed'));
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await warning.p;
				assert.deepStrictEqual({
					attempts: info.getCalls().filter(call => call.args[0].startsWith('[RequestCharacterDiffSurvivalObservation] ')).length,
					retirements: f.log.sizeObservations.filter(event => event.phase === 'retirement').length, scheduled: f.clock.isScheduled(),
				}, { attempts: 1, retirements: 1, scheduled: false });
			});

			test('maximum age wins over idle expiry when both are overdue', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.maximumTrackerAgeMs);
				await expired;
				assert.deepStrictEqual(f.log.characterObservations[1].terminalReason, 'maximumAgeExceeded');
			});

			test('maximum age is not extended by active turns and does not wait for a quiet window', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				f.send('running');
				f.clock.advance(requestDiffSurvivalLimits.maximumTrackerAgeMs - 1);
				assert.deepStrictEqual(f.log.characterObservations.length, 1);
				const expired = f.log.whenExpires('base');
				f.clock.advance(1);
				await expired;
				assert.deepStrictEqual({
					reason: f.log.characterObservations[1].terminalReason,
					unavailable: f.log.characterObservations[1].unavailableReason,
					ratio: f.log.characterObservations[1].survival.ratio, captures: f.capture.callCount,
				}, { reason: 'maximumAgeExceeded', unavailable: 'repositoryBusy', ratio: -1, captures: 0 });
			});

			test('activity in another chat does not reset idle expiry and shared-repository activity prevents capture', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs - 1);
				f.send('other', 'other-chat');
				const expired = f.log.whenExpires('base');
				f.clock.advance(1);
				await expired;
				assert.deepStrictEqual({
					reason: f.log.characterObservations[1].terminalReason,
					unavailable: f.log.characterObservations[1].unavailableReason, captures: f.capture.callCount,
					scheduled: f.clock.isScheduled(),
				}, { reason: 'idleExpired', unavailable: 'repositoryBusy', captures: 0, scheduled: false });
			});

			test('known activity in an unrelated repository does not prevent expiry capture', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				f.send('other', 'other-chat', URI.file('/other-repo'));
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await expired;
				assert.deepStrictEqual({
					status: f.log.characterObservations[1].status, captures: f.capture.callCount,
				}, { status: 'measured', captures: 1 });
			});

			for (const failure of ['missing', 'throwing'] as const) {
				test(`logs an unavailable terminal and releases retention after ${failure} fresh capture`, async () => {
					const f = lifetimeFixture();
					await f.end('base');
					if (failure === 'missing') {
						f.capture.resolves(undefined);
					} else {
						f.capture.rejects(new Error('capture failed'));
					}
					const expired = f.log.whenExpires('base');
					f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
					await expired;
					assert.deepStrictEqual({
						status: f.log.characterObservations[1].status, unavailable: f.log.characterObservations[1].unavailableReason,
						survival: Object.values(f.log.characterObservations[1].survival),
						diffs: f.log.characterObservations[1].diffs,
						retired: f.log.sizeObservations.at(-1)?.phase, scheduled: f.clock.isScheduled(),
					}, {
						status: 'unavailable', unavailable: 'captureFailed', survival: [-1, -1, -1, -1, -1, -1, -1],
						diffs: undefined, retired: 'retirement', scheduled: false
					});
				});
			}

			test('an expiry comparison budget violation preserves both expiry and budget reasons and stops further computation', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				const reads = f.git.showBlob.callCount;
				f.git.getBlobSize.resolves(requestDiffSurvivalLimits.maximumFileInputBytes + 1);
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await expired;
				assert.deepStrictEqual({
					record: terminalShape(f.log.characterObservations[1]),
					reason: f.log.characterObservations[1].terminalReason,
					reads: f.git.showBlob.callCount - reads, comparisons: f.git.computeFileDiffsBetweenRefs.callCount,
				}, { record: { ...terminal, flags: [1, 0] }, reason: 'idleExpired', reads: 0, comparisons: 2 });
			});

			test('incomplete final comparisons are unavailable, never valid survival loss', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				f.git.computeFileDiffsBetweenRefs.resolves(undefined);
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await expired;
				assert.deepStrictEqual({
					status: f.log.characterObservations[1].status, unavailable: f.log.characterObservations[1].unavailableReason,
					ratio: f.log.characterObservations[1].survival.ratio, complete: f.log.characterObservations[1].complete,
				}, { status: 'unavailable', unavailable: 'computationFailed', ratio: -1, complete: false });
			});

			test('activity starting and ending during capture invalidates that capture', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				const started = new DeferredPromise<void>();
				const capture = new DeferredPromise<string>();
				f.capture.callsFake(() => { started.complete(); return capture.p; });
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await started.p;
				f.send('race');
				f.contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'race', reason: { kind: 'cancelled' } });
				capture.complete('racing-tree');
				await expired;
				assert.deepStrictEqual({
					status: f.log.characterObservations[1].status, unavailable: f.log.characterObservations[1].unavailableReason,
				}, { status: 'unavailable', unavailable: 'repositoryActivity' });
				await timeout(0);
			});

			test('queued initial computation uses the originating request-end age, not completion time', async () => {
				const f = lifetimeFixture();
				const start = new DeferredPromise<void>();
				f.checkpoint.getTurnStartCheckpointState = async () => {
					await start.p;
					return [{ repository: URI.file('/repo'), tree: 'before' }];
				};
				f.begin('base');
				f.clock.advance(requestDiffSurvivalLimits.maximumTrackerAgeMs);
				const expired = f.log.whenExpires('base');
				start.complete();
				await expired;
				assert.deepStrictEqual({
					count: f.log.characterObservations.length, index: f.log.characterObservations[0].observationIndex,
					reason: f.log.characterObservations[0].terminalReason,
					unavailable: f.log.characterObservations[0].unavailableReason,
					computations: f.git.computeFileDiffsBetweenRefs.callCount,
				}, { count: 1, index: 0, reason: 'maximumAgeExceeded', unavailable: 'initialObservationIncomplete', computations: 0 });
			});

			test('expiry during an in-flight observation releases immediately and prevents a later ordinary record', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				const started = new DeferredPromise<void>();
				const diff = new DeferredPromise<undefined>();
				f.git.computeFileDiffsBetweenRefs.callsFake(() => { started.complete(); return diff.p; });
				f.begin('follow-up');
				await started.p;
				const expired = f.log.whenExpires('base');
				f.clock.advance(requestDiffSurvivalLimits.maximumTrackerAgeMs);
				await expired;
				diff.complete(undefined);
				await timeout(0);
				assert.deepStrictEqual({
					records: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => record.observationBoundary),
					unavailable: f.log.characterObservations[1].unavailableReason,
					releases: f.log.sizeObservations.filter(record => record.originatingRequestId === 'base' && record.phase === 'retirement').length,
				}, { records: ['requestEnd', 'expiry'], unavailable: 'observationInProgress', releases: 1 });
			});

			test('the ordinary ten-follow-up horizon cancels expiry for that origin', async () => {
				const f = lifetimeFixture();
				await f.end('base');
				for (let index = 1; index <= requestDiffSurvivalLimits.maximumFollowUpCount; index++) {
					await f.end(`follow-up-${index}`);
				}
				f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
				await timeout(0);
				assert.deepStrictEqual(f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => ({
					index: record.observationIndex, boundary: record.observationBoundary, final: record.isFinalObservation,
				})), Array.from({ length: 11 }, (_, index) => ({ index, boundary: 'requestEnd', final: index === 10 })));
			});

			for (const disposal of ['chat', 'contribution', 'capturing'] as const) {
				test(`${disposal} disposal cancels scheduled expiry and never starts new Git work`, async () => {
					const f = lifetimeFixture();
					await f.end('base');
					const started = new DeferredPromise<void>();
					const capture = new DeferredPromise<string>();
					if (disposal === 'capturing') {
						f.capture.callsFake(() => { started.complete(); return capture.p; });
						f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs);
						await started.p;
					}
					if (disposal === 'contribution') {
						f.contribution.dispose();
					} else {
						f.context.evict('chat');
					}
					capture.complete('after-disposal');
					f.clock.advance(requestDiffSurvivalLimits.maximumTrackerAgeMs);
					await timeout(0);
					assert.deepStrictEqual({
						records: f.log.characterObservations.length, captures: f.capture.callCount,
						scheduled: f.clock.isScheduled(), retired: f.log.sizeObservations.at(-1)?.phase,
					}, { records: 1, captures: disposal === 'capturing' ? 1 : 0, scheduled: false, retired: 'retirement' });
				});
			}
		});

		test('allows the exact production input limits, rejects one byte over, and reports both confirmed violations', () => {
			const budget = new RequestDiffSurvivalInputBudget();
			for (let index = 0; index < 8; index++) {
				budget.consume(512 * 1024);
			}
			assert.throws(() => budget.consume(512 * 1024 + 1), error => {
				assert.ok(error instanceof RequestDiffSurvivalBudgetError);
				assert.deepStrictEqual({
					file: error.fileInputBudgetExceeded, observation: error.observationInputBudgetExceeded,
					diagnostics: error.diagnostics,
				}, {
					file: true, observation: true,
					diagnostics: { fileInputBytes: 512 * 1024 + 1, observationInputBytes: 4 * 1024 * 1024 + 512 * 1024 + 1 },
				});
				return true;
			});
		});

		test('rejects initial file input before reading blobs or computing character diffs', async () => {
			const f = fixture();
			f.git.getBlobSize.resolves(requestDiffSurvivalLimits.maximumFileInputBytes + 1);
			const computation = sinon.spy(f.diffService, 'computeSurvivalDiff');
			await f.end('oversized');
			assert.deepStrictEqual({
				record: terminalShape(f.log.characterObservations[0]), reads: f.git.showBlob.callCount, computations: computation.callCount,
			}, { record: { ...terminal, flags: [1, 0] }, reads: 0, computations: 0 });
		});

		test('rejects the first byte past the cumulative observation limit', () => {
			const budget = new RequestDiffSurvivalInputBudget();
			for (let index = 0; index < 8; index++) {
				budget.consume(512 * 1024);
			}
			assert.throws(() => budget.consume(1), error =>
				error instanceof RequestDiffSurvivalBudgetError && !error.fileInputBudgetExceeded && error.observationInputBudgetExceeded
				&& error.diagnostics.observationInputBytes === 4 * 1024 * 1024 + 1);
		});

		test('sums repeated input across both follow-up comparisons and permanently retires the origin', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumFileInputBytes').value(2);
			sinon.stub(requestDiffSurvivalLimits, 'maximumObservationInputBytes').value(3);
			const f = fixture();
			await f.end('base');
			await f.end('later');
			await f.end('last');
			assert.deepStrictEqual({
				base: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => ({
					index: record.observationIndex, status: record.status,
				})),
				terminal: terminalShape(f.log.characterObservations[1]),
				diagnostics: f.log.characterObservations[1].budgetDiagnostics,
				comparisons: f.git.computeFileDiffsBetweenRefs.callCount,
				reads: f.git.showBlob.callCount,
			}, {
				base: [{ index: 0, status: 'measured' }, { index: 1, status: 'budgetExceeded' }],
				terminal: { ...terminal, flags: [0, 1] },
				diagnostics: { fileInputBytes: 2, observationInputBytes: 4 },
				comparisons: 7, reads: 3,
			});
		});

		test('allows combined before/after input exactly at the file limit', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumFileInputBytes').value(4);
			sinon.stub(requestDiffSurvivalLimits, 'maximumObservationInputBytes').value(4);
			const f = fixture();
			f.git.computeFileDiffsBetweenRefs.resolves([{
				before: { uri: 'file:///repo/file', content: { uri: 'before' } },
				after: { uri: 'file:///repo/file', content: { uri: 'after' } },
				diff: { added: 1, removed: 1 },
			}]);
			await f.end('exact');
			assert.deepStrictEqual({
				status: f.log.characterObservations[0].status, complete: f.log.characterObservations[0].complete, reads: f.git.showBlob.callCount,
			}, { status: 'measured', complete: true, reads: 2 });
		});

		test('concurrent chats have independent observation input allowances', async () => {
			const f = fixture();
			const gate = new DeferredPromise<number>();
			const ready = new DeferredPromise<void>();
			let lookups = 0;
			f.git.getBlobSize.callsFake(() => {
				if (++lookups === 2) {
					ready.complete();
				}
				return gate.p;
			});
			const first = f.end('first', 'one');
			const second = f.end('second', 'two');
			await ready.p;
			await gate.complete(2);
			await Promise.all([first, second]);
			assert.deepStrictEqual(f.log.characterObservations.map(record => record.status).sort(), ['measured', 'measured']);
		});

		test('eviction cancels in-flight work and cannot recreate old state', async () => {
			const f = fixture();
			const gate = new DeferredPromise<VSBuffer>();
			const reading = new DeferredPromise<void>();
			f.git.showBlob.callsFake(() => {
				reading.complete();
				return gate.p;
			});
			f.begin('evicted');
			await reading.p;
			f.begin('queued-before-eviction');
			f.context.evict('chat');
			await gate.complete(VSBuffer.fromString('ab'));
			f.git.showBlob.resolves(VSBuffer.fromString('ab'));
			await f.end('fresh');
			assert.deepStrictEqual(f.log.characterObservations.map(record => ({
				origin: record.originatingRequestId, status: record.status,
			})), [{ origin: 'fresh', status: 'measured' }]);
		});

		test('missing size metadata produces an explicit incomplete observation, never a zero-size fallback', async () => {
			const f = fixture();
			f.git.getBlobSize.resolves(undefined);
			await f.end('missing');
			const record = f.log.characterObservations[0];
			assert.deepStrictEqual({
				status: record.status, complete: record.complete, reads: f.git.showBlob.callCount, errors: record.diffs?.originalRequest.errors,
			}, {
				status: 'measured', complete: false, reads: 0,
				errors: ['Failed to materialize file:///repo/file: Unable to read Git blob size'],
			});
		});

		test('preflights all initial files and rejects before any blob read or character call', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumObservationInputBytes').value(5);
			const f = fixture();
			f.contribution.enrolledFiles = ['one', 'two', 'three'].map(name => `/repo/${name}`);
			f.git.computeFileDiffsBetweenRefs.resolves(['one', 'two', 'three'].map(name => ({
				after: { uri: `file:///repo/${name}`, content: { uri: 'after' } },
				diff: { added: 1, removed: 0 },
			})));
			const computation = sinon.spy(f.diffService, 'computeSurvivalDiff');
			await f.end('multiple-files');
			assert.deepStrictEqual({
				record: terminalShape(f.log.characterObservations[0]), reads: f.git.showBlob.callCount,
				diagnostics: f.log.characterObservations[0].budgetDiagnostics,
				computations: computation.callCount,
				summary: f.log.computeObservations.filter(event => event.phase === 'observation').map(event => ({
					status: event.status, started: event.startedFileCount, cpu: event.cpuTotalMs, cpuStatus: event.cpuMeasurementStatus,
				})),
			}, {
				record: { ...terminal, flags: [0, 1] }, reads: 0, computations: 0,
				diagnostics: { fileInputBytes: 2, observationInputBytes: 6 },
				summary: [{ status: 'budgetRejected', started: 0, cpu: null, cpuStatus: 'notStarted' }],
			});
		});

		test('uses the same observation allowance across repository boundaries', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumObservationInputBytes').value(3);
			const f = fixture([URI.file('/repo'), URI.file('/other-repo')]);
			f.git.computeFileDiffsBetweenRefs.callsFake(async (repository: URI) => [{
				after: { uri: URI.joinPath(repository, 'file').toString(), content: { uri: 'after' } },
				diff: { added: 1, removed: 0 },
			}]);
			await f.end('multiple-repositories');
			assert.deepStrictEqual({
				record: terminalShape(f.log.characterObservations[0]), reads: f.git.showBlob.callCount,
				repositories: f.git.computeFileDiffsBetweenRefs.callCount,
			}, { record: { ...terminal, flags: [0, 1] }, reads: 0, repositories: 2 });
		});

		test('a late oversized file rejects before computing even the earlier small files', async () => {
			const f = fixture();
			f.contribution.enrolledFiles = ['/repo/small', '/repo/large'];
			f.git.computeFileDiffsBetweenRefs.resolves(['small', 'large'].map(name => ({
				after: { uri: `file:///repo/${name}`, content: { uri: 'after' } }, diff: { added: 1, removed: 0 },
			})));
			f.git.getBlobSize.callsFake(async (_repository: URI, _ref: string, path: string) =>
				path === 'large' ? requestDiffSurvivalLimits.maximumFileInputBytes + 1 : 2);
			const computation = sinon.spy(f.diffService, 'computeSurvivalDiff');
			await f.end('base');
			assert.deepStrictEqual({
				terminal: terminalShape(f.log.characterObservations[0]),
				reads: f.git.showBlob.callCount, computations: computation.callCount,
				phases: [...new Set(f.log.sizeObservations.map(event => event.phase))],
			}, { terminal: { ...terminal, flags: [1, 0] }, reads: 0, computations: 0, phases: ['inputCheck', 'budgetRejection', 'retirement', 'observation'] });
		});

		test('the live-run 272-file accepted prefix rejects on size metadata with no character work', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumTrackedFileCount').value(300);
			const f = fixture();
			f.contribution.enrolledFiles = Array.from({ length: 273 }, (_, index) => `/repo/file-${index}`);
			f.git.computeFileDiffsBetweenRefs.resolves(Array.from({ length: 273 }, (_, index) => ({
				after: { uri: `file:///repo/file-${index}`, content: { uri: 'after' } }, diff: { added: 1, removed: 0 },
			})));
			f.git.getBlobSize.callsFake(async (_repository: URI, _ref: string, path: string) => {
				const index = Number(path.slice('file-'.length));
				return index === 272 ? 518_545 : index === 271 ? 23_927 : 15_000;
			});
			const computation = sinon.spy(f.diffService, 'computeSurvivalDiff');
			await f.end('large-update');
			assert.deepStrictEqual({
				terminal: terminalShape(f.log.characterObservations[0]),
				diagnostics: f.log.characterObservations[0].budgetDiagnostics,
				reads: f.git.showBlob.callCount, computations: computation.callCount,
				input: f.log.sizeObservations.filter(event => event.phase === 'budgetRejection').map(event => ({
					accepted: event.observationInputBytes, proposed: event.proposedObservationInputBytes,
				})),
			}, {
				terminal: { ...terminal, flags: [0, 1] },
				diagnostics: { fileInputBytes: 518_545, observationInputBytes: 4_607_472 },
				reads: 0, computations: 0, input: [{ accepted: 4_088_927, proposed: 4_607_472 }],
			});
		});

		test('preflights all three follow-up comparisons before starting any worker comparison', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumObservationInputBytes').value(5);
			const f = fixture();
			await f.end('base');
			f.git.showBlob.resetHistory();
			const computation = sinon.spy(f.diffService, 'computeSurvivalDiff');
			const ended = f.log.whenRequestEnds('later');
			f.begin('later');
			await ended;
			const rejected = f.log.computeObservations.find(event =>
				event.originatingRequestId === 'base' && event.observationIndex === 1 && event.phase === 'observation');
			assert.deepStrictEqual({
				rejected: { status: rejected?.status, calls: rejected?.startedFileCount, cpu: rejected?.cpuTotalMs },
				terminal: terminalShape(f.log.characterObservations[1]),
				reads: f.git.showBlob.callCount, computations: computation.callCount,
				roles: f.log.sizeObservations.filter(event =>
					event.originatingRequestId === 'base' && event.observationIndex === 1 && event.phase === 'budgetRejection')
					.map(event => event.comparisonKind),
			}, {
				rejected: { status: 'budgetRejected', calls: 0, cpu: null },
				terminal: { ...terminal, flags: [0, 1] },
				reads: 1, computations: 1, roles: ['requestResultToLatest'],
			});
		});

		test('preflight counts repeated comparison input without charging it again during materialization', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumObservationInputBytes').value(6);
			const f = fixture();
			await f.end('base');
			f.git.getBlobSize.resetHistory();
			f.git.showBlob.resetHistory();
			const order: string[] = [];
			f.git.getBlobSize.callsFake(async () => { order.push('size'); return 2; });
			f.git.showBlob.callsFake(async () => { order.push('blob'); return VSBuffer.fromString('ab'); });
			await f.end('later');
			const record = f.log.characterObservations.find(record => record.originatingRequestId === 'base' && record.observationIndex === 1)!;
			assert.deepStrictEqual({
				status: record.status, complete: record.complete, order,
				input: f.log.sizeObservations.filter(event =>
					event.originatingRequestId === 'base' && event.observationIndex === 1 && event.phase === 'observation')
					.map(event => event.observationInputBytes),
			}, {
				status: 'measured', complete: true, order: ['size', 'size', 'size', 'blob', 'blob', 'blob', 'size', 'blob'], input: [6],
			});
		});

		test('separate compute events reuse survival identity and aggregate three follow-up comparisons', async () => {
			const f = fixture();
			await f.end('base');
			await f.end('later');
			const files = f.log.computeObservations.filter(event => event.phase === 'file');
			const followUp = f.log.computeObservations.find(event => event.originatingRequestId === 'base' && event.observationIndex === 1 && event.phase === 'observation')!;
			assert.deepStrictEqual({
				files: files.map(event => ({
					base: event.originatingRequestId, request: event.observationRequestId, index: event.observationIndex,
					comparison: event.comparisonKind, repository: event.repositoryIndex, file: event.fileIndex,
				})),
				followUpCount: followUp.startedFileCount,
				aggregateMatches: followUp.elapsedMs === files.filter(event => event.originatingRequestId === 'base' && event.observationIndex === 1).reduce((sum, event) => sum + event.elapsedMs!, 0),
				cpuStatuses: [...new Set(files.map(event => event.cpuMeasurementStatus))],
				reuse: f.log.computeObservations.filter(event => event.originatingRequestId === 'base' && event.phase === 'comparison' && event.status === 'reused').map(event => ({
					comparison: event.comparisonKind, index: event.observationIndex, elapsed: event.elapsedMs, cpu: event.cpuTotalMs,
				})),
			}, {
				files: [
					{ base: 'base', request: 'base', index: 0, comparison: 'originalRequest', repository: 0, file: 0 },
					{ base: 'base', request: 'later', index: 1, comparison: 'originalRequest', repository: 0, file: 0 },
					{ base: 'base', request: 'later', index: 1, comparison: 'baselineToLatest', repository: 0, file: 0 },
					{ base: 'base', request: 'later', index: 1, comparison: 'requestResultToLatest', repository: 0, file: 0 },
					{ base: 'later', request: 'later', index: 0, comparison: 'originalRequest', repository: 0, file: 0 },
				],
				followUpCount: 3, aggregateMatches: true,
				cpuStatuses: [typeof process.threadCpuUsage === 'function' ? 'available' : 'unsupported'],
				reuse: [
					{ comparison: 'baselineToLatest', index: 0, elapsed: null, cpu: null },
				],
			});
		});

		test('size events distinguish accepted from rejected input and retain the originating index', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumObservationInputBytes').value(3);
			const f = fixture();
			await f.end('base');
			await f.end('later');
			const rejected = f.log.sizeObservations.find(event => event.originatingRequestId === 'base' && event.phase === 'budgetRejection')!;
			const notStarted = f.log.computeObservations.find(event => event.originatingRequestId === 'base' && event.observationIndex === 1 && event.phase === 'file' && !event.computationStarted)!;
			assert.deepStrictEqual({
				rejected: {
					base: rejected.originatingRequestId, request: rejected.observationRequestId, index: rejected.observationIndex,
					fileBytes: rejected.fileInputBytes, accepted: rejected.observationInputBytes, proposed: rejected.proposedObservationInputBytes,
				},
				compute: { status: notStarted.status, elapsed: notStarted.elapsedMs, cpu: notStarted.cpuTotalMs },
				retirement: f.log.sizeObservations.filter(event => event.originatingRequestId === 'base' && event.phase === 'retirement').map(event => ({
					index: event.observationIndex, reason: event.reason,
				})),
			}, {
				rejected: { base: 'base', request: 'later', index: 1, fileBytes: 2, accepted: 2, proposed: 4 },
				compute: { status: 'budgetRejected', elapsed: null, cpu: null },
				retirement: [{ index: 1, reason: 'budgetRejected' }],
			});
		});

		test('eviction logs retirement once using the last associated request/index', async () => {
			const f = fixture();
			await f.end('one', 'one-chat');
			await f.end('two', 'two-chat');
			f.context.evict('one-chat');
			f.context.evict('two-chat');
			f.context.evict('two-chat');
			assert.deepStrictEqual({
				retirements: f.log.sizeObservations.filter(event => event.phase === 'retirement').map(event => ({
					base: event.originatingRequestId, index: event.observationIndex, reason: event.reason,
				})),
			}, {
				retirements: [
					{ base: 'one', index: 0, reason: 'stateDisposed' },
					{ base: 'two', index: 0, reason: 'stateDisposed' },
				],
			});
		});

		test('missing metadata remains unavailable without retained-state accounting', async () => {
			const f = fixture();
			f.git.getBlobSize.resolves(undefined);
			await f.end('missing');
			const missing = f.log.sizeObservations.find(event => event.phase === 'inputCheck')!;
			assert.deepStrictEqual({
				input: missing.fileInputBytes, accepted: missing.observationInputBytes, status: missing.status,
				compute: f.log.computeObservations.find(event => event.phase === 'file')?.computationStarted,
				phases: [...new Set(f.log.sizeObservations.map(event => event.phase))],
			}, { input: null, accepted: 0, status: 'failed', compute: false, phases: ['inputCheck', 'fileConstruction', 'observation'] });
		});

		test('failed blob loading records an explicit error and eviction retires the tracker', async () => {
			const f = fixture();
			f.git.showBlob.rejects(new Error('blob failed'));
			await f.end('failed');
			f.context.evict('chat');
			assert.deepStrictEqual({
				fileStatus: f.log.computeObservations.find(event => event.phase === 'file')?.status,
				errors: f.log.characterObservations[0].diffs?.originalRequest.errors,
				retirements: f.log.sizeObservations.filter(event => event.phase === 'retirement').map(event => event.reason),
			}, { fileStatus: 'failed', errors: ['Failed to materialize file:///repo/file: blob failed'], retirements: ['stateDisposed'] });
		});

		test('diagnostics work with survival disabled and never capture checkpoints or compute diffs', async () => {
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '0';
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS = '1';
			const f = fixture();
			const checkpoint = sinon.spy(f.checkpoint, 'getTurnStartCheckpointState');
			f.begin('disabled');
			f.contribution.dispose();
			assert.deepStrictEqual({
				phases: f.log.diagnostics.map(record => [record.phase, record.engine]),
				checkpoints: checkpoint.callCount, gitCalls: f.git.computeFileDiffsBetweenRefs.callCount,
				survival: f.log.characterObservations.length,
			}, {
				phases: [['lifecycle', 'disabled'], ['window', 'disabled'], ['lifecycle', 'disabled']],
				checkpoints: 0, gitCalls: 0, survival: 0,
			});
		});

		test('diagnostics correlate each observation with its queued turn-end batch', async () => {
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS = '1';
			const f = fixture();
			const first = f.log.whenDiagnosticTaskEnds('base');
			await f.end('base');
			await first;
			const next = f.log.whenDiagnosticTaskEnds('later');
			await f.end('later');
			await next;
			const tasks = f.log.diagnostics.filter(record => record.phase === 'task').filter(record => record.status === 'completed');
			const observations = f.log.diagnostics.filter(record => record.phase === 'observation');
			const drains = f.log.diagnostics.filter(record => record.phase === 'drain');
			assert.deepStrictEqual({
				tasks: tasks.map(record => [record.requestId, record.taskKind]),
				observations: observations.map(record => [record.originatingRequestId, record.observationRequestId, record.observationIndex, record.status]),
				joined: observations.every(record => tasks.some(task => task.taskId === record.taskId && task.taskKind === 'turnEnd' && task.requestId === record.observationRequestId)),
				lastDrain: drains.at(-1)?.pendingTaskCount,
				engines: [...new Set(f.log.diagnostics.map(record => record.engine))],
			}, {
				tasks: [['base', 'turnStart'], ['base', 'turnEnd'], ['later', 'turnStart'], ['later', 'turnEnd']],
				observations: [['base', 'base', 0, 'completed'], ['base', 'later', 1, 'completed'], ['later', 'later', 0, 'completed']],
				joined: true, lastDrain: 0, engines: ['worker-hybrid'],
			});
		});

		test('diagnostics distinguish budget-rejected observations from completed orchestration tasks', async () => {
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS = '1';
			sinon.stub(requestDiffSurvivalLimits, 'maximumObservationInputBytes').value(1);
			const f = fixture();
			const ended = f.log.whenDiagnosticTaskEnds('rejected');
			await f.end('rejected');
			await ended;
			assert.deepStrictEqual({
				observations: f.log.diagnostics.filter(record => record.phase === 'observation').map(record => record.status),
				tasks: f.log.diagnostics.filter(record => record.phase === 'task').filter(record => record.status !== 'queued' && record.status !== 'started').map(record => record.status),
			}, { observations: ['budgetRejected'], tasks: ['completed', 'completed'] });
		});

		test('diagnostics settle cancelled queued work after chat eviction without reviving tracking', async () => {
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_DIAGNOSTICS = '1';
			const f = fixture();
			const entered = new DeferredPromise<void>();
			const release = new DeferredPromise<void>();
			f.checkpoint.getTurnStartCheckpointState = async () => {
				entered.complete();
				await release.p;
				return [{ repository: URI.file('/repo'), tree: 'before' }];
			};
			const ended = f.log.whenDiagnosticTaskEnds('evicted');
			f.begin('evicted');
			await entered.p;
			f.context.evict('chat');
			release.complete();
			await ended;
			assert.deepStrictEqual({
				statuses: f.log.diagnostics.filter(record => record.phase === 'task').filter(record => record.status === 'cancelled').map(record => record.taskKind),
				observations: f.log.characterObservations.length,
				drained: f.log.diagnostics.some(record => record.phase === 'drain'),
			}, { statuses: ['turnStart', 'turnEnd'], observations: 0, drained: true });
		});

		test('without diagnostic opt-in there are no diagnostic events', async () => {
			const f = fixture();
			await f.end('base');
			assert.deepStrictEqual(f.log.diagnostics, []);
		});

		test('disabled experiment emits no compute or size events and does no extra work', async () => {
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '0';
			const f = fixture();
			f.begin('disabled');
			await timeout(0);
			assert.deepStrictEqual({
				survival: f.log.characterObservations, compute: f.log.computeObservations, sizes: f.log.sizeObservations,
				gitCalls: f.git.computeFileDiffsBetweenRefs.callCount,
			}, { survival: [], compute: [], sizes: [], gitCalls: 0 });
		});

		test('retires at the follow-up horizon before admitting the next origin', async () => {
			sinon.stub(requestDiffSurvivalLimits, 'maximumFollowUpCount').value(1);
			const f = fixture();
			const fileDiffs = f.git.computeFileDiffsBetweenRefs;
			fileDiffs.callsFake(async (_repository: URI, options: { fromRef: string; toRef: string }) =>
				options.fromRef.replace('-start', '') === options.toRef.replace('-end', '') ? [{
					after: { uri: 'file:///repo/file', content: { uri: 'after' } }, diff: { added: 1, removed: 0 },
				}] : []);
			await f.end('first');
			await f.end('second');
			assert.deepStrictEqual(f.log.characterObservations.map(record => ({
				origin: record.originatingRequestId, status: record.status, index: record.observationIndex, final: record.isFinalObservation,
			})), [
				{ origin: 'first', status: 'measured', index: 0, final: false },
				{ origin: 'first', status: 'measured', index: 1, final: true },
				{ origin: 'second', status: 'measured', index: 0, final: false },
			]);
		});
	});
});

function observationShape(observation: {
	schemaVersion: number;
	originatingRequestId: string;
	observationRequestId: string;
	baseModel: string | null;
	observationModel: string | null;
	baseStartTimestamp: string;
	baseEndTimestamp: string;
	observationTimestamp: string;
	observationBoundary: string;
	observationIndex: number;
	states?: object;
	diffs: { originalRequest: object };
}) {
	const isoTimestamps = [observation.baseStartTimestamp, observation.baseEndTimestamp, observation.observationTimestamp];
	return {
		schemaVersion: observation.schemaVersion,
		originatingRequestId: observation.originatingRequestId,
		observationRequestId: observation.observationRequestId,
		baseModel: observation.baseModel,
		observationModel: observation.observationModel,
		observationBoundary: observation.observationBoundary,
		observationIndex: observation.observationIndex,
		hasIsoTimestamps: isoTimestamps.every(timestamp => new Date(timestamp).toISOString() === timestamp),
		baseTimestampsOrdered: observation.baseStartTimestamp <= observation.baseEndTimestamp,
		indexZeroTimestampMatchesBaseEnd: observation.observationIndex !== 0 || observation.observationTimestamp === observation.baseEndTimestamp,
		hasStates: observation.states !== undefined,
		diffKeys: Object.keys(observation.diffs.originalRequest),
	};
}

class ObservationLogService extends NullLogService {
	readonly firstObservation = new DeferredPromise<string>();
	readonly secondObservation = new DeferredPromise<string>();

	override info(message: string): void {
		const prefix = '[RequestCharacterDiffSurvivalObservation] ';
		if (!message.startsWith(prefix)) {
			return;
		}
		const json = message.slice(prefix.length);
		if (!this.firstObservation.isSettled) {
			this.firstObservation.complete(json);
		} else if (!this.secondObservation.isSettled) {
			this.secondObservation.complete(json);
		}
	}
}

interface IRecordedObservation {
	readonly schemaVersion: number;
	readonly chatId: string;
	readonly complete: boolean;
	readonly originatingRequestId: string;
	readonly originalRequestUsedEditTool: boolean | null;
	readonly observationRequestId: string;
	readonly observationIndex: number;
	readonly maximumObservationCount: number;
	readonly maximumFollowUpCount: number;
	readonly isFinalObservation: boolean;
	readonly baseModel: string | null;
	readonly observationModel: string | null;
	readonly baseStartTimestamp: string;
	readonly baseEndTimestamp: string;
	readonly observationTimestamp: string;
	readonly observationBoundary: string;
	readonly diffs?: { readonly originalRequest: object };
}

interface IRecordedCharacterObservation extends IRecordedObservation {
	readonly storageStrategy: string;
	readonly unit: string;
	readonly complete: boolean;
	readonly survival: ReturnType<typeof computeRequestCharacterDiffSurvivalMetric>;
	readonly status: 'measured' | 'budgetExceeded' | 'unavailable' | 'skipped';
	readonly skipReason?: string;
	readonly hashChange: number | null;
	readonly trackedFileCount: number;
	readonly terminalReason?: string;
	readonly unavailableReason?: string;
	readonly fileInputBudgetExceeded: number;
	readonly observationInputBudgetExceeded: number;
	readonly budgetDiagnostics?: RequestDiffSurvivalBudgetError['diagnostics'];
	readonly diffs?: {
		readonly originalRequest: IRequestCharacterRepositoryDiff;
		readonly baselineToLatest: IRequestCharacterRepositoryDiff;
		readonly requestResultToLatest: IRequestCharacterRepositoryDiff;
	};
}

interface IRecordedComputeObservation {
	readonly schemaVersion: number;
	readonly storageStrategy: string;
	readonly originatingRequestId: string;
	readonly observationRequestId: string;
	readonly observationIndex: number;
	readonly phase: string;
	readonly status: string;
	readonly comparisonKind?: string;
	readonly repositoryIndex?: number;
	readonly fileIndex?: number;
	readonly computationStarted?: boolean;
	readonly startedFileCount: number;
	readonly elapsedMs: number | null;
	readonly cpuMeasurementStatus: string;
	readonly cpuTotalMs: number | null;
}

interface IRecordedSizeObservation extends IRequestDiffSurvivalSizeDetails {
	readonly schemaVersion: number;
	readonly storageStrategy: string;
	readonly originatingRequestId: string;
	readonly observationRequestId: string;
	readonly observationIndex: number;
	readonly observationInputBytes: number;
}

class RecordingObservationLogService extends NullLogService {
	readonly diagnostics: RequestDiffSurvivalDiagnosticRecord[] = [];
	readonly characterObservations: IRecordedCharacterObservation[] = [];
	readonly computeObservations: IRecordedComputeObservation[] = [];
	readonly sizeObservations: IRecordedSizeObservation[] = [];
	private readonly _requestEnds = new Map<string, DeferredPromise<void>>();
	private readonly _expiries = new Map<string, DeferredPromise<void>>();
	private readonly _computeEnds = new Map<string, DeferredPromise<void>>();
	private readonly _diagnosticTaskEnds = new Map<string, DeferredPromise<void>>();
	private readonly _retirements = new Map<string, DeferredPromise<void>>();

	whenRetires(requestId: string): Promise<void> {
		const retired = new DeferredPromise<void>();
		this._retirements.set(requestId, retired);
		return retired.p;
	}

	whenDiagnosticTaskEnds(requestId: string, taskKind = 'turnEnd'): Promise<void> {
		const ended = new DeferredPromise<void>();
		this._diagnosticTaskEnds.set(`${taskKind}:${requestId}`, ended);
		return ended.p;
	}

	whenComputeEnds(requestId: string): Promise<void> {
		const ended = new DeferredPromise<void>();
		this._computeEnds.set(requestId, ended);
		return ended.p;
	}

	whenExpires(requestId: string): Promise<void> {
		const expired = new DeferredPromise<void>();
		this._expiries.set(requestId, expired);
		return expired.p;
	}

	whenRequestEnds(requestId: string): Promise<void> {
		const ended = new DeferredPromise<void>();
		this._requestEnds.set(requestId, ended);
		return ended.p;
	}

	override info(message: string): void {
		if (message.startsWith(RequestDiffSurvivalDiagnostics.logPrefix)) {
			const record: RequestDiffSurvivalDiagnosticRecord = JSON.parse(message.slice(RequestDiffSurvivalDiagnostics.logPrefix.length));
			this.diagnostics.push(record);
			if (record.phase === 'task' && record.status !== 'queued' && record.status !== 'started') {
				const key = `${record.taskKind}:${record.requestId}`;
				this._diagnosticTaskEnds.get(key)?.complete();
				this._diagnosticTaskEnds.delete(key);
			}
			return;
		}
		if (message.startsWith(RequestDiffSurvivalCostObservation.computeLogPrefix)) {
			const observation: IRecordedComputeObservation = JSON.parse(message.slice(RequestDiffSurvivalCostObservation.computeLogPrefix.length));
			this.computeObservations.push(observation);
			if (observation.phase === 'observation') {
				this._computeEnds.get(observation.originatingRequestId)?.complete();
				this._computeEnds.delete(observation.originatingRequestId);
			}
			return;
		}
		if (message.startsWith(RequestDiffSurvivalCostObservation.sizeLogPrefix)) {
			const observation: IRecordedSizeObservation = JSON.parse(message.slice(RequestDiffSurvivalCostObservation.sizeLogPrefix.length));
			this.sizeObservations.push(observation);
			if (observation.phase === 'retirement') {
				this._retirements.get(observation.originatingRequestId)?.complete();
				this._retirements.delete(observation.originatingRequestId);
			}
			return;
		}
		const prefix = '[RequestCharacterDiffSurvivalObservation] ';
		if (!message.startsWith(prefix)) {
			return;
		}
		const observation: IRecordedCharacterObservation = JSON.parse(message.slice(prefix.length));
		this.characterObservations.push(observation);
		if (observation.observationBoundary === 'expiry') {
			this._expiries.get(observation.originatingRequestId)?.complete();
			this._expiries.delete(observation.originatingRequestId);
		}
		if (observation.observationIndex === 0) {
			this._requestEnds.get(observation.originatingRequestId)?.complete();
			this._requestEnds.delete(observation.originatingRequestId);
		}
	}
}

class TestExpiryScheduler extends RequestDiffSurvivalExpiryScheduler {
	private _elapsed = 0;
	private _deadline: number | undefined;

	override now(): number {
		return this._elapsed;
	}

	override schedule(delay = 0): void {
		this._deadline = this._elapsed + delay;
	}

	override cancel(): void {
		this._deadline = undefined;
	}

	override isScheduled(): boolean {
		return this._deadline !== undefined;
	}

	advance(duration: number): void {
		this._elapsed += duration;
		if (this._deadline !== undefined && this._deadline <= this._elapsed) {
			this.cancel();
			this.doRun();
		}
	}
}

class TestLifetimeContribution extends EnrolledRequestDiffSurvivalContribution {
	protected override _createExpiryScheduler(runner: () => void): RequestDiffSurvivalExpiryScheduler {
		return new TestExpiryScheduler(runner, 0);
	}

	get clock(): TestExpiryScheduler {
		assert.ok(this._expiryScheduler instanceof TestExpiryScheduler);
		return this._expiryScheduler;
	}
}

type MementoSegment = string | boolean | number;

class TestContributionContext implements IAgentHostChatContributionContext {
	readonly contributionId = RequestDiffSurvivalContribution.id;
	private readonly _values = new Map<string, ISettableObservable<unknown>>();
	private readonly _cleanups = new Map<string, { resource: ProtocolURI; dispose: () => void }>();

	snapshot(): string {
		return JSON.stringify([...this._values.values()].map(value => value.get()), (key, value) =>
			key === '_logService' ? undefined : value instanceof Map || value instanceof Set ? [...value] : value);
	}

	memento<T, TExtra extends readonly MementoSegment[]>(
		key: IChatMementoKey<T, TExtra> | ISessionMementoKey<T, TExtra>,
		resource: ProtocolURI,
		...extra: TExtra
	): ISettableObservable<T> {
		const identity = JSON.stringify([key.scope, key.debugName, resource, ...extra]);
		const existing = this._values.get(identity);
		if (existing) {
			return existing as ISettableObservable<T>;
		}
		const value = observableValue(this, key.create());
		this._values.set(identity, value as ISettableObservable<unknown>);
		this._cleanups.set(identity, { resource, dispose: () => key.dispose?.(value.get()) });
		return value;
	}

	deleteMemento<T, TExtra extends readonly MementoSegment[]>(
		key: IChatMementoKey<T, TExtra> | ISessionMementoKey<T, TExtra>,
		resource: ProtocolURI,
		...extra: TExtra
	): void {
		const identity = JSON.stringify([key.scope, key.debugName, resource, ...extra]);
		const cleanup = this._cleanups.get(identity);
		this._values.delete(identity);
		this._cleanups.delete(identity);
		cleanup?.dispose();
	}

	evict(resource: ProtocolURI): void {
		for (const [identity, cleanup] of this._cleanups) {
			if (cleanup.resource === resource) {
				this._values.delete(identity);
				this._cleanups.delete(identity);
				cleanup.dispose();
			}
		}
	}
}
