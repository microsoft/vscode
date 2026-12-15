/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IWorktreeEntry } from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { IAgentUsage, IToolCall } from './actionPlatformAgents.js';
import { buildBriefing, estimateTokens, IBriefingNote, memorySection, parseContextUpdates } from './actionPlatformBriefing.js';
import { ITaskDefaults } from './actionPlatformDefaults.js';
import { buildReviewPrompt, parseReleaseVersion, parseReviewResult } from './actionPlatformAutomation.js';
import { CiState, ciStateOf, IActionPlatformPipelineRun, latestRunFor } from './actionPlatformPipelines.js';
import { budgetStatus } from './contextEngine/budgets.js';
import { createCheckpoint, ICheckpointPort, restoreCheckpoint } from './contextEngine/checkpoints.js';
import { EMPTY_MEMORY, IMemoryPort, pruneMemory, rememberFact, renderMemory } from './contextEngine/memory.js';
import { optimizeOutput } from './contextEngine/outputOptimizer.js';
import { IRouteCandidate, routeTask } from './contextEngine/router.js';
import { IInitiative, initiativeBriefingSection } from './actionPlatformInitiatives.js';
import { IStageRecord, ITask, ITaskApp, LANE_STAGES, LaneStage, LaneStatus, TaskErrorKind, initiativeSiblingLanes, laneDependencyState, pipelineStopsBefore } from './actionPlatformTasks.js';

export const PROTECTED_BRANCHES = ['main', 'master', 'develop'];

function agentFailureMessage(resultText: string, lastLines: readonly string[], denied: IToolCall | undefined): string {
	if (resultText.trim()) {
		return `The agent failed: ${resultText}`.slice(0, 4000);
	}

	if (denied) {
		const detail = typeof denied.input.command === 'string' ? denied.input.command : JSON.stringify(denied.input);

		return `The agent failed: permission for ${denied.name} was not granted (${detail.slice(0, 300)}). Allow it and retry, or set the permission policy to allowAll.`;
	}

	const readable = lastLines.filter(line => !line.trimStart().startsWith('{"type":"system"') && !line.trimStart().startsWith('{"type":"stream_event"'));

	return `The agent failed: ${readable.slice(-20).join('\n') || 'the process ended without a result'}`.slice(0, 4000);
}

const NO_CHANGES_MARKER = /NO_CHANGES_NEEDED:.*/;
const NEEDS_USER_MARKER = /^\s*`?NEEDS_USER:[ \t]*(?<reason>[^`\n]*)/gm;

function preflightSection(issueNumber: number): string {
	return [
		'# Before you change anything',
		'',
		`Analyze issue #${issueNumber} first and write your findings in your first message:`,
		'',
		'1. Read the issue body and every comment on it; comments can change or narrow the request.',
		`2. Check whether a pull request already exists for it (open, draft or merged): \`gh pr list --state all --search "${issueNumber} in:title,body"\`.`,
		'3. Check whether the code already fixes it: look at the default branch and recent commits for the behavior the issue asks for.',
		'4. Read the app context notes and the repository README for conventions that apply.',
		'',
		'If a pull request already covers the issue or the behavior already exists, do not duplicate it: make no changes, explain what you found and end your final message with a line `NO_CHANGES_NEEDED: <reason>`. Otherwise continue with the task.',
	].join('\n');
}

export class TaskEngineError extends Error {

	constructor(readonly kind: TaskErrorKind, message: string, readonly blocked = false) {
		super(message);
		this.name = 'TaskEngineError';
	}
}

export function errorKindForStatus(status: number): TaskErrorKind {
	if (status === 401) {
		return 'auth';
	}

	if (status === 403) {
		return 'scope';
	}

	if (status === 409) {
		return 'conflict';
	}

	return 'platform';
}

export function laneStatusFor(kind: TaskErrorKind, blocked: boolean): LaneStatus {
	if (kind === 'user') {
		return 'stopped';
	}

	if (blocked || kind === 'scope' || kind === 'tests' || kind === 'ci' || kind === 'policy' || kind === 'conflict') {
		return 'blocked';
	}

	return 'failed';
}

export function slugify(text: string, max = 50): string {
	const slug = text
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	const cut = slug.slice(0, max).replace(/-+$/, '');

	return cut || 'task';
}

export function branchName(pattern: string, issue: number | undefined, title: string, taken: readonly string[] = []): string {
	const withIssue = issue === undefined ? pattern.replace(/\{issue\}[-_/]?/, '') : pattern.replace('{issue}', String(issue));
	const base = withIssue.replace('{slug}', slugify(title));
	let name = base;
	let index = 2;

	while (taken.includes(name)) {
		name = `${base}-${index++}`;
	}

	return name;
}

const CONVENTIONAL = /^(?<type>feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([\w ./-]+\))?!?: \S.*/;

export function isConventionalCommit(subject: string): boolean {
	return CONVENTIONAL.test(subject.trim());
}

const AI_ATTRIBUTION = [/Generated with \[?Claude Code/i, /Co-Authored-By:.*(Claude|Anthropic|noreply@anthropic)/i, /\u{1F916}.*Generated/u];

/**
 * Removes AI attribution lines and trailing blank lines from a commit message or pull request text.
 */
export function stripAiAttribution(text: string): string {
	const lines = text.split('\n').filter(line => !AI_ATTRIBUTION.some(pattern => pattern.test(line)));

	while (lines.length && !lines[lines.length - 1].trim()) {
		lines.pop();
	}

	return lines.join('\n');
}

export interface ICommit {
	readonly sha: string;
	readonly subject: string;
}

export function parseLog(output: string): ICommit[] {
	return output.split('\n').filter(Boolean).map(line => {
		const [sha, ...rest] = line.split('\t');

		return { sha, subject: rest.join('\t') };
	});
}

export interface IEngineGit {
	fetch(repo: string, branch: string): Promise<void>;
	branchExists(repo: string, branch: string, remote: boolean): Promise<boolean>;
	worktreeList(repo: string): Promise<IWorktreeEntry[]>;
	worktreeAdd(repo: string, path: string, branch: string, base: string, existing: boolean): Promise<void>;
	isDirty(repo: string, path: string): Promise<boolean>;
	log(repo: string, path: string, base: string): Promise<ICommit[]>;
	currentBranch(repo: string, path: string): Promise<string>;
	bundle(repo: string, path: string, branch: string, base: string): Promise<{ readonly bundle?: string; readonly size: number }>;
	addExclude(repo: string, entry: string): Promise<void>;
	headMessage?(path: string): Promise<string>;
	amendHead?(path: string, message: string): Promise<void>;
}

export interface IEnginePullRequest {
	readonly number: number;
	readonly url: string;
	readonly draft: boolean;
}

export interface IEngineIssuePullRequest extends IEnginePullRequest {
	readonly branch: string;
}

/**
 * What the code host says about a pull request right now.
 */
export interface IEnginePullRequestState {
	readonly state: 'open' | 'merged' | 'closed';
	readonly headBranch?: string;
	readonly headSha?: string;
}

export interface IEngineCli {
	appRef(task: ITask, appId: string): string;
	run(cwd: string, argv: readonly string[], timeoutMs: number): Promise<{ readonly code: number; readonly output: string }>;
	pullRequestMerged(task: ITask, appId: string, number: number): Promise<boolean>;
	profile?(cwd: string): Promise<string | undefined>;
	available?(cwd: string): Promise<boolean>;
}

export interface IEnginePlatform {
	canWrite(): Promise<boolean>;
	createIssue(task: ITask, appId: string, request: { title: string; body: string; labels: string[] }): Promise<{ number: number; url: string }>;
	findIssuePullRequests?(task: ITask, appId: string, issueNumber: number): Promise<readonly IEngineIssuePullRequest[]>;
	findPullRequest(task: ITask, appId: string, branch: string): Promise<IEnginePullRequest | undefined>;
	pullRequestState?(task: ITask, appId: string, number: number): Promise<IEnginePullRequestState | undefined>;
	remoteBranchExists?(task: ITask, appId: string, branch: string): Promise<boolean | undefined>;
	push(task: ITask, appId: string, request: { branch: string; bundle: string; pull_request: boolean; title?: string; body?: string; draft?: boolean }): Promise<IEnginePullRequest | undefined>;
	ciRuns(task: ITask, appId: string, branch: string): Promise<readonly IActionPlatformPipelineRun[]>;
	ciConfigured?(task: ITask, appId: string): Promise<boolean | undefined>;
	ciPrompt(task: ITask, appId: string, run: number): Promise<string>;
	contextNotes(task: ITask, appId: string): Promise<IBriefingNote[]>;
	gitflowRules(task: ITask, appId: string): Promise<string[] | undefined>;
}

export interface IEngineAgentRun {
	readonly isError: boolean;
	readonly stopped: boolean;
	readonly timedOut: boolean;
	readonly resultText: string;
	readonly transcript: string;
	readonly sessionId?: string;
	readonly usage: IAgentUsage;
	readonly lastLines: readonly string[];
	readonly allowed?: IToolCall;
	readonly denied?: IToolCall;
	readonly guardStopped?: string;
}

export interface IEngineAgentRequest {
	readonly task: ITask;
	readonly lane: ITaskApp;
	readonly worktree: string;
	readonly repo: string;
	readonly prompt: string;
	readonly resumeSessionId?: string;
	readonly allowOnce?: readonly string[];
	readonly testCommand?: readonly string[];
}

export interface IEngineAgent {
	run(request: IEngineAgentRequest, token: CancellationToken): Promise<IEngineAgentRun>;
	allowOncePattern(call: IToolCall): string;
}

export interface IEngineTests {
	command(worktree: string): Promise<readonly string[] | undefined>;
	qualityCommands(worktree: string): Promise<readonly (readonly string[])[]>;
	run(worktree: string, argv: readonly string[]): Promise<{ readonly code: number | null; readonly output: string }>;
	installCommand?(worktree: string): Promise<readonly string[] | undefined>;
}

export interface IEngineStore {
	get(id: string): ITask | undefined;
	update(id: string, change: (task: ITask) => ITask): Promise<ITask>;
}

export interface IEngineApp {
	readonly repo: string;
	readonly defaultBranch: string;
	readonly platformBranch?: string;
}

export interface IEnginePorts {
	readonly git: IEngineGit;
	readonly platform: IEnginePlatform;
	readonly agent: IEngineAgent;
	readonly tests: IEngineTests;
	readonly cli: IEngineCli;
	readonly store: IEngineStore;
	readonly checkpoints?: ICheckpointPort;
	app(task: ITask, lane: ITaskApp): IEngineApp | undefined;
	ensureCloned?(task: ITask, lane: ITaskApp): Promise<void>;
	defaults(): ITaskDefaults;
	sleep(ms: number, token: CancellationToken): Promise<void>;
	warn?(taskId: string, appId: string, message: string): void;
	readonly memory?: IMemoryPort;
	routeCandidates?(): readonly IRouteCandidate[];
	event?(taskId: string, appId: string, kind: string, text: string): void;
	initiative?(task: ITask): { readonly initiative: IInitiative; readonly tasks: readonly ITask[] } | undefined;
}

export interface ILaneChange {
	readonly taskId: string;
	readonly appId: string;
	readonly lane: ITaskApp;
}

const DELIVERY_NEXT = new Map<LaneStage, LaneStage>([
	[LaneStage.ReleaseDev, LaneStage.DeployDev],
	[LaneStage.DeployDev, LaneStage.Merge],
	[LaneStage.Merge, LaneStage.ReleaseProd],
	[LaneStage.ReleaseProd, LaneStage.DeployProd],
	[LaneStage.DeployProd, LaneStage.Merged],
]);

const MAX_AGENT_LAUNCHES = 6;
const MAX_REVIEW_ROUNDS = 3;
const CI_NO_RUN_GRACE = 5 * 60_000;

/**
 * How long a waiting stage may run, and how long it may poll the same state, before an agent analyzes it.
 */
export interface IStageLimit {
	readonly maxMinutes: number;
	readonly stallMinutes: number;
}

/**
 * Default limits of the stages that poll the outside world.
 */
export const STAGE_LIMITS: ReadonlyMap<LaneStage, IStageLimit> = new Map([
	[LaneStage.Ci, { maxMinutes: 120, stallMinutes: 30 }],
]);

const RECONCILED_STAGES: ReadonlySet<LaneStage> = new Set([LaneStage.Agent, LaneStage.Tests, LaneStage.Quality, LaneStage.Commit, LaneStage.Push, LaneStage.PullRequest, LaneStage.Ci, LaneStage.AutoReview, LaneStage.ReleaseDev, LaneStage.DeployDev, LaneStage.Merge]);

class StageWatchdog {

	private polls = 0;
	private stillPolls = 0;
	private fingerprint: string | undefined;

	constructor(private readonly limit: IStageLimit, private readonly intervalMs: number, private readonly started: number) { }

	elapsedMs(now: number): number {
		return Math.max(now - this.started, this.polls * this.intervalMs);
	}

	tick(fingerprint: string, now: number): string | undefined {
		this.polls++;
		this.stillPolls = fingerprint === this.fingerprint ? this.stillPolls + 1 : 0;
		this.fingerprint = fingerprint;

		const elapsed = Math.round(this.elapsedMs(now) / 60_000);

		if (elapsed > this.limit.maxMinutes) {
			return `it has run for ${elapsed} minutes, above its limit of ${this.limit.maxMinutes} minutes`;
		}

		if (this.stillPolls * this.intervalMs >= this.limit.stallMinutes * 60_000) {
			return `it made no progress for ${this.stillPolls} polls (${Math.round(this.stillPolls * this.intervalMs / 60_000)} minutes with the same state)`;
		}

		return undefined;
	}
}

/**
 * Why the CI stage can be skipped: the repository has no workflows, or none started within the grace period. Undefined keeps waiting; so does a backend that cannot tell.
 */
export function ciSkipReason(configured: boolean | undefined, sawRun: boolean, elapsedMs: number): string | undefined {
	if (configured === undefined || sawRun) {
		return undefined;
	}

	if (!configured) {
		return 'CI skipped: the repository has no CI workflows';
	}

	return elapsedMs > CI_NO_RUN_GRACE ? `CI skipped: no CI run started within ${CI_NO_RUN_GRACE / 60_000} minutes` : undefined;
}
const BUDGET_WARN_RATIO = 0.8;
const MEMORY_MAX_FACTS = 20;
const CHECKPOINT_STAGES: ReadonlyMap<LaneStage, LaneStage> = new Map([[LaneStage.Tests, LaneStage.Quality], [LaneStage.Quality, LaneStage.Commit]]);
export const CHECKPOINT_SKIPPED = 'skipped (checkpoint)';

/**
 * Sums the agent usage of every lane of a task.
 */
export function taskUsage(task: ITask): IAgentUsage {
	let inputTokens = 0;
	let outputTokens = 0;

	for (const lane of task.apps) {
		inputTokens += lane.usage?.inputTokens ?? 0;
		outputTokens += lane.usage?.outputTokens ?? 0;
	}

	return { inputTokens, outputTokens };
}

export class TaskEngine {

	private readonly _onDidChangeLane = new Emitter<ILaneChange>();
	readonly onDidChangeLane: Event<ILaneChange> = this._onDidChangeLane.event;

	private readonly issueLocks = new Map<string, Promise<void>>();
	private readonly bases = new Map<string, string>();
	private readonly memoryWrites = new Map<string, Promise<void>>();

	constructor(private readonly ports: IEnginePorts) { }

	dispose(): void {
		this._onDidChangeLane.dispose();
	}

	async runLane(taskId: string, appId: string, token: CancellationToken): Promise<ITaskApp> {
		try {
			const waitingFor = this.dependencyWait(taskId, appId);

			if (waitingFor) {
				return this.setLane(taskId, appId, current => ({ ...current, status: 'blocked', dependencyWait: true, blockedReason: waitingFor }));
			}

			await this.ports.ensureCloned?.(this.task(taskId), this.lane(taskId, appId)).catch(err => {
				throw new TaskEngineError('git', `The application could not be cloned into the workspace: ${err instanceof Error ? err.message : String(err)}`, true);
			});
			await this.setLane(taskId, appId, lane => ({ ...lane, status: 'running', blockedReason: undefined, dependencyWait: undefined, stage: lane.stage === LaneStage.Draft ? LaneStage.Issue : (lane.stage as string) === 'deploy' ? LaneStage.ReleaseDev : lane.stage }));

			while (!token.isCancellationRequested) {
				const lane = this.lane(taskId, appId);
				const pipeline = this.task(taskId).pipeline;
				const stopsBefore = pipeline ? pipelineStopsBefore(pipeline.preset) : undefined;
				const deliver = lane.stage === LaneStage.Review && (pipeline ? stopsBefore !== LaneStage.Review : this.deploys());

				if ((lane.stage === LaneStage.Review && !deliver) || lane.stage === LaneStage.Merged || lane.stage === stopsBefore) {
					return this.setLane(taskId, appId, current => ({ ...current, status: 'done' }));
				}

				if (pipeline?.ask?.includes(lane.stage) && !lane.approvedGates?.includes(lane.stage)) {
					return this.setLane(taskId, appId, current => ({ ...current, status: 'waiting', blockedReason: `Waiting for your approval before ${lane.stage}` }));
				}

				let next: LaneStage;

				try {
					next = await this.reconciledStage(taskId, appId, lane.stage) ?? await this.runStage(taskId, appId, lane.stage, token);
				} catch (err) {
					if (!await this.selfHeal(taskId, appId, err, token)) {
						throw err;
					}

					continue;
				}

				await this.setLane(taskId, appId, current => ({ ...current, stage: next }));
			}

			throw new TaskEngineError('user', 'Stopped');
		} catch (err) {
			const error = err instanceof TaskEngineError ? err : token.isCancellationRequested ? new TaskEngineError('user', 'Stopped') : new TaskEngineError('platform', err instanceof Error ? err.message : String(err));
			const lane = this.lane(taskId, appId);

			await this.record(taskId, appId, lane.stage, { status: 'failed', error: { kind: error.kind, message: error.message } });

			return this.setLane(taskId, appId, current => ({ ...current, status: laneStatusFor(error.kind, error.blocked), blockedReason: error.message }));
		}
	}

	private dependencyWait(taskId: string, appId: string): string | undefined {
		const task = this.task(taskId);
		const siblings = initiativeSiblingLanes(task, this.ports.initiative?.(task)?.tasks ?? []);

		return laneDependencyState(task, this.lane(taskId, appId), siblings).waitingFor;
	}

	async approveGate(taskId: string, appId: string): Promise<void> {
		const stage = this.lane(taskId, appId).stage;

		await this.setLane(taskId, appId, current => ({ ...current, approvedGates: [...current.approvedGates ?? [], stage], status: 'running', blockedReason: undefined }));
	}

	private async reconciledStage(taskId: string, appId: string, stage: LaneStage): Promise<LaneStage | undefined> {
		const { next } = await this.reconcile(taskId, appId, stage);

		if (next) {
			await this.record(taskId, appId, stage, { status: 'done' });
		}

		return next;
	}

	private async reconcile(taskId: string, appId: string, stage: LaneStage): Promise<{ readonly next?: LaneStage; readonly facts?: IEnginePullRequestState }> {
		const lane = this.lane(taskId, appId);
		const pullRequest = lane.pullRequest;

		if (!RECONCILED_STAGES.has(stage) || !pullRequest || !this.ports.platform.pullRequestState) {
			return {};
		}

		const task = this.task(taskId);
		const facts = await this.ports.platform.pullRequestState(task, appId, pullRequest.number).catch(() => undefined);

		if (!facts) {
			return {};
		}

		if (facts.state === 'merged') {
			const stopsBefore = task.pipeline ? pipelineStopsBefore(task.pipeline.preset) : undefined;
			const releases = task.pipeline ? !stopsBefore || LANE_STAGES.indexOf(stopsBefore) >= LANE_STAGES.indexOf(LaneStage.ReleaseProd) : this.deploys();
			const next = releases ? LaneStage.ReleaseProd : LaneStage.Merged;
			const reason = `Pull request #${pullRequest.number} is already merged: ${stage} is skipped and the lane moves to ${next}.`;

			await this.record(taskId, appId, stage, { status: 'running' });
			await this.record(taskId, appId, stage, { output: reason });
			await this.setLane(taskId, appId, current => current.pullRequest ? { ...current, pullRequest: { ...current.pullRequest, draft: false } } : current);
			this.ports.event?.(taskId, appId, 'reconcile', reason);

			return { next, facts };
		}

		if (facts.headBranch && lane.branch && facts.headBranch !== lane.branch) {
			throw new TaskEngineError('platform', `Pull request #${pullRequest.number} belongs to branch ${facts.headBranch}, not to this lane's branch ${lane.branch}. Find the pull request of ${lane.branch} or open one, or end with NEEDS_USER: <reason>.`);
		}

		if (facts.state === 'closed') {
			throw new TaskEngineError('platform', `Pull request #${pullRequest.number} was closed without being merged, so waiting on it would never end. Find out why it was closed, then reopen it or open a new one from ${lane.branch}, or end with NEEDS_USER: <reason> when only the developer can decide.`);
		}

		if (stage === LaneStage.Ci && lane.branch && await this.ports.platform.remoteBranchExists?.(task, appId, lane.branch).catch(() => undefined) === false) {
			throw new TaskEngineError('platform', `The branch ${lane.branch} of pull request #${pullRequest.number} no longer exists on the remote. Push it again from this worktree, or end with NEEDS_USER: <reason>.`);
		}

		return { facts };
	}

	private stallAnalysis(taskId: string, appId: string, stage: LaneStage, why: string, elapsedMs: number, facts: readonly string[]): TaskEngineError {
		const lane = this.lane(taskId, appId);
		const recent = (lane.stages ?? []).slice(-8).map(record => `- ${record.stage}: ${record.status}${record.error ? ` (${record.error.message.split('\n')[0].slice(0, 200)})` : ''}`);
		const prompt = [
			`# Stuck stage analysis`,
			'',
			`The ${stage} stage stopped waiting because ${why}.`,
			'',
			`- Elapsed: ${Math.round(elapsedMs / 60_000)} minutes`,
			`- Branch: ${lane.branch ?? 'none'}`,
			...facts.map(fact => `- ${fact}`),
			'',
			'Last stages:',
			...recent,
			'',
			'Diagnose why it is stuck (pull request state, branch, CI runs and their logs). Fix the cause yourself if you can, or end with one line `NEEDS_USER: <reason>` when only the developer can act.',
		].join('\n');

		this.ports.event?.(taskId, appId, 'analysis', `${stage} handed to the agent: ${why}`);

		return new TaskEngineError(stage === LaneStage.Ci ? 'ci' : 'platform', prompt);
	}

	private async selfHeal(taskId: string, appId: string, err: unknown, token: CancellationToken): Promise<boolean> {
		if (!(err instanceof TaskEngineError) || err.kind === 'user' || (err.blocked && err.kind !== 'git' && err.kind !== 'platform' && err.kind !== 'conflict') || token.isCancellationRequested) {
			return false;
		}

		const lane = this.lane(taskId, appId);

		if (!lane.worktreePath || !lane.branch || lane.attempt >= this.ports.defaults().maxRetries) {
			return false;
		}

		const failedStage = lane.stage;

		await this.record(taskId, appId, failedStage, { status: 'failed', error: { kind: err.kind, message: err.message } });
		await this.setLane(taskId, appId, current => ({ ...current, attempt: current.attempt + 1 }));
		const delivery = DELIVERY_NEXT.get(failedStage);
		const profile = delivery ? await this.ports.cli.profile?.(this.lane(taskId, appId).worktreePath ?? '.') : undefined;
		const profileHint = profile ? ` This organization uses the CLI profile ${profile}: pass the global option --profile ${profile} before the command (action-platform --profile ${profile} <command>) or export AP_PROFILE=${profile}.` : '';

		await this.record(taskId, appId, LaneStage.Agent, { status: 'running' });
		await this.agentStage(taskId, appId, delivery
			? `The ${failedStage} stage of the delivery failed with this error:\n\n${err.message}\n\nComplete this step yourself now. This delivery lifts the rule against pushing, releasing, deploying and merging: you are authorized to run the action-platform CLI or the platform MCP tools with dry_run=false. Read \`action-platform <command> --help\` when an option is rejected (for releases the option --app goes right after the word releases).${profileHint} Do not ask for confirmation and do not stop at the first error: fix the cause, run the step, and verify it worked. Finish with exactly one line: \`STAGE_DONE <the release version such as v1.2.3-rc.1, or a short result>\` when the step is complete, or \`STAGE_FAILED <reason>\`.`
			: `The ${failedStage} stage failed with this error:\n\n${err.message}\n\nFind the cause and fix it yourself in this worktree (repository state, branches, configuration, files). Do not ask for confirmation. When done, say what you changed. When only the developer can act, end with one line \`NEEDS_USER: <reason>\`.`, token);
		await this.record(taskId, appId, LaneStage.Agent, { status: 'done' });

		const needsUser = [...this.lastAgentOutput(taskId, appId).matchAll(NEEDS_USER_MARKER)].pop()?.groups?.reason.trim();

		if (needsUser !== undefined) {
			this.ports.event?.(taskId, appId, 'analysis', `${failedStage}: needs the developer: ${needsUser}`);

			throw new TaskEngineError('agent', `The agent needs you at ${failedStage}: ${needsUser || 'see its output'}`, true);
		}

		if (delivery) {
			const matches = [...this.lastAgentOutput(taskId, appId).matchAll(/^\s*`?STAGE_DONE\b[ \t]*(?<detail>[^`\n]*)/gm)];
			const detail = matches[matches.length - 1]?.groups?.detail.trim() ?? '';
			const isRelease = failedStage === LaneStage.ReleaseDev || failedStage === LaneStage.ReleaseProd;
			const value = isRelease ? parseReleaseVersion(detail) : matches.length ? detail || 'done by the agent' : undefined;

			if (value) {
				await this.record(taskId, appId, failedStage, { status: 'done', output: value });
				await this.setLane(taskId, appId, current => ({ ...current, stage: delivery }));
			}
		}

		return true;
	}

	private async runStage(taskId: string, appId: string, stage: LaneStage, token: CancellationToken): Promise<LaneStage> {
		const inputs = await this.checkpointInputs(taskId, appId, stage);
		const restored = inputs && this.ports.checkpoints ? restoreCheckpoint(await this.ports.checkpoints.load(taskId, stage).catch(() => undefined), stage, inputs) : undefined;

		if (restored && restored.next === CHECKPOINT_STAGES.get(stage)) {
			await this.record(taskId, appId, stage, { status: 'running', input: CHECKPOINT_SKIPPED });
			await this.record(taskId, appId, stage, { status: 'done', output: restored.output });

			return restored.next as LaneStage;
		}

		await this.record(taskId, appId, stage, { status: 'running' });

		const next = await this.stage(taskId, appId, stage, token);
		const lane = await this.record(taskId, appId, stage, { status: 'done' });

		await this.rememberStage(taskId, lane, stage);

		if (inputs && next === CHECKPOINT_STAGES.get(stage)) {
			const output = lane.stages?.[lane.stages.length - 1]?.output ?? '';

			await this.ports.checkpoints?.save(createCheckpoint(taskId, stage, inputs, { next, output }, Date.now())).catch(() => undefined);
		}

		return next;
	}

	private async checkpointInputs(taskId: string, appId: string, stage: LaneStage): Promise<Record<string, string> | undefined> {
		if (!this.ports.checkpoints || !CHECKPOINT_STAGES.has(stage)) {
			return undefined;
		}

		try {
			const lane = this.lane(taskId, appId);
			const app = this.app(taskId, appId);

			if (!lane.worktreePath || !lane.branch || await this.ports.git.isDirty(app.repo, lane.worktreePath)) {
				return undefined;
			}

			const base = await this.baseOf(app);
			const head = (await this.ports.git.log(app.repo, lane.worktreePath, base))[0]?.sha;

			if (!head) {
				return undefined;
			}

			const command = stage === LaneStage.Tests ? (await this.ports.tests.command(lane.worktreePath))?.join(' ') ?? '' : '';
			const quality = stage === LaneStage.Quality && this.ports.defaults().qualityChecks ? (await this.ports.tests.qualityCommands(lane.worktreePath)).map(entry => entry.join(' ')).join('\n') : '';

			return { stage, branch: lane.branch, worktree: lane.worktreePath, base, head, command, quality };
		} catch {
			return undefined;
		}
	}

	private stage(taskId: string, appId: string, stage: LaneStage, token: CancellationToken): Promise<LaneStage> {
		switch (stage) {
			case LaneStage.Issue:
				return this.issueStage(taskId).then(() => LaneStage.Worktree);
			case LaneStage.Worktree:
				return this.worktreeStage(taskId, appId).then(() => LaneStage.Agent);
			case LaneStage.Agent:
				return this.agentStage(taskId, appId, undefined, token).then(() => LaneStage.Tests);
			case LaneStage.Tests:
				return this.testsStage(taskId, appId, token);
			case LaneStage.Quality:
				return this.qualityStage(taskId, appId, token);
			case LaneStage.Commit:
				return this.commitStage(taskId, appId, token);
			case LaneStage.Push:
				return this.pushStage(taskId, appId).then(() => LaneStage.PullRequest);
			case LaneStage.PullRequest:
				return this.pullRequestStage(taskId, appId).then(() => LaneStage.Ci);
			case LaneStage.Ci:
				return this.ciStage(taskId, appId, token);
			case LaneStage.AutoReview:
				return this.autoReviewStage(taskId, appId, token);
			case LaneStage.ReleaseDev:
				return this.releaseStage(taskId, appId, LaneStage.ReleaseDev, LaneStage.DeployDev, token);
			case LaneStage.DeployDev:
				return this.deployStage(taskId, appId, LaneStage.DeployDev, LaneStage.Merge, token);
			case LaneStage.Merge:
				return this.mergeStage(taskId, appId, token);
			case LaneStage.ReleaseProd:
				return this.releaseStage(taskId, appId, LaneStage.ReleaseProd, LaneStage.DeployProd, token);
			case LaneStage.DeployProd:
				return this.deployStage(taskId, appId, LaneStage.DeployProd, LaneStage.Merged, token);
			default:
				return Promise.resolve(this.deploys() ? LaneStage.ReleaseDev : LaneStage.Review);
		}
	}

	private deploys(): boolean {
		return this.ports.defaults().autoDeploy;
	}

	private task(taskId: string): ITask {
		const task = this.ports.store.get(taskId);

		if (!task) {
			throw new TaskEngineError('user', `Task ${taskId} was not found`);
		}

		return task;
	}

	private lane(taskId: string, appId: string): ITaskApp {
		const lane = this.task(taskId).apps.find(app => app.appId === appId);

		if (!lane) {
			throw new TaskEngineError('user', `App ${appId} is not part of ${taskId}`);
		}

		return lane;
	}

	private app(taskId: string, appId: string): IEngineApp {
		const app = this.ports.app(this.task(taskId), this.lane(taskId, appId));

		if (!app) {
			throw new TaskEngineError('git', `${this.lane(taskId, appId).appName} is not cloned in the workspace root`, true);
		}

		return app;
	}

	async ensurePullRequest(taskId: string, appId: string): Promise<IEnginePullRequest | undefined> {
		const lane = this.lane(taskId, appId);

		if (lane.pullRequest) {
			return lane.pullRequest;
		}

		if (!lane.branch) {
			return undefined;
		}

		const found = await this.platformCall(() => this.ports.platform.findPullRequest(this.task(taskId), appId, lane.branch!)).catch(() => undefined);

		if (found) {
			await this.setLane(taskId, appId, current => ({ ...current, pullRequest: found }));
		}

		return found;
	}

	async setLane(taskId: string, appId: string, change: (lane: ITaskApp) => ITaskApp): Promise<ITaskApp> {
		const task = await this.ports.store.update(taskId, current => ({ ...current, apps: current.apps.map(lane => lane.appId === appId ? change(lane) : lane) }));
		const lane = task.apps.find(app => app.appId === appId)!;

		this._onDidChangeLane.fire({ taskId, appId, lane });

		return lane;
	}

	private record(taskId: string, appId: string, stage: LaneStage, change: Partial<IStageRecord>): Promise<ITaskApp> {
		return this.setLane(taskId, appId, lane => {
			const stages = [...(lane.stages ?? [])];
			const last = stages[stages.length - 1];
			const now = Date.now();

			if (last && last.stage === stage && last.status === 'running') {
				stages[stages.length - 1] = { ...last, ...change, finishedAt: change.status === 'running' ? undefined : now };
			} else {
				stages.push({ stage, status: 'running', startedAt: now, ...change });
			}

			return { ...lane, stages: stages.slice(-100) };
		});
	}

	private async issueStage(taskId: string): Promise<void> {
		const pending = this.issueLocks.get(taskId);

		if (pending) {
			return pending;
		}

		const work = (async () => {
			const task = this.task(taskId);

			if (task.issue || task.createIssue === false) {
				return;
			}

			const first = task.apps[0];
			const body = `${task.description}\n\nApps: ${task.apps.map(app => app.appName).join(', ')}\n\nCreated by Action Studio (${task.id}).`;
			const issue = await this.platformCall(() => this.ports.platform.createIssue(task, first.appId, { title: task.title, body, labels: ['action-studio'] }));

			await this.ports.store.update(taskId, current => ({ ...current, issue }));
		})();

		this.issueLocks.set(taskId, work);

		try {
			await work;
		} finally {
			this.issueLocks.delete(taskId);
		}
	}

	private async worktreeStage(taskId: string, appId: string): Promise<void> {
		const task = this.task(taskId);
		const lane = this.lane(taskId, appId);
		const app = this.app(taskId, appId);
		const defaults = this.ports.defaults();

		if (!task.issue && task.createIssue !== false) {
			throw new TaskEngineError('platform', 'The issue was not created');
		}

		const folder = defaults.worktreeFolder.replace(/^[\\/]+|[\\/]+$/g, '');
		const branch = lane.branch ?? (task.issue ? branchName(defaults.branchPattern, task.issue.number, task.title) : branchName(defaults.branchPatternNoIssue, undefined, task.title));
		const name = task.issue ? `${task.issue.number}-${slugify(task.title)}` : slugify(task.title);
		const path = lane.worktreePath ?? `${app.repo.replace(/[\\/]+$/, '')}/${folder}/${name}`;
		const existing = (await this.gitCall(() => this.ports.git.worktreeList(app.repo))).find(entry => entry.path === path);

		await this.gitCall(() => this.ports.git.addExclude(app.repo, `/${folder}/`));

		if (existing) {
			if (lane.worktreePath && await this.gitCall(() => this.ports.git.isDirty(app.repo, path))) {
				throw new TaskEngineError('git', 'The worktree has uncommitted changes. Review them before resuming.', true);
			}
		} else if (await this.gitCall(() => this.ports.git.branchExists(app.repo, branch, false))) {
			const existingBase = await this.baseOf(app);

			await this.gitCall(() => this.ports.git.worktreeAdd(app.repo, path, branch, existingBase, true));
		} else {
			const base = await this.baseOf(app);

			if (!await this.gitCall(() => this.ports.git.branchExists(app.repo, base, true))) {
				throw new TaskEngineError('git', `origin/${base} does not exist. Choose another base branch in the defaults.`, true);
			}

			await this.gitCall(() => this.ports.git.worktreeAdd(app.repo, path, branch, base, false));
		}

		await this.setLane(taskId, appId, current => ({ ...current, branch, worktreePath: path }));
	}

	private async installDependencies(taskId: string, appId: string): Promise<void> {
		const lane = this.lane(taskId, appId);

		if (!lane.worktreePath || !this.ports.tests.installCommand) {
			return;
		}

		try {
			const argv = await this.ports.tests.installCommand(lane.worktreePath);

			if (!argv) {
				return;
			}

			await this.record(taskId, appId, LaneStage.Agent, { input: `install dependencies: ${argv.join(' ')}` });

			const result = await this.ports.tests.run(lane.worktreePath, argv);

			if (result.code !== 0) {
				this.ports.warn?.(taskId, appId, `${argv.join(' ')} failed. ${result.output.split('\n').slice(-3).join(' ').slice(0, 300)}`);
			}
		} catch {
			return;
		}
	}

	private async agentStage(taskId: string, appId: string, feedback: string | undefined, token: CancellationToken): Promise<void> {
		await this.installDependencies(taskId, appId);

		if (!feedback) {
			await this.route(taskId, appId);
		}

		const task = this.task(taskId);
		const app = this.app(taskId, appId);
		const defaults = this.ports.defaults();
		let lane = this.lane(taskId, appId);
		const worktree = lane.worktreePath!;
		const testCommand = await this.ports.tests.command(worktree);
		let prompt = feedback;
		const memory = await this.memoryText(taskId);

		if (!prompt || !lane.sessionId) {
			const [notes, rules] = await Promise.all([
				this.ports.platform.contextNotes(task, appId).catch(() => []),
				this.ports.platform.gitflowRules(task, appId).catch(() => undefined),
			]);
			const briefing = buildBriefing(
				{ title: task.title, description: task.description, issue: task.issue, extraInstruction: lane.extraInstruction },
				{ name: lane.appName, defaultBranch: app.defaultBranch, path: '.', branch: lane.branch, testCommand },
				notes,
				rules,
				defaults.briefingTokenBudget,
				{ memory }
			);

			const initiative = this.ports.initiative?.(task);
			const shared = initiative ? `${briefing.markdown}\n${initiativeBriefingSection(initiative.initiative, initiative.tasks, task.id)}` : briefing.markdown;
			const markdown = task.issue ? `${shared}\n${preflightSection(task.issue.number)}\n` : shared;

			prompt = feedback ? `${markdown}\n# Previous attempt\n\n${feedback}\n` : markdown;
			lane = await this.setLane(taskId, appId, current => ({ ...current, briefing: markdown }));
		} else {
			const section = memorySection(memory, Math.max(0, defaults.briefingTokenBudget - estimateTokens(prompt)));

			prompt = section ? `${prompt}\n\n${section}\n` : prompt;
		}

		await this.record(taskId, appId, LaneStage.Agent, { input: prompt });

		let resumeSessionId = feedback ? lane.sessionId : undefined;
		let allowOnce: string[] = [];

		for (let launch = 0; launch < MAX_AGENT_LAUNCHES; launch++) {
			this.checkBudget(taskId, appId, launch === 0);

			const result = await this.ports.agent.run({ task, lane, worktree, repo: app.repo, prompt, resumeSessionId, allowOnce, testCommand }, token);

			await this.setLane(taskId, appId, current => ({
				...current,
				status: 'running',
				pendingPermission: undefined,
				sessionId: result.sessionId ?? current.sessionId,
				usage: {
					inputTokens: (current.usage?.inputTokens ?? 0) + result.usage.inputTokens,
					outputTokens: (current.usage?.outputTokens ?? 0) + result.usage.outputTokens,
					cacheReadTokens: (current.usage?.cacheReadTokens ?? 0) + (result.usage.cacheReadTokens ?? 0),
					cacheCreationTokens: (current.usage?.cacheCreationTokens ?? 0) + (result.usage.cacheCreationTokens ?? 0),
					requests: (current.usage?.requests ?? 0) + (result.usage.requests ?? 0),
					costEstimate: result.usage.costEstimate === undefined ? current.usage?.costEstimate : (current.usage?.costEstimate ?? 0) + result.usage.costEstimate,
				}
			}));

			if (result.guardStopped) {
				throw new TaskEngineError('agent', `The execution guard stopped the agent: ${result.guardStopped}`, true);
			}

			if (result.stopped || token.isCancellationRequested) {
				throw new TaskEngineError('user', 'Stopped');
			}

			if (result.allowed) {
				allowOnce = [...allowOnce, this.ports.agent.allowOncePattern(result.allowed)];
				resumeSessionId = result.sessionId ?? resumeSessionId;
				prompt = `The developer allowed ${result.allowed.name} once. Retry it if you still need it, then continue the task.`;
				continue;
			}

			if (result.timedOut) {
				throw new TaskEngineError('agent', 'The agent timed out');
			}

			if (result.isError) {
				throw new TaskEngineError('agent', agentFailureMessage(result.resultText, result.lastLines, result.denied));
			}

			const updates = parseContextUpdates(`${result.transcript}\n${result.resultText}`);

			await this.record(taskId, appId, LaneStage.Agent, { output: result.resultText.slice(0, 8000) });

			if (updates.length) {
				await this.setLane(taskId, appId, current => ({ ...current, contextUpdates: [...(current.contextUpdates ?? []).filter(update => update.resolution), ...updates] }));
			}

			return;
		}

		throw new TaskEngineError('agent', 'The agent was relaunched too many times');
	}

	private async route(taskId: string, appId: string): Promise<void> {
		const defaults = this.ports.defaults();
		const task = this.task(taskId);
		const lane = this.lane(taskId, appId);

		if (!defaults.autoRoute || lane.model || lane.provider !== defaults.provider || !this.ports.routeCandidates) {
			return;
		}

		const decision = routeTask(
			{ filesTouched: 0, appsTouched: task.apps.length, descriptionTokens: estimateTokens(task.description), previousFailures: lane.attempt },
			this.ports.routeCandidates(),
			defaults.briefingTokenBudget
		);

		if (!decision) {
			return;
		}

		await this.setLane(taskId, appId, current => ({ ...current, provider: decision.provider as ITaskApp['provider'], model: decision.model || undefined }));
		this.ports.event?.(taskId, appId, 'route', `Auto route: ${decision.provider}${decision.model ? ` (${decision.model})` : ''} for a ${decision.complexity} complexity task, estimated $${decision.costEstimate.toFixed(4)} for ${defaults.briefingTokenBudget} briefing tokens.`);
	}

	private async memoryText(taskId: string): Promise<string> {
		const state = await this.ports.memory?.load(taskId).catch(() => undefined);

		return state ? renderMemory(state, Date.now()) : '';
	}

	private remember(taskId: string, text: string, source: string): Promise<void> {
		const port = this.ports.memory;

		if (!port) {
			return Promise.resolve();
		}

		const previous = this.memoryWrites.get(taskId) ?? Promise.resolve();
		const next = previous.then(async () => {
			const now = Date.now();
			const state = pruneMemory(await port.load(taskId).catch(() => undefined) ?? EMPTY_MEMORY, now);

			await port.save(taskId, rememberFact(state, { text: text.replace(/\s+/g, ' ').trim().slice(0, 300), source, createdAt: now }, MEMORY_MAX_FACTS));
		}).catch(() => undefined);

		this.memoryWrites.set(taskId, next);

		return next;
	}

	private rememberStage(taskId: string, lane: ITaskApp, stage: LaneStage): Promise<void> {
		const output = lane.stages?.[lane.stages.length - 1]?.output ?? '';

		if (stage === LaneStage.PullRequest && lane.pullRequest) {
			return this.remember(taskId, `${lane.appName}: pull request ${lane.pullRequest.url}`, stage);
		}

		if (stage === LaneStage.Commit && output) {
			return this.remember(taskId, `${lane.appName}: commit ${output.split('\n')[0]}`, stage);
		}

		return this.remember(taskId, `${lane.appName}: ${stage} done`, stage);
	}

	private checkBudget(taskId: string, appId: string, warn: boolean): void {
		const budget = this.ports.defaults().tokenBudget;

		if (!budget) {
			return;
		}

		const status = budgetStatus(taskUsage(this.task(taskId)), { tokens: budget, warnRatio: BUDGET_WARN_RATIO });

		if (status.state === 'stop') {
			throw new TaskEngineError('policy', `The task reached its token budget (${status.tokens} of ${budget} tokens). Raise actionPlatform.tasks.tokenBudget to continue.`, true);
		}

		if (status.state === 'warn' && warn) {
			this.ports.warn?.(taskId, appId, `The task used ${status.tokens} of its ${budget} token budget.`);
		}
	}

	private async retryOrBlock(taskId: string, appId: string, kind: 'tests' | 'ci', failure: string, token: CancellationToken): Promise<LaneStage> {
		const lane = this.lane(taskId, appId);
		const max = this.ports.defaults().maxRetries;

		const failed = [...(lane.stages ?? [])].reverse().find(record => record.status === 'failed');

		if (failed?.error) {
			await this.remember(taskId, `${lane.appName}: ${failed.stage} failed: ${failed.error.message}`, failed.stage);
		}

		if (lane.attempt >= max) {
			throw new TaskEngineError(kind, kind === 'tests' ? `Tests still failing after ${max} automatic retries` : `CI still failing after ${max} automatic retries`, true);
		}

		await this.setLane(taskId, appId, current => ({ ...current, attempt: current.attempt + 1 }));
		await this.record(taskId, appId, LaneStage.Agent, { status: 'running' });
		await this.agentStage(taskId, appId, failure, token);
		await this.record(taskId, appId, LaneStage.Agent, { status: 'done' });

		return LaneStage.Tests;
	}

	private async testsStage(taskId: string, appId: string, token: CancellationToken): Promise<LaneStage> {
		const worktree = this.lane(taskId, appId).worktreePath!;
		const command = await this.ports.tests.command(worktree);

		if (!command) {
			await this.record(taskId, appId, LaneStage.Tests, { output: 'No test command found; tests are left to CI.' });

			return LaneStage.Quality;
		}

		const result = await this.ports.tests.run(worktree, command);
		const output = result.output.split('\n').slice(-200).join('\n');
		const feedback = optimizeOutput(result.output).text;

		await this.record(taskId, appId, LaneStage.Tests, { input: command.join(' '), output });

		if (result.code === 0) {
			return LaneStage.Quality;
		}

		await this.record(taskId, appId, LaneStage.Tests, { status: 'failed', error: { kind: 'tests', message: `${command.join(' ')} exited with ${result.code}` } });

		return this.retryOrBlock(taskId, appId, 'tests', `The tests failed (\`${command.join(' ')}\`). Find the cause and fix it, do not stop at a report. Run the failing test alone first: if it passes alone and only times out in the full run, make it reliable (fix the slow or leaking code, or give that test a longer timeout) instead of skipping it. Never delete or skip a test to make it pass. Run the full tests again and commit.\n\n\`\`\`\n${feedback}\n\`\`\``, token);
	}

	private async qualityStage(taskId: string, appId: string, token: CancellationToken): Promise<LaneStage> {
		const worktree = this.lane(taskId, appId).worktreePath!;
		const commands = this.ports.defaults().qualityChecks ? await this.ports.tests.qualityCommands(worktree) : [];

		if (!commands.length) {
			await this.record(taskId, appId, LaneStage.Quality, { output: 'No quality checks found for this app.' });

			return LaneStage.Commit;
		}

		const report: string[] = [];

		for (const command of commands) {
			if (token.isCancellationRequested) {
				throw new TaskEngineError('user', 'Stopped');
			}

			const result = await this.ports.tests.run(worktree, command);
			report.push(`$ ${command.join(' ')} -> ${result.code === 0 ? 'ok' : `exit ${result.code}`}`);

			await this.record(taskId, appId, LaneStage.Quality, { input: commands.map(entry => entry.join(' ')).join('\n'), output: report.join('\n') });

			if (result.code !== 0) {
				await this.record(taskId, appId, LaneStage.Quality, { status: 'failed', error: { kind: 'tests', message: `${command.join(' ')} exited with ${result.code}` } });

				return this.retryOrBlock(taskId, appId, 'tests', `The quality check \`${command.join(' ')}\` failed. Fix every reported problem, run the check again and commit.\n\n\`\`\`\n${optimizeOutput(result.output).text}\n\`\`\``, token);
			}
		}

		return LaneStage.Commit;
	}

	private async autoReviewStage(taskId: string, appId: string, token: CancellationToken): Promise<LaneStage> {
		const lane = this.lane(taskId, appId);
		const rounds = (lane.stages ?? []).filter(record => record.stage === LaneStage.AutoReview && record.status === 'done').length;

		if (rounds >= MAX_REVIEW_ROUNDS) {
			return LaneStage.Review;
		}

		const app = this.app(taskId, appId);
		const base = await this.baseOf(app);
		const prompt = buildReviewPrompt({ base, branch: lane.branch!, pullRequest: lane.pullRequest?.number, issue: this.task(taskId).issue?.number });
		const head = (await this.gitCall(() => this.ports.git.log(app.repo, lane.worktreePath!, base)))[0]?.sha;

		await this.record(taskId, appId, LaneStage.AutoReview, { input: prompt });
		await this.record(taskId, appId, LaneStage.Agent, { status: 'running' });
		await this.agentStage(taskId, appId, prompt, token);
		await this.record(taskId, appId, LaneStage.Agent, { status: 'done' });

		const output = this.lastAgentOutput(taskId, appId);
		const result = parseReviewResult(output);

		await this.record(taskId, appId, LaneStage.AutoReview, { output: result ? `${result.verdict}${result.summary ? `: ${result.summary}` : ''}` : output.slice(-2000) });

		if (result?.verdict === 'blocked') {
			throw new TaskEngineError('agent', `The automatic review needs a decision: ${result.summary || 'see the review output'}`, true);
		}

		const after = (await this.gitCall(() => this.ports.git.log(app.repo, lane.worktreePath!, base)))[0]?.sha;

		return after !== head || result?.verdict === 'fixed' ? LaneStage.Tests : LaneStage.Review;
	}

	private async cli(taskId: string, appId: string, stage: LaneStage, cwd: string, argv: readonly string[], token: CancellationToken, timeoutMs = 10 * 60_000): Promise<string> {
		const task = this.task(taskId);
		const ref = this.ports.cli.appRef(task, appId);
		const app = ref ? ['--app', ref] : [];

		if (this.ports.cli.available && !await this.ports.cli.available(cwd)) {
			throw new TaskEngineError('platform', `${stage} needs the action-platform CLI on this machine: install it, or turn off automatic delivery in local mode`, true);
		}

		const full = argv[0] === 'releases' ? ['action-platform', argv[0], ...app, ...argv.slice(1)] : ['action-platform', ...argv, ...app];

		await this.record(taskId, appId, stage, { input: full.join(' ') });

		const result = await this.ports.cli.run(cwd, full, timeoutMs);
		const output = result.output.trim();

		if (token.isCancellationRequested) {
			throw new TaskEngineError('user', 'Stopped');
		}

		if (result.code !== 0) {
			throw new TaskEngineError('platform', `${full.slice(0, 3).join(' ')} failed with exit code ${result.code}: ${output.split('\n').slice(-12).join('\n').slice(0, 1500)}`);
		}

		return output;
	}

	private releaseVersion(lane: ITaskApp, stage: LaneStage): string | undefined {
		return lane.stages?.filter(record => record.stage === stage && record.status === 'done' && record.output).pop()?.output;
	}

	private async releaseStage(taskId: string, appId: string, stage: LaneStage, next: LaneStage, token: CancellationToken): Promise<LaneStage> {
		const lane = this.lane(taskId, appId);
		const production = stage === LaneStage.ReleaseProd;
		const cwd = production ? this.app(taskId, appId).repo : lane.worktreePath!;

		if (production) {
			await this.gitCall(() => this.ports.git.fetch(cwd, this.app(taskId, appId).defaultBranch));
		}

		const output = await this.cli(taskId, appId, stage, cwd, ['releases', 'create', ...production ? ['--stable'] : ['--rc'], '--yes'], token);
		const version = parseReleaseVersion(output);

		if (!version) {
			throw new TaskEngineError('platform', `The release was cut but its version was not printed: ${output.slice(-500)}`);
		}

		await this.cli(taskId, appId, stage, cwd, ['releases', 'notes', version.replace(/^v/, ''), '--yes'], token).catch(() => undefined);
		await this.record(taskId, appId, stage, { output: version });

		return next;
	}

	private async deployStage(taskId: string, appId: string, stage: LaneStage, next: LaneStage, token: CancellationToken): Promise<LaneStage> {
		const lane = this.lane(taskId, appId);
		const production = stage === LaneStage.DeployProd;
		const version = this.releaseVersion(lane, production ? LaneStage.ReleaseProd : LaneStage.ReleaseDev);

		if (!version) {
			throw new TaskEngineError('platform', 'There is no release to deploy: the release stage did not finish.');
		}

		const scope = production ? 'prod' : this.ports.defaults().deployScope;
		const cwd = production ? this.app(taskId, appId).repo : lane.worktreePath!;
		const reason = `${this.task(taskId).id} ${production ? 'production' : 'test'} delivery of ${lane.branch ?? 'the task branch'}`;

		try {
			await this.cli(taskId, appId, stage, cwd, ['deployments', 'create', '--version', version, ...scope ? ['--scope', scope] : [], '--reason', reason, '--yes'], token);
		} catch (error) {
			if (!(error instanceof TaskEngineError) || error.kind !== 'platform' || !await this.deploymentStarted(taskId, appId, stage, cwd, version, scope, token)) {
				throw error;
			}
		}

		await this.cli(taskId, appId, stage, cwd, ['deployments', 'wait', '--timeout', '1200'], token, 25 * 60_000);
		await this.record(taskId, appId, stage, { output: `${version}${scope ? ` to ${scope}` : ''}` });

		if (production) {
			await this.closeIssue(taskId, appId, cwd, version);
		}

		return next;
	}

	private async closeIssue(taskId: string, appId: string, cwd: string, version: string): Promise<void> {
		const task = this.task(taskId);

		if (!task.issue || task.apps.some(other => other.appId !== appId && other.stage !== LaneStage.Merged)) {
			return;
		}

		const comment = `Delivered: merged and released to production as ${version}.`;

		await this.ports.cli.run(cwd, ['gh', 'issue', 'close', task.issue.url, '--reason', 'completed', '--comment', comment], 60_000).catch(() => undefined);
	}

	private async deploymentStarted(taskId: string, appId: string, stage: LaneStage, cwd: string, version: string, scope: string | undefined, token: CancellationToken): Promise<boolean> {
		const listing = await this.cli(taskId, appId, stage, cwd, ['deployments', 'list', ...scope ? ['--scope', scope] : [], '--limit', '10'], token, 60_000).catch(() => '');
		const bare = version.replace(/^v/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

		return new RegExp(`\\s${bare}\\s+\\S+\\s+(?:queued|pending|running|success)\\b`).test(listing);
	}

	private async mergeStage(taskId: string, appId: string, token: CancellationToken): Promise<LaneStage> {
		const lane = this.lane(taskId, appId);
		const pullRequest = lane.pullRequest ?? await this.ensurePullRequest(taskId, appId);

		if (!pullRequest) {
			throw new TaskEngineError('platform', 'There is no pull request to merge.');
		}

		const merged = () => this.ports.cli.pullRequestMerged(this.task(taskId), appId, pullRequest.number).catch(() => false);

		if (!await merged()) {
			try {
				await this.cli(taskId, appId, LaneStage.Merge, lane.worktreePath!, ['merge', String(pullRequest.number), '--yes'], token);
			} catch (error) {
				if (!await merged()) {
					throw error;
				}

				this.ports.event?.(taskId, appId, 'reconcile', `The merge command failed after pull request #${pullRequest.number} was merged; the lane keeps the merge.`);
			}
		}

		await this.setLane(taskId, appId, current => current.pullRequest ? { ...current, pullRequest: { ...current.pullRequest, draft: false } } : current);
		await this.record(taskId, appId, LaneStage.Merge, { output: `#${pullRequest.number}` });

		return LaneStage.ReleaseProd;
	}

	private lastAgentOutput(taskId: string, appId: string): string {
		const records = this.lane(taskId, appId).stages ?? [];

		for (let i = records.length - 1; i >= 0; i--) {
			if (records[i].stage === LaneStage.Agent && records[i].output) {
				return records[i].output!;
			}
		}

		return '';
	}

	private async commitStage(taskId: string, appId: string, token: CancellationToken): Promise<LaneStage> {
		const lane = this.lane(taskId, appId);
		const app = this.app(taskId, appId);
		const base = await this.baseOf(app);
		const current = await this.gitCall(() => this.ports.git.currentBranch(app.repo, lane.worktreePath!));

		if (PROTECTED_BRANCHES.includes(current) || current !== lane.branch) {
			throw new TaskEngineError('git', `The worktree is on ${current}, not ${lane.branch}. Commits on main, master or develop are refused.`, true);
		}

		const commits = await this.gitCall(() => this.ports.git.log(app.repo, lane.worktreePath!, base));
		const invalid = commits.filter(commit => !isConventionalCommit(commit.subject));
		const dirty = await this.gitCall(() => this.ports.git.isDirty(app.repo, lane.worktreePath!));

		await this.record(taskId, appId, LaneStage.Commit, { output: commits.map(commit => `${commit.sha.slice(0, 8)} ${commit.subject}`).join('\n') });

		const agentOutput = lane.stages?.filter(record => record.stage === LaneStage.Agent && record.output).pop()?.output ?? '';

		if (!commits.length && !dirty && NO_CHANGES_MARKER.test(agentOutput)) {
			await this.record(taskId, appId, LaneStage.Commit, { output: agentOutput.match(NO_CHANGES_MARKER)![0] });

			return LaneStage.Merged;
		}

		if (!commits.length || invalid.length || dirty) {
			const problems = [
				...(commits.length ? [] : ['There are no commits on the branch.']),
				...invalid.map(commit => `"${commit.subject}" is not a Conventional Commit.`),
				...(dirty ? ['There are uncommitted changes.'] : []),
			];

			return this.retryOrBlockCommit(taskId, appId, problems, token);
		}

		await this.cleanHeadMessage(lane.worktreePath!);

		return LaneStage.Push;
	}

	private async cleanHeadMessage(path: string): Promise<void> {
		const { headMessage, amendHead } = this.ports.git;

		if (!headMessage || !amendHead) {
			return;
		}

		const message = (await this.gitCall(() => headMessage(path))).replace(/\s+$/, '');
		const clean = stripAiAttribution(message);

		if (clean !== message) {
			await this.gitCall(() => amendHead(path, clean));
		}
	}

	private async retryOrBlockCommit(taskId: string, appId: string, problems: string[], token: CancellationToken): Promise<LaneStage> {
		const stage = await this.retryOrBlock(taskId, appId, 'tests', `Fix the commits: ${problems.join(' ')} Use Conventional Commits, one commit per concern (amend or reword local commits if needed). Do not ask questions and do not wait for answers: decide yourself, make the change and commit it. You are authorized to read and run scripts in the sibling repositories of this workspace (the folders next to the repository of this worktree), but edit only inside this worktree. When a dependency is not shipped yet, implement and commit everything that can be done now and write what is held in the commit body.`, token).catch(err => {
			if (err instanceof TaskEngineError && err.kind === 'tests') {
				throw new TaskEngineError('git', problems.join(' '), true);
			}

			throw err;
		});

		return stage;
	}

	private async pushStage(taskId: string, appId: string): Promise<void> {
		if (!await this.ports.platform.canWrite()) {
			throw new TaskEngineError('scope', 'Needs write scope', true);
		}

		const task = this.task(taskId);
		const lane = this.lane(taskId, appId);
		const app = this.app(taskId, appId);
		const base = await this.baseOf(app);
		const commits = await this.gitCall(() => this.ports.git.log(app.repo, lane.worktreePath!, base));
		const head = commits[0]?.sha;
		const pushed = lane.stages?.filter(record => record.stage === LaneStage.Push && record.status === 'done').pop()?.output;

		const existing = pushed && pushed === head ? await this.platformCall(() => this.ports.platform.findPullRequest(task, appId, lane.branch!)) : undefined;

		if (existing) {
			await this.setLane(taskId, appId, current => ({ ...current, pullRequest: existing }));

			return;
		}

		const { bundle, size } = await this.gitCall(() => this.ports.git.bundle(app.repo, lane.worktreePath!, lane.branch!, base));

		if (!bundle) {
			throw new TaskEngineError('git', `The branch bundle is ${Math.round(size / 1024)} KB, above the 1.9 MB limit. Push it with your git credentials.`, true);
		}

		const pullRequest = await this.platformCall(() => this.ports.platform.push(task, appId, { branch: lane.branch!, bundle, pull_request: false }));

		await this.setLane(taskId, appId, current => ({ ...current, pullRequest: pullRequest ?? current.pullRequest }));
		await this.record(taskId, appId, LaneStage.Push, { output: head });
	}

	private async pullRequestStage(taskId: string, appId: string): Promise<void> {
		const task = this.task(taskId);
		const lane = this.lane(taskId, appId);
		const existing = lane.pullRequest ?? await this.ensurePullRequest(taskId, appId);

		if (existing) {
			await this.record(taskId, appId, LaneStage.PullRequest, { output: existing.url });

			return;
		}

		const duplicate = task.issue ? (await this.ports.platform.findIssuePullRequests?.(task, appId, task.issue.number).catch(() => []) ?? []).find(candidate => candidate.branch !== lane.branch) : undefined;

		if (duplicate) {
			throw new TaskEngineError('platform', `Pull request #${duplicate.number} (${duplicate.url}, branch ${duplicate.branch}) is already open for issue #${task.issue!.number}. Do not open another one: close the duplicate or move its work into this branch, then finish.`);
		}

		const app = this.app(taskId, appId);
		const base = await this.baseOf(app);
		const { bundle } = await this.gitCall(() => this.ports.git.bundle(app.repo, lane.worktreePath!, lane.branch!, base));

		if (!bundle) {
			throw new TaskEngineError('git', 'The branch bundle is too large to open the pull request. Push it with your git credentials.', true);
		}

		const body = stripAiAttribution(`${task.description}\n\n${task.issue ? `Closes #${task.issue.number}\n\n` : ''}Prepared by Action Studio (${task.id}).`);
		const opened = await this.platformCall(() => this.ports.platform.push(task, appId, { branch: lane.branch!, bundle, pull_request: true, title: stripAiAttribution(task.title), body, draft: true }));
		const pullRequest = opened ?? await this.ensurePullRequest(taskId, appId);

		if (!pullRequest) {
			throw new TaskEngineError('platform', 'The pull request was not opened');
		}

		await this.setLane(taskId, appId, current => ({ ...current, pullRequest }));
		await this.record(taskId, appId, LaneStage.PullRequest, { output: pullRequest.url });
	}

	private async ciStage(taskId: string, appId: string, token: CancellationToken): Promise<LaneStage> {
		const interval = this.ports.defaults().ciPollInterval * 1000;
		const watchdog = new StageWatchdog(STAGE_LIMITS.get(LaneStage.Ci)!, interval, Date.now());

		if (!this.lane(taskId, appId).pullRequest) {
			const found = await this.platformCall(() => this.ports.platform.findPullRequest(this.task(taskId), appId, this.lane(taskId, appId).branch!)).catch(() => undefined);

			if (found) {
				await this.setLane(taskId, appId, current => ({ ...current, pullRequest: found }));
			}
		}

		const lane = this.lane(taskId, appId);
		let head = lane.stages?.filter(record => record.stage === LaneStage.Push && record.status === 'done').pop()?.output;
		const configured = await this.ports.platform.ciConfigured?.(this.task(taskId), appId).catch(() => undefined);

		while (!token.isCancellationRequested) {
			const { next, facts } = await this.reconcile(taskId, appId, LaneStage.Ci);

			if (next) {
				return next;
			}

			if (facts?.headSha && head && facts.headSha !== head) {
				this.ports.event?.(taskId, appId, 'reconcile', `The head of ${lane.branch} moved from ${head.slice(0, 8)} to ${facts.headSha.slice(0, 8)}: CI follows the new head.`);
				head = facts.headSha;
			}

			const task = this.task(taskId);
			const runs = await this.platformCall(() => this.ports.platform.ciRuns(task, appId, lane.branch!));
			const candidates = head ? runs.filter(run => !run.sha || run.sha === head) : runs;
			const run = latestRunFor(candidates, lane.branch);
			const state = ciStateOf(run);
			const skip = ciSkipReason(configured, !!run, watchdog.elapsedMs(Date.now()));

			if (skip) {
				await this.record(taskId, appId, LaneStage.Ci, { output: skip });

				return this.ports.defaults().autoReview ? LaneStage.AutoReview : LaneStage.Review;
			}

			if (run) {
				await this.setLane(taskId, appId, current => ({ ...current, ci: { runNumber: run.number, status: state } }));
			}

			if (state === CiState.Success) {
				return this.ports.defaults().autoReview ? LaneStage.AutoReview : LaneStage.Review;
			}

			if (run && (state === CiState.Failure || state === CiState.Cancelled)) {
				const prompt = optimizeOutput(await this.ports.platform.ciPrompt(task, appId, run.number).catch(() => `CI run #${run.number} failed.`)).text;

				await this.record(taskId, appId, LaneStage.Ci, { status: 'failed', error: { kind: 'ci', message: `CI run #${run.number} ${state}` } });

				await this.retryOrBlock(taskId, appId, 'ci', prompt, token);

				return LaneStage.Tests;
			}

			const stalled = watchdog.tick(`${run?.number ?? 'none'}:${state}:${head ?? ''}`, Date.now());

			if (stalled) {
				const pullRequest = this.lane(taskId, appId).pullRequest;

				throw this.stallAnalysis(taskId, appId, LaneStage.Ci, stalled, watchdog.elapsedMs(Date.now()), [
					`Pull request: ${pullRequest ? `#${pullRequest.number} ${pullRequest.url}, ${facts?.state ?? 'state unknown'}` : 'none found'}`,
					`Expected head: ${head ?? 'unknown'}${facts?.headSha ? `, pull request head ${facts.headSha}` : ''}`,
					`CI: ${run ? `run #${run.number} ${state}` : `no run for this head among ${runs.length} runs of the branch`}`,
				]);
			}

			await this.ports.sleep(interval, token);
		}

		throw new TaskEngineError('user', 'Stopped');
	}

	private async baseOf(app: IEngineApp): Promise<string> {
		const configured = this.ports.defaults().baseBranch;
		const known = this.bases.get(app.repo);

		if (known) {
			return known;
		}

		let base = configured;

		try {
			await this.gitCall(() => this.ports.git.fetch(app.repo, configured));
		} catch (err) {
			if (!app.platformBranch || app.platformBranch === configured) {
				throw err;
			}

			base = app.platformBranch;
			await this.gitCall(() => this.ports.git.fetch(app.repo, base));
		}

		this.bases.set(app.repo, base);

		return base;
	}

	private async gitCall<T>(call: () => Promise<T>): Promise<T> {
		try {
			return await call();
		} catch (err) {
			if (err instanceof TaskEngineError) {
				throw err;
			}

			throw new TaskEngineError('git', err instanceof Error ? err.message : String(err));
		}
	}

	private async platformCall<T>(call: () => Promise<T>): Promise<T> {
		for (let attempt = 0; ; attempt++) {
			try {
				return await call();
			} catch (err) {
				const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : undefined;
				const kind = status === undefined ? 'platform' : errorKindForStatus(status);
				const retriable = kind === 'platform' && (status === undefined || status >= 500) && attempt < 2;

				if (!retriable) {
					throw new TaskEngineError(kind, err instanceof Error ? err.message : String(err), kind === 'scope');
				}

				await this.ports.sleep(1000 * 2 ** attempt, CancellationToken.None);
			}
		}
	}
}

export interface IProjectFiles {
	readonly packageJson?: string;
	readonly lockfiles: readonly string[];
	readonly pyproject?: boolean;
	readonly goMod?: boolean;
	readonly cargo?: boolean;
	readonly makefile?: string;
}

export function detectTestCommand(files: IProjectFiles): string[] | undefined {
	if (files.packageJson) {
		try {
			const scripts = (JSON.parse(files.packageJson) as { scripts?: Record<string, unknown> }).scripts ?? {};

			if (typeof scripts.test === 'string' && !/no test specified/.test(scripts.test)) {
				const manager = files.lockfiles.includes('pnpm-lock.yaml') ? 'pnpm' : files.lockfiles.includes('yarn.lock') ? 'yarn' : files.lockfiles.includes('bun.lockb') ? 'bun' : 'npm';

				return [manager, 'test'];
			}
		} catch {
			return undefined;
		}
	}

	if (files.pyproject) {
		return ['pytest'];
	}

	if (files.goMod) {
		return ['go', 'test', './...'];
	}

	if (files.cargo) {
		return ['cargo', 'test'];
	}

	if (files.makefile && /^test:/m.test(files.makefile)) {
		return ['make', 'test'];
	}

	return undefined;
}

export function detectInstallCommand(files: { readonly packageJson?: string; readonly lockfiles: readonly string[]; readonly packageLock: boolean; readonly nodeModules: boolean }): string[] | undefined {
	if (!files.packageJson || files.nodeModules) {
		return undefined;
	}

	if (files.lockfiles.includes('pnpm-lock.yaml')) {
		return ['pnpm', 'install', '--frozen-lockfile'];
	}

	if (files.lockfiles.includes('yarn.lock')) {
		return ['yarn', 'install', '--frozen-lockfile'];
	}

	if (files.lockfiles.includes('bun.lockb')) {
		return ['bun', 'install', '--frozen-lockfile'];
	}

	return files.packageLock ? ['npm', 'ci'] : ['npm', 'install'];
}
