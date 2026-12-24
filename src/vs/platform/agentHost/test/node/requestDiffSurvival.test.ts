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
import { createNoopGitService as createBaseGitService } from '../common/sessionTestHelpers.js';
import { type computeRequestCharacterDiffSurvivalMetric, type IRequestCharacterRepositoryDiff } from '../../node/chatContributions/requestDiffSurvival/requestCharacterDiffSurvival.js';
import { InProcessDiffComputeService } from './inProcessDiffComputeService.js';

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
	let previousEnabled: string | undefined;
	setup(() => {
		previousEnabled = process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
		process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '1';
	});
	teardown(() => {
		sinon.restore();
		if (previousEnabled === undefined) {
			delete process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG;
		} else {
			process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = previousEnabled;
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

	function fixture(repositories: readonly URI[] = [URI.file('/repo')], lifetime = false, provider?: string) {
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
			getTurnCheckpointPair: async (_session, _chat, turnId) => ({ parent: `${turnId}-start`, current: `${turnId}-end` }),
		} satisfies IAgentHostCheckpointService;
		const Contribution = lifetime ? TestLifetimeContribution : EnrolledRequestDiffSurvivalContribution;
		const diffService = new InProcessDiffComputeService();
		const contribution = disposables.add(new Contribution(context, log, checkpoint, git, createStateManager(provider), diffService));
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
			const f = fixture(undefined, false, scenario.provider);
			const start = new DeferredPromise<void>();
			const captureStart = f.checkpoint.getTurnStartCheckpointState;
			f.checkpoint.getTurnStartCheckpointState = async (...args) => {
				await start.p;
				return captureStart(...args);
			};
			const dispatch = (action: ChatAction, channel = 'chat', rejected = false) => f.contribution.onDidDispatchAction({
				session: 'session', channel, action, rejectionReason: rejected ? 'rejected' : undefined,
			});
			const requestMeta = { 'vscode.toolRequest': { chat: 'chat', turnId: 'base' } };
			const completion = (executed: boolean | undefined): ChatAction => ({
				type: ActionType.ChatToolCallComplete, toolCallId: 'tool', turnId: 'child-turn',
				result: { success: !scenario.failed, pastTenseMessage: 'finished' },
				_meta: { ...requestMeta, 'vscode.editToolExecution': executed },
			});
			f.send('base');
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
				f.contribution.onTurnEnd({
					session: 'session', channel: 'chat', turnId: 'base',
					reason: { kind: 'error', error: { errorType: 'requestFailed', message: 'retry' }, resumable: true },
				});
			}
			const ended = f.finish('base');
			start.complete();
			await ended;
			const laterEnded = f.log.whenRequestEnds('later');
			f.send('later');
			dispatch(completion(true), 'grandchild');
			f.contribution.onTurnEnd({ session: 'session', channel: 'chat', turnId: 'later', reason: { kind: 'cancelled' } });
			await laterEnded;
			assert.deepStrictEqual(f.log.characterObservations.map(record => [record.originatingRequestId, record.originalRequestUsedEditTool]), [
				['base', scenario.expected], ['base', scenario.expected], ['later', scenario.provider === 'codex' ? null : false],
			]);
		});
	}

	for (const scenario of [
		{ name: 'inherited', explicit: undefined, effective: 'kimi-k3', expected: 'kimi-k3' },
		{ name: 'explicit override', explicit: 'gpt-5', effective: 'kimi-k3', expected: 'gpt-5' },
		{ name: 'unknown', explicit: undefined, effective: undefined, expected: null },
	]) {
		test(`captures effective model metadata at the request boundary: ${scenario.name}`, async () => {
			const f = fixture();
			const effectiveModel = scenario.effective === undefined ? undefined : { id: scenario.effective };
			f.contribution.onOutgoingTurn({
				session: 'session', chat: 'chat', turnId: 'base', effectiveModel,
				message: { text: 'base', origin: { kind: MessageKind.User }, model: scenario.explicit === undefined ? undefined : { id: scenario.explicit } },
			});
			if (effectiveModel) {
				effectiveModel.id = 'changed-after-boundary';
			}
			await f.finish('base');
			f.contribution.onOutgoingTurn({
				session: 'session', chat: 'chat', turnId: 'later', effectiveModel: { id: 'later-model' },
				message: { text: 'later', origin: { kind: MessageKind.User } },
			});
			await f.finish('later');
			assert.deepStrictEqual(f.log.characterObservations.map(record => [record.originatingRequestId, record.observationRequestId, record.baseModel, record.observationModel]), [
				['base', 'base', scenario.expected, scenario.expected],
				['base', 'later', scenario.expected, 'later-model'],
				['later', 'later', 'later-model', 'later-model'],
			]);
		});
	}

	test('observes only request ends and stops each originating request after ten follow-ups', async () => {
		const f = fixture();
		f.git.computeFileDiffsBetweenRefs.resolves([]);
		const startOnlyWork: number[][] = [];
		for (let index = 0; index < 12; index++) {
			const turnId = `request-${index}`;
			const work = [f.log.characterObservations.length, f.git.computeFileDiffsBetweenRefs.callCount];
			f.send(turnId);
			await timeout(0);
			startOnlyWork.push([f.log.characterObservations.length - work[0], f.git.computeFileDiffsBetweenRefs.callCount - work[1]]);
			await f.finish(turnId);
		}
		assert.deepStrictEqual({
			startOnlyWork,
			base: f.log.characterObservations.filter(record => record.originatingRequestId === 'request-0').map(record => ({
				index: record.observationIndex, maximum: record.maximumObservationCount, final: record.isFinalObservation,
				boundary: record.observationBoundary, ratio: record.survival.ratio,
			})),
			lastBoundaryRecords: f.log.characterObservations.filter(record => record.observationRequestId === 'request-11').length,
		}, {
			startOnlyWork: Array.from({ length: 12 }, () => [0, 0]),
			base: Array.from({ length: 11 }, (_, index) => ({ index, maximum: 11, final: index === 10, boundary: 'requestEnd', ratio: null })),
			lastBoundaryRecords: 11,
		});
	});

	test('keeps follow-up horizons separate between chats', async () => {
		const f = fixture();
		f.git.computeFileDiffsBetweenRefs.resolves([]);
		for (const [index, chat] of ['first', 'second', 'first'].entries()) {
			await f.end(`request-${index}`, chat);
		}
		assert.deepStrictEqual(f.log.characterObservations.map(record => [record.chatId, record.originatingRequestId, record.observationRequestId, record.observationIndex]), [
			['first', 'request-0', 'request-0', 0],
			['second', 'request-1', 'request-1', 0],
			['first', 'request-0', 'request-2', 1],
			['first', 'request-2', 'request-2', 0],
		]);
	});

	test('logs only character diffs and reports incomplete calculations explicitly', async () => {
		const f = fixture();
		const text = (ref: string) => VSBuffer.fromString(ref.endsWith('-start') ? 'base' : 'base中文');
		f.git.computeFileDiffsBetweenRefs.resolves([{
			before: { uri: 'file:///repo/file', content: { uri: 'before' } },
			after: { uri: 'file:///repo/file', content: { uri: 'after' } },
			diff: { added: 1, removed: 1 },
		}]);
		f.git.getBlobSize.callsFake(async (_repository: URI, ref: string) => text(ref).byteLength);
		f.git.showBlob.callsFake(async (_repository: URI, ref: string) => text(ref));
		await f.end('request');
		const character = f.log.characterObservations[0];
		assert.deepStrictEqual({
			blobReads: f.git.showBlob.callCount, unit: character.unit, complete: character.complete,
			survival: character.survival, ranges: character.diffs!.originalRequest.files[0].plus,
		}, {
			blobReads: 2, unit: 'utf16CodeUnit', complete: true,
			survival: { survivingAdditions: 2, survivingDeletions: 0, totalAdditions: 2, totalDeletions: 0, totalSurviving: 2, totalEdits: 2, ratio: 1 },
			ranges: [{ path: 'file:///repo#file', offset: 4, length: 2, text: '中文' }],
		});
		f.git.showBlob.resolves(undefined);
		await f.end('blob-error');
		const incomplete = f.log.characterObservations.find(record => record.originatingRequestId === 'blob-error')!;
		assert.deepStrictEqual([incomplete.complete, incomplete.diffs!.originalRequest.errors.length > 0], [false, true]);
	});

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
			switched: f.log.characterObservations.filter(record => record.observationRequestId === 'switched').map(record => record.originatingRequestId),
			headReads: resolutions.args.filter(([, expression]) => expression === 'HEAD').length,
		}, { baseFlags: [0, 1, 1], switched: ['switched'], headReads: 8 });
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
		const f = fixture();
		const blocked = new DeferredPromise<void>();
		const entered = new DeferredPromise<void>();
		f.checkpoint.getTurnStartCheckpointState = async () => {
			entered.complete();
			await blocked.p;
			return [{ repository: URI.file('/repo'), tree: 'before' }];
		};
		f.begin('base');
		await entered.p;
		f.contribution.attribution.isEnabled = false;
		f.contribution.attribution.disabled.fire();
		blocked.complete();
		// The same chat queue runs the re-enabled request only after the cancelled one settles.
		f.contribution.attribution.isEnabled = true;
		await f.end('after');
		assert.deepStrictEqual(f.log.characterObservations.map(record => record.originatingRequestId), ['after']);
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
			schema: [followUp.schemaVersion, followUp.storageStrategy],
		}, {
			resolutions: ['HEAD', 'HEAD', 'base-end^{tree}', 'HEAD', 'HEAD', 'later-end^{tree}'],
			pairs: [['base-start', 'b-tree'], ['base-start', 'c-tree'], ['b-tree', 'c-tree'], ['later-start', 'c-tree']],
			sameOriginal: initial, ready: true, retainsDiff: false, cohortRetained: true,
			schema: [7, 'checkpointIds'],
		});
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

	for (const outcome of ['timedOut', 'transportFailed'] as const) {
		test(`worker ${outcome} terminates unavailable and retires tracking`, async () => {
			const f = fixture();
			const compute = sinon.stub(f.diffService, 'computeSurvivalDiff');
			if (outcome === 'transportFailed') {
				compute.rejects(new Error('worker exited'));
			} else {
				compute.resolves({ status: outcome, error: 'computation failed' });
			}
			await f.end('base');
			await f.end('later');
			assert.deepStrictEqual({
				observations: f.log.characterObservations.filter(record => record.originatingRequestId === 'base').map(record => ({
					status: record.status, complete: record.complete, reason: record.unavailableReason, final: record.isFinalObservation,
					survival: Object.values(record.survival), hasDiffs: Object.hasOwn(record, 'diffs'),
				})),
			}, {
				observations: [{
					status: 'unavailable', complete: false, reason: 'computationFailed', final: true,
					survival: [-1, -1, -1, -1, -1, -1, -1], hasDiffs: false,
				}],
			});
		});
	}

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

		test('expires at the exact idle deadline without another request', async () => {
			const f = lifetimeFixture();
			await f.end('base');
			const expired = f.log.whenExpires('base');
			f.clock.advance(requestDiffSurvivalLimits.idleExpiryMs - 1);
			assert.deepStrictEqual([f.log.characterObservations.length, f.capture.callCount], [1, 0]);
			f.clock.advance(1);
			await expired;
			const record = f.log.characterObservations[1];
			const comparisonRefs = f.git.computeFileDiffsBetweenRefs.getCalls().slice(1).map(call => call.args[1]);
			assert.deepStrictEqual({
				record: expiryShape(record), captures: f.capture.callCount,
				refs: comparisonRefs.map(ref => [ref.fromRef, ref.toRef]),
			}, {
				record: {
					index: 1, request: 'base', boundary: 'expiry', final: true, status: 'measured',
					reason: 'idleExpired', unavailable: undefined, complete: true, ratio: 1
				},
				captures: 1, refs: [['base-start', 'base-end'], ['base-start', 'expiry-tree'], ['base-end', 'expiry-tree']],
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
					scheduled: f.clock.isScheduled(),
				}, {
					status: 'unavailable', unavailable: 'captureFailed', survival: [-1, -1, -1, -1, -1, -1, -1],
					diffs: undefined, scheduled: false
				});
			});
		}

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
					scheduled: f.clock.isScheduled(),
				}, { records: 1, captures: disposal === 'capturing' ? 1 : 0, scheduled: false });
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
		}, {
			record: { ...terminal, flags: [0, 1] }, reads: 0, computations: 0,
			diagnostics: { fileInputBytes: 2, observationInputBytes: 6 },
		});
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
		}, { terminal: { ...terminal, flags: [1, 0] }, reads: 0, computations: 0 });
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
		}, {
			status: 'measured', complete: true, order: ['size', 'size', 'size', 'blob', 'blob', 'blob', 'size', 'blob'],
		});
	});

	test('disabled experiment records nothing and does no Git work', async () => {
		process.env.VSCODE_AGENT_HOST_REQUEST_DIFF_SURVIVAL_LOG = '0';
		const f = fixture();
		f.begin('disabled');
		await timeout(0);
		assert.deepStrictEqual({
			survival: f.log.characterObservations, gitCalls: f.git.computeFileDiffsBetweenRefs.callCount,
		}, { survival: [], gitCalls: 0 });
	});
});

interface IRecordedCharacterObservation {
	readonly schemaVersion: number;
	readonly chatId: string;
	readonly complete: boolean;
	readonly originatingRequestId: string;
	readonly originalRequestUsedEditTool: boolean | null;
	readonly observationRequestId: string;
	readonly observationIndex: number;
	readonly maximumObservationCount: number;
	readonly isFinalObservation: boolean;
	readonly baseModel: string | null;
	readonly observationModel: string | null;
	readonly observationBoundary: string;
	readonly storageStrategy: string;
	readonly unit: string;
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

class RecordingObservationLogService extends NullLogService {
	readonly characterObservations: IRecordedCharacterObservation[] = [];
	private readonly _requestEnds = new Map<string, DeferredPromise<void>>();
	private readonly _expiries = new Map<string, DeferredPromise<void>>();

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
