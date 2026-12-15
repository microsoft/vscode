/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer, Limiter, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { ITaskGitResult, parsePorcelainStatus, parseWorktreeList, TaskGitRequest } from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { cliFeaturesEnabled } from '../../../../platform/actionPlatformRequest/common/actionPlatformCliVersion.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { AgentEvent, IToolCall } from '../common/actionPlatformAgents.js';
import { GH_WORKFLOWS_ARGV, ghRunsArgv, hasGhWorkflows, parseCreatedIssue, parseGhRuns } from '../common/actionPlatformBackend.js';
import { routeCandidates } from '../common/actionPlatformDefaults.js';
import { detectQualityCommands } from '../common/actionPlatformAutomation.js';
import { IActionPlatformPipelines } from '../common/actionPlatformPipelines.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import {
	detectInstallCommand,
	detectTestCommand,
	ICommit,
	IEngineAgentRequest,
	IEngineAgentRun,
	IEnginePorts,
	IEngineIssuePullRequest,
	IEnginePullRequest,
	IEnginePullRequestState,
	ILaneChange,
	parseLog,
	TaskEngine,
} from '../common/actionPlatformTaskEngine.js';
import { ITask, LaneStage, lanesReadyToStart } from '../common/actionPlatformTasks.js';
import { allowOncePattern, IActionPlatformAgentRuntime } from './actionPlatformAgentRuntime.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { ActionPlatformTaskCommands } from './actionPlatformTasksEditor.js';
import { IActionPlatformInitiativesService } from './actionPlatformInitiativesService.js';
import { IActionPlatformTasksService, ITaskEventRecord } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

export const IActionPlatformTaskEngine = createDecorator<IActionPlatformTaskEngine>('actionPlatformTaskEngine');

export interface IAgentLaneEvent {
	readonly taskId: string;
	readonly appId: string;
	readonly event: AgentEvent;
}

/**
 * Runs approved tasks: issue, worktree, agent, tests, commits, push with a draft pull request and CI, per app lane.
 */
export interface IActionPlatformTaskEngine {
	readonly _serviceBrand: undefined;
	readonly onDidChangeLane: Event<ILaneChange>;
	readonly onDidAgentEvent: Event<IAgentLaneEvent>;
	readonly onDidChangePause: Event<void>;
	send(taskIds: readonly string[]): Promise<void>;
	stop(taskIds: readonly string[], appId?: string): Promise<void>;
	retry(taskIds: readonly string[], appId?: string): Promise<void>;
	requestChanges(taskId: string, text: string): Promise<void>;
	sendInput(taskId: string, appId: string, text: string): Promise<boolean>;
	resolvePermission(taskId: string, appId: string, allow: boolean): Promise<void>;
	approveAll(taskId: string): Promise<void>;
	approveGate(taskId: string, appId: string): Promise<void>;
	mergePullRequest(taskId: string, appId: string): Promise<void>;
	isRunning(taskId: string, appId: string): boolean;
	isAgentRunning(taskId: string, appId: string): boolean;
	isPaused(taskId: string, appId: string): boolean;
	pause(taskIds: readonly string[], appId?: string): Promise<void>;
	resume(taskIds: readonly string[], appId?: string): Promise<void>;
	laneRepository(taskId: string, appId: string): { readonly repo: string; readonly defaultBranch: string } | undefined;
	resumeInterrupted(): void;
}

function laneKey(taskId: string, appId: string): string {
	return `${taskId}/${appId}`;
}

class ActionPlatformTaskEngineService extends Disposable implements IActionPlatformTaskEngine {

	declare readonly _serviceBrand: undefined;

	private readonly engine: TaskEngine;
	private readonly enginePorts: IEnginePorts;
	private readonly _onDidAgentEvent = this._register(new Emitter<IAgentLaneEvent>());
	readonly onDidAgentEvent = this._onDidAgentEvent.event;
	private readonly _onDidChangePause = this._register(new Emitter<void>());
	readonly onDidChangePause = this._onDidChangePause.event;
	readonly onDidChangeLane: Event<ILaneChange>;

	private cliProfilePromise: Promise<string | undefined> | undefined;
	private readonly running = this._register(new DisposableMap<string, CancellationTokenSource>());
	private readonly mergeAfterFix = new Map<string, number>();
	private readonly runIds = new Map<string, string>();
	private readonly approvedTasks = new Set<string>();
	private readonly lanesByRun = new Map<string, { taskId: string; appId: string; transcript: string[] }>();
	private readonly pendingEvents = new Map<string, ITaskEventRecord[]>();
	private readonly paused = new Set<string>();
	private limiter: Limiter<unknown>;

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformAgentRuntime private readonly runtime: IActionPlatformAgentRuntime,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IFileService private readonly fileService: IFileService,
		@INotificationService private readonly notificationService: INotificationService,
		@IActionPlatformInitiativesService private readonly initiatives: IActionPlatformInitiativesService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
	) {
		super();
		this.enginePorts = this.ports();
		this.engine = new TaskEngine(this.enginePorts);
		this._register(toDisposable(() => this.engine.dispose()));
		this.onDidChangeLane = this.engine.onDidChangeLane;
		this._register(this.engine.onDidChangeLane(() => this.startReadyDependents()));
		this.limiter = new Limiter(detection.defaults().maxParallel);
		this._register(detection.onDidChange(() => this.limiter = new Limiter(detection.defaults().maxParallel)));
		this._register(runtime.onDidEvent(({ runId, event }) => this.onAgentEvent(runId, event)));
		this._register(new IntervalTimer()).cancelAndSet(() => this.syncMergedPullRequests(), 60_000);
		this._register(runtime.onDidRequestPermission(({ runId, call, reason }) => this.onPermission(runId, call, reason)));
	}

	private ports(): IEnginePorts {
		return {
			git: {
				fetch: async (repo, branch) => { await this.git({ op: 'fetch', repo, branch }); },
				branchExists: async (repo, branch, remote) => (await this.git({ op: 'branchExists', repo, branch, remote }, true)).ok,
				worktreeList: async repo => parseWorktreeList((await this.git({ op: 'worktreeList', repo })).stdout),
				worktreeAdd: async (repo, path, branch, base, existing) => { await this.git({ op: 'worktreeAdd', repo, path, branch, base, existing }); },
				isDirty: async (repo, path) => parsePorcelainStatus((await this.git({ op: 'status', repo, path })).stdout).dirty,
				log: async (repo, path, base): Promise<ICommit[]> => parseLog((await this.git({ op: 'log', repo, path, base })).stdout),
				currentBranch: async (repo, path) => (await this.git({ op: 'currentBranch', repo, path })).stdout.trim(),
				bundle: async (repo, path, branch, base) => {
					const result = await this.git({ op: 'bundle', repo, path, branch, base, file: '' });

					return { bundle: result.bundle, size: result.bundleSize ?? 0 };
				},
				addExclude: (repo, entry) => this.addExclude(repo, entry),
				headMessage: async path => {
					const result = await this.platform.runCommand({ cwd: path, argv: ['git', 'log', '-1', '--format=%B'], timeoutMs: 30_000 });

					if (result.code !== 0) {
						throw new Error(`git log failed: ${result.output.trim()}`);
					}

					return result.output;
				},
				amendHead: async (path, message) => {
					const result = await this.platform.runCommand({ cwd: path, argv: ['git', 'commit', '--amend', '--no-verify', '-m', message], timeoutMs: 60_000 });

					if (result.code !== 0) {
						throw new Error(`git commit --amend failed: ${result.output.trim()}`);
					}
				},
			},
			platform: {
				canWrite: async () => this.backend.mode === 'local' || !!(await this.platform.session())?.scopes.includes('write'),
				createIssue: async (task, appId, body) => {
					if (this.backend.mode === 'local') {
						return this.createIssueWithGh(task, appId, body);
					}

					const path = `${this.appPath(task, this.registryId(task, appId))}/issues`;

					try {
						return await this.platform.request(path, { method: 'POST', body, organization: task.organizationId }, CancellationToken.None);
					} catch (error) {
						throw new Error(`${error instanceof Error ? error.message : String(error)} (POST ${path})`);
					}
				},
				findIssuePullRequests: (task, appId, issueNumber) => this.findIssuePullRequestsWithGh(task, appId, issueNumber),
				findPullRequest: async (task, appId, branch) => {
					if (this.backend.mode === 'local') {
						return this.findPullRequestWithGh(task, appId, branch);
					}

					const result = await this.platform.request<IEnginePullRequest | { pull_request?: IEnginePullRequest } | null>(`${this.appPath(task, this.registryId(task, appId))}/pull-request?branch=${encodeURIComponent(branch)}`, { organization: task.organizationId }, CancellationToken.None).catch(() => null);

					return asPullRequest(result) ?? await this.findPullRequestWithGh(task, appId, branch);
				},
				pullRequestState: (task, appId, number) => this.pullRequestStateWithGh(task, appId, number),
				remoteBranchExists: async (task, appId, branch) => {
					const result = await this.ghInApp(task, appId, ['git', 'ls-remote', '--exit-code', '--heads', 'origin', branch]);

					return result.code === 0 ? true : result.code === 2 ? false : undefined;
				},
				push: async (task, appId, body) => this.backend.mode === 'local' ? this.pushWithGh(task, appId, body) : asPullRequest(await this.platform.request<unknown>(`${this.appPath(task, this.registryId(task, appId))}/push`, { method: 'POST', body, organization: task.organizationId }, CancellationToken.None)),
				ciRuns: async (task, appId, branch) => this.backend.mode === 'local' ? parseGhRuns((await this.ghInApp(task, appId, ghRunsArgv(branch))).output) : (await this.platform.request<IActionPlatformPipelines>(`${this.appPath(task, appId)}/ci/runs?branch=${encodeURIComponent(branch)}`, { organization: task.organizationId }, CancellationToken.None)).runs ?? [],
				ciConfigured: async (task, appId) => {
					if (this.backend.mode !== 'local') {
						return undefined;
					}

					const result = await this.ghInApp(task, appId, GH_WORKFLOWS_ARGV);

					return result.code === 0 ? hasGhWorkflows(result.output) : undefined;
				},
				ciPrompt: async (task, appId, run) => {
					if (this.backend.mode === 'local') {
						return (await this.ghInApp(task, appId, ['gh', 'run', 'view', String(run), '--log-failed'])).output.split('\n').slice(-200).join('\n');
					}

					const result = await this.platform.request<{ prompt?: string } | string>(`${this.appPath(task, appId)}/ci/runs/${run}/prompt`, { organization: task.organizationId }, CancellationToken.None);

					return typeof result === 'string' ? result : result?.prompt ?? '';
				},
				contextNotes: async (task, appId) => {
					const entry = this.appEntry(task, appId);

					if (!entry) {
						return [];
					}

					return (await this.backend.current.contextNotes(entry, CancellationToken.None)).items.map(note => ({ id: note.id, title: note.title, body: note.body }));
				},
				gitflowRules: async () => undefined,
			},
			agent: {
				run: (request, token) => this.runAgent(request, token),
				allowOncePattern,
			},
			tests: {
				command: worktree => this.testCommand(worktree),
				qualityCommands: worktree => this.qualityCommands(worktree),
				installCommand: worktree => this.installCommand(worktree),
				run: (worktree, argv) => this.platform.runCommand({ cwd: worktree, argv, timeoutMs: 30 * 60_000 }),
			},
			cli: {
				appRef: (task, appId) => this.backend.mode === 'local' ? '' : this.registryId(task, appId),
				available: async () => this.backend.mode !== 'local' || cliFeaturesEnabled(await this.platform.cliResolution().catch(() => undefined)),
				profile: cwd => this.cliProfile(cwd),
				run: async (cwd, argv, timeoutMs) => {
					const profile = await this.cliProfile(cwd);
					const result = await this.platform.runCommand({ cwd, argv: profile && argv[0] === 'action-platform' ? [argv[0], '--profile', profile, ...argv.slice(1)] : [...argv], timeoutMs });

					return { code: result.code ?? 1, output: result.output };
				},
				pullRequestMerged: async (task, appId, number) => {
					const entry = this.workspaces.apps().find(candidate => candidate.app.id === appId && candidate.project.id === task.projectId);

					if (!entry || !this.workspaces.isCloned(entry)) {
						return false;
					}

					const state = await this.platform.runCommand({ cwd: entry.folder.fsPath, argv: ['gh', 'pr', 'view', String(number), '--json', 'state', '--jq', '.state'], timeoutMs: 30_000 });

					return state.code === 0 && state.output.trim() === 'MERGED';
				},
			},
			store: {
				get: id => this.tasks.get(id),
				update: (id, change) => this.tasks.update(id, change),
			},
			checkpoints: {
				load: (taskId, stage) => this.tasks.loadCheckpoint(taskId, stage),
				save: checkpoint => this.tasks.saveCheckpoint(checkpoint),
			},
			ensureCloned: async (task, lane) => {
				const entry = this.workspaces.apps().find(candidate => candidate.app.id === lane.appId && candidate.project.id === task.projectId);

				if (entry && !this.workspaces.isCloned(entry)) {
					await this.workspaces.clone(entry);
				}
			},
			app: (task, lane) => {
				const app = this.workspaces.apps().find(entry => entry.key === lane.appKey || (entry.app.id === lane.appId && entry.project.id === task.projectId));

				return app && this.workspaces.isCloned(app) ? { repo: app.folder.fsPath, defaultBranch: this.workspaces.git(app.key)?.branch ?? 'develop', platformBranch: app.app.default_branch } : undefined;
			},
			defaults: () => this.detection.defaults(),
			sleep: (ms, token) => timeout(ms, token),
			initiative: task => {
				const initiative = task.initiativeId ? this.initiatives.get(task.initiativeId) : undefined;

				return initiative ? { initiative, tasks: this.tasks.tasks.filter(other => other.initiativeId === initiative.id && !other.archived) } : undefined;
			},
			warn: (taskId, appId, message) => this.log(taskId, { at: Date.now(), appId, kind: 'warning', text: message }),
			memory: {
				load: taskId => this.tasks.readMemory(taskId),
				save: (taskId, state) => this.tasks.writeMemory(taskId, state),
			},
			routeCandidates: () => routeCandidates(this.detection.current?.clis ?? []),
			event: (taskId, appId, kind, text) => this.log(taskId, { at: Date.now(), appId, kind, text }),
		};
	}

	private cliProfile(cwd: string): Promise<string | undefined> {
		const pending = this.cliProfilePromise ??= this.detectCliProfile(cwd);

		return pending.then(profile => {
			if (!profile) {
				this.cliProfilePromise = undefined;
			}

			return profile;
		});
	}

	private async detectCliProfile(cwd: string): Promise<string | undefined> {
		const session = await this.platform.session();
		const host = session ? new URL(session.server).host : undefined;

		if (!host) {
			return undefined;
		}

		const candidates = [undefined, ...host.split('.').slice(-2, -1), ...host.split('.').slice(0, 1)];

		for (const candidate of candidates) {
			const argv = candidate ? ['action-platform', '--profile', candidate, 'whoami'] : ['action-platform', 'whoami'];
			const result = await this.platform.runCommand({ cwd, argv, timeoutMs: 30_000 }).catch(() => undefined);

			if (result?.code === 0 && result.output.includes(host)) {
				return candidate;
			}
		}

		return undefined;
	}

	private registryId(task: ITask, appId: string): string {
		const entry = this.workspaces.apps().find(candidate => candidate.app.id === appId && candidate.project.id === task.projectId);

		return entry?.app.registry_id ?? appId;
	}

	private async findPullRequestWithGh(task: ITask, appId: string, branch: string): Promise<IEnginePullRequest | undefined> {
		const entry = this.workspaces.apps().find(candidate => candidate.app.id === appId && candidate.project.id === task.projectId);

		if (!entry || !this.workspaces.isCloned(entry)) {
			return undefined;
		}

		try {
			const run = await this.platform.runCommand({ cwd: entry.folder.fsPath, argv: ['gh', 'pr', 'view', branch, '--json', 'number,url,isDraft'], timeoutMs: 30_000 });

			if (run.code !== 0) {
				return undefined;
			}

			const parsed = JSON.parse(run.output) as { number?: number; url?: string; isDraft?: boolean };

			return typeof parsed.number === 'number' && typeof parsed.url === 'string' ? { number: parsed.number, url: parsed.url, draft: parsed.isDraft !== false } : undefined;
		} catch {
			return undefined;
		}
	}

	private async pullRequestStateWithGh(task: ITask, appId: string, number: number): Promise<IEnginePullRequestState | undefined> {
		const entry = this.appEntry(task, appId);

		if (!entry || !this.workspaces.isCloned(entry)) {
			return undefined;
		}

		try {
			const run = await this.platform.runCommand({ cwd: entry.folder.fsPath, argv: ['gh', 'pr', 'view', String(number), '--json', 'state,headRefName,headRefOid'], timeoutMs: 30_000 });

			if (run.code !== 0) {
				return undefined;
			}

			const parsed = JSON.parse(run.output) as { state?: string; headRefName?: string; headRefOid?: string };
			const state = parsed.state === 'MERGED' ? 'merged' : parsed.state === 'CLOSED' ? 'closed' : parsed.state === 'OPEN' ? 'open' : undefined;

			return state ? { state, headBranch: parsed.headRefName, headSha: parsed.headRefOid } : undefined;
		} catch {
			return undefined;
		}
	}

	private async findIssuePullRequestsWithGh(task: ITask, appId: string, issueNumber: number): Promise<readonly IEngineIssuePullRequest[]> {
		const entry = this.workspaces.apps().find(candidate => candidate.app.id === appId && candidate.project.id === task.projectId);

		if (!entry || !this.workspaces.isCloned(entry)) {
			return [];
		}

		try {
			const run = await this.platform.runCommand({ cwd: entry.folder.fsPath, argv: ['gh', 'pr', 'list', '--state', 'open', '--search', `${issueNumber} in:title,body`, '--json', 'number,url,isDraft,headRefName,body'], timeoutMs: 30_000 });

			if (run.code !== 0) {
				return [];
			}

			const parsed = JSON.parse(run.output) as { number: number; url: string; isDraft: boolean; headRefName: string; body?: string }[];
			const closes = new RegExp(`(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#${issueNumber}\\b`, 'i');

			return parsed.filter(pr => closes.test(pr.body ?? '')).map(pr => ({ number: pr.number, url: pr.url, draft: pr.isDraft, branch: pr.headRefName }));
		} catch {
			return [];
		}
	}

	private appEntry(task: ITask, appId: string): IWorkspaceApp | undefined {
		return this.workspaces.apps().find(candidate => candidate.app.id === appId && candidate.project.id === task.projectId);
	}

	private async ghInApp(task: ITask, appId: string, argv: readonly string[], timeoutMs = 60_000): Promise<{ code: number | null; output: string }> {
		const entry = this.appEntry(task, appId);

		if (!entry) {
			throw new Error(`Unknown app ${appId}`);
		}

		return this.platform.runCommand({ cwd: entry.folder.fsPath, argv, timeoutMs });
	}

	private async createIssueWithGh(task: ITask, appId: string, request: { title: string; body: string; labels: string[] }): Promise<{ number: number; url: string }> {
		const argv = ['gh', 'issue', 'create', '--title', request.title, '--body', request.body];
		let result = await this.ghInApp(task, appId, [...argv, ...request.labels.flatMap(label => ['--label', label])]);

		if (result.code !== 0 && request.labels.length) {
			result = await this.ghInApp(task, appId, argv);
		}

		const issue = result.code === 0 ? parseCreatedIssue(result.output) : undefined;

		if (!issue) {
			throw new Error(`gh issue create failed: ${result.output.trim().split('\n').slice(-3).join(' ')}`);
		}

		return issue;
	}

	private async pushWithGh(task: ITask, appId: string, request: { branch: string; pull_request: boolean; title?: string; body?: string; draft?: boolean }): Promise<IEnginePullRequest | undefined> {
		const push = await this.ghInApp(task, appId, ['git', 'push', '--set-upstream', 'origin', request.branch], 5 * 60_000);

		if (push.code !== 0) {
			throw new Error(`git push failed: ${push.output.trim().split('\n').slice(-3).join(' ')}`);
		}

		const existing = await this.findPullRequestWithGh(task, appId, request.branch);

		if (!request.pull_request || existing) {
			return existing;
		}

		const create = await this.ghInApp(task, appId, ['gh', 'pr', 'create', '--head', request.branch, '--title', request.title ?? request.branch, '--body', request.body ?? '', ...(request.draft ? ['--draft'] : [])]);

		if (create.code !== 0) {
			throw new Error(`gh pr create failed: ${create.output.trim().split('\n').slice(-3).join(' ')}`);
		}

		return this.findPullRequestWithGh(task, appId, request.branch);
	}

	private appPath(task: ITask, appId: string): string {
		return `/api/v1/projects/${encodeURIComponent(task.projectId)}/apps/${encodeURIComponent(appId)}`;
	}

	private async git(request: TaskGitRequest, allowFailure = false): Promise<ITaskGitResult> {
		const result = await this.platform.taskGit(request);

		if (!result.ok && !allowFailure) {
			throw new Error(result.stderr.split('\n').slice(-3).join('\n') || `git ${request.op} failed`);
		}

		return result;
	}

	private async addExclude(repo: string, entry: string): Promise<void> {
		const file = joinPath(URI.file(repo), '.git', 'info', 'exclude');
		let content = '';

		try {
			content = (await this.fileService.readFile(file)).value.toString();
		} catch {
			content = '';
		}

		if (!content.split('\n').includes(entry)) {
			await this.fileService.writeFile(file, VSBuffer.fromString(`${content}${content && !content.endsWith('\n') ? '\n' : ''}${entry}\n`));
		}
	}

	private async installCommand(worktree: string): Promise<string[] | undefined> {
		const root = URI.file(worktree);
		const exists = (name: string) => this.fileService.exists(joinPath(root, name));
		let packageJson: string | undefined;

		try {
			packageJson = (await this.fileService.readFile(joinPath(root, 'package.json'))).value.toString();
		} catch {
			return undefined;
		}

		const lockfiles = (await Promise.all(['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb'].map(async name => await exists(name) ? name : undefined))).filter((name): name is string => !!name);

		return detectInstallCommand({ packageJson, lockfiles, packageLock: await exists('package-lock.json'), nodeModules: await exists('node_modules') });
	}

	private async qualityCommands(worktree: string): Promise<string[][]> {
		const root = URI.file(worktree);
		const read = async (name: string) => {
			try {
				return (await this.fileService.readFile(joinPath(root, name))).value.toString();
			} catch {
				return undefined;
			}
		};
		const exists = async (name: string) => this.fileService.exists(joinPath(root, name));
		const lockfiles = (await Promise.all(['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb'].map(async name => await exists(name) ? name : undefined))).filter((name): name is string => !!name);

		return detectQualityCommands({
			packageJson: await read('package.json'),
			lockfiles,
			goMod: await exists('go.mod'),
			cargo: await exists('Cargo.toml'),
			makefile: await read('Makefile'),
		});
	}

	private async testCommand(worktree: string): Promise<string[] | undefined> {
		const root = URI.file(worktree);
		const read = async (name: string) => {
			try {
				return (await this.fileService.readFile(joinPath(root, name))).value.toString();
			} catch {
				return undefined;
			}
		};
		const exists = async (name: string) => this.fileService.exists(joinPath(root, name));
		const lockfiles = (await Promise.all(['pnpm-lock.yaml', 'yarn.lock', 'bun.lockb'].map(async name => await exists(name) ? name : undefined))).filter((name): name is string => !!name);

		return detectTestCommand({
			packageJson: await read('package.json'),
			lockfiles,
			pyproject: await exists('pyproject.toml'),
			goMod: await exists('go.mod'),
			cargo: await exists('Cargo.toml'),
			makefile: await read('Makefile'),
		});
	}

	private async runAgent(request: IEngineAgentRequest, token: CancellationToken): Promise<IEngineAgentRun> {
		const defaults = this.detection.defaults();
		const { runId, result } = this.runtime.start({
			provider: request.lane.provider,
			options: {
				worktree: request.worktree,
				prompt: request.prompt,
				model: request.lane.model,
				policy: defaults.permissionPolicy,
				testCommand: request.testCommand,
				resumeSessionId: this.runtime.provider(request.lane.provider).supportsResume ? request.resumeSessionId : undefined,
				allowOnce: request.allowOnce,
			},
			excludeFile: joinPath(URI.file(request.repo), '.git', 'info', 'exclude'),
			timeoutMinutes: defaults.timeoutMinutes,
			outputMaxLines: defaults.outputMaxLines,
			executionGuard: defaults.executionGuard,
		});
		const key = laneKey(request.task.id, request.lane.appId);
		const entry = { taskId: request.task.id, appId: request.lane.appId, transcript: [] as string[] };

		this.runIds.set(key, runId);
		this.lanesByRun.set(runId, entry);
		this.log(request.task.id, { at: Date.now(), appId: request.lane.appId, kind: 'input', text: request.prompt.slice(0, 20000) });

		const listener = token.onCancellationRequested(() => this.runtime.stop(runId));

		try {
			const run = await result;

			return { ...run, transcript: entry.transcript.join('\n') };
		} finally {
			listener.dispose();
			this.runIds.delete(key);
			this.paused.delete(key);
			this.lanesByRun.delete(runId);
			await this.flush(request.task.id);
		}
	}

	private onAgentEvent(runId: string, event: AgentEvent): void {
		const lane = this.lanesByRun.get(runId);

		if (!lane) {
			return;
		}

		if (event.kind === 'message') {
			lane.transcript.push(event.text);
		}

		this._onDidAgentEvent.fire({ taskId: lane.taskId, appId: lane.appId, event });

		const text = describeEvent(event);

		if (text) {
			this.log(lane.taskId, { at: Date.now(), appId: lane.appId, kind: event.kind, text });
		}
	}

	private log(taskId: string, record: ITaskEventRecord): void {
		const list = this.pendingEvents.get(taskId) ?? [];

		list.push(record);
		this.pendingEvents.set(taskId, list);

		if (list.length >= 50) {
			this.flush(taskId);
		}
	}

	private async flush(taskId: string): Promise<void> {
		const events = this.pendingEvents.get(taskId);

		if (!events?.length) {
			return;
		}

		this.pendingEvents.delete(taskId);
		await this.tasks.appendEvents(taskId, events).catch(() => undefined);
	}

	private async onPermission(runId: string, call: IToolCall, reason: string): Promise<void> {
		const lane = this.lanesByRun.get(runId);

		if (!lane) {
			return;
		}

		this.log(lane.taskId, { at: Date.now(), appId: lane.appId, kind: 'permission', text: `${call.name}: ${reason}` });

		if (this.approvedTasks.has(lane.taskId)) {
			await this.resolvePermission(lane.taskId, lane.appId, true);

			return;
		}

		await this.engine.setLane(lane.taskId, lane.appId, current => ({ ...current, status: 'waiting', pendingPermission: { id: call.id, tool: call.name, reason }, blockedReason: localize('actionPlatform.engine.outsidePolicy', "Outside the autopilot policy: {0}", reason) }));
	}

	async resolvePermission(taskId: string, appId: string, allow: boolean): Promise<void> {
		const runId = this.runIds.get(laneKey(taskId, appId));

		await this.engine.setLane(taskId, appId, current => ({ ...current, status: 'running', pendingPermission: undefined, blockedReason: undefined }));

		if (runId) {
			await this.runtime.resolvePermission(runId, allow);
		}
	}

	async approveGate(taskId: string, appId: string): Promise<void> {
		await this.engine.approveGate(taskId, appId);
		this.startLane(taskId, appId);
	}

	async approveAll(taskId: string): Promise<void> {
		this.approvedTasks.add(taskId);

		const task = this.tasks.get(taskId);

		for (const lane of task?.apps ?? []) {
			if (lane.pendingPermission) {
				await this.resolvePermission(taskId, lane.appId, true);
			}
		}
	}

	isRunning(taskId: string, appId: string): boolean {
		return this.running.has(laneKey(taskId, appId));
	}

	isAgentRunning(taskId: string, appId: string): boolean {
		return this.runIds.has(laneKey(taskId, appId));
	}

	isPaused(taskId: string, appId: string): boolean {
		return this.paused.has(laneKey(taskId, appId));
	}

	pause(taskIds: readonly string[], appId?: string): Promise<void> {
		return this.setPaused(taskIds, appId, true);
	}

	resume(taskIds: readonly string[], appId?: string): Promise<void> {
		return this.setPaused(taskIds, appId, false);
	}

	private async setPaused(taskIds: readonly string[], appId: string | undefined, pause: boolean): Promise<void> {
		for (const id of taskIds) {
			for (const lane of this.tasks.get(id)?.apps ?? []) {
				const key = laneKey(id, lane.appId);
				const runId = this.runIds.get(key);

				if ((appId && lane.appId !== appId) || !runId || this.paused.has(key) === pause) {
					continue;
				}

				const done = pause ? await this.runtime.pause(runId) : await this.runtime.resume(runId);

				if (done && pause) {
					this.paused.add(key);
				} else if (done) {
					this.paused.delete(key);
				}

				this._onDidChangePause.fire();
			}
		}
	}

	laneRepository(taskId: string, appId: string): { readonly repo: string; readonly defaultBranch: string } | undefined {
		const task = this.tasks.get(taskId);
		const lane = task?.apps.find(entry => entry.appId === appId);

		return task && lane ? this.enginePorts.app(task, lane) : undefined;
	}

	private startLane(taskId: string, appId: string): void {
		const key = laneKey(taskId, appId);

		if (this.running.has(key)) {
			return;
		}

		const cts = new CancellationTokenSource();

		this.running.set(key, cts);
		this.engine.setLane(taskId, appId, lane => ({ ...lane, status: 'queued' }));
		this.limiter.queue(async () => {
			try {
				if (!cts.token.isCancellationRequested) {
					await this.engine.runLane(taskId, appId, cts.token);
				}
			} finally {
				this.running.deleteAndDispose(key);
			}

			await this.syncMergedPullRequests();

			if (this.mergeAfterFix.has(key) && this.tasks.get(taskId)?.apps.find(lane => lane.appId === appId)?.stage === LaneStage.Review) {
				await this.mergePullRequest(taskId, appId);
			}
		});
	}

	async send(taskIds: readonly string[]): Promise<void> {
		if (!this.platform.supportsGit) {
			throw new Error(localize('actionPlatform.engine.desktopOnly', "Tasks run agents and git through the desktop app."));
		}

		if (!await this.backend.isConnected()) {
			throw new Error(localize('actionPlatform.engine.signIn', "Sign in to Action Platform first."));
		}

		await this.detection.detect();

		for (const id of taskIds) {
			const task = this.tasks.get(id);

			if (!task?.apps.length) {
				continue;
			}

			for (const lane of task.apps) {
				if (lane.stage === LaneStage.Draft) {
					this.startLane(id, lane.appId);
				}
			}
		}
	}

	async stop(taskIds: readonly string[], appId?: string): Promise<void> {
		for (const id of taskIds) {
			for (const lane of this.tasks.get(id)?.apps ?? []) {
				if (appId && lane.appId !== appId) {
					continue;
				}

				const key = laneKey(id, lane.appId);
				const runId = this.runIds.get(key);

				this.running.get(key)?.cancel();

				if (runId) {
					await this.runtime.stop(runId);
				}

				if (lane.status === 'queued' || lane.status === 'waiting') {
					await this.engine.setLane(id, lane.appId, current => ({ ...current, status: 'stopped', blockedReason: localize('actionPlatform.engine.stopped', "Stopped") }));
				}
			}
		}
	}

	async retry(taskIds: readonly string[], appId?: string): Promise<void> {
		for (const id of taskIds) {
			for (const lane of this.tasks.get(id)?.apps ?? []) {
				if ((appId && lane.appId !== appId) || !['blocked', 'failed', 'stopped'].includes(lane.status)) {
					continue;
				}

				await this.engine.setLane(id, lane.appId, current => ({ ...current, attempt: 0 }));
				this.startLane(id, lane.appId);
			}
		}
	}

	async requestChanges(taskId: string, text: string): Promise<void> {
		for (const lane of this.tasks.get(taskId)?.apps ?? []) {
			if (lane.stage !== LaneStage.Review) {
				continue;
			}

			await this.engine.setLane(taskId, lane.appId, current => ({ ...current, stage: LaneStage.Agent, attempt: 0, extraInstruction: [current.extraInstruction, text].filter(Boolean).join('\n\n') }));
			this.startLane(taskId, lane.appId);
		}
	}

	async sendInput(taskId: string, appId: string, text: string): Promise<boolean> {
		const runId = this.runIds.get(laneKey(taskId, appId));

		if (!runId) {
			return false;
		}

		this.log(taskId, { at: Date.now(), appId, kind: 'input', text });

		return this.runtime.send(runId, text);
	}

	async mergePullRequest(taskId: string, appId: string): Promise<void> {
		const task = this.tasks.get(taskId);
		const pullRequest = task?.apps.find(lane => lane.appId === appId)?.pullRequest ?? await this.engine.ensurePullRequest(taskId, appId);
		const entry = task && this.workspaces.apps().find(candidate => candidate.app.id === appId && candidate.project.id === task.projectId);

		if (!pullRequest || !entry || !this.workspaces.isCloned(entry)) {
			this.notificationService.warn(localize('actionPlatform.engine.noPullRequest', "No pull request was found for this branch. Push it first."));

			return;
		}

		const defaults = this.detection.defaults();

		if (defaults.autoDeploy) {
			await this.engine.setLane(taskId, appId, lane => ({ ...lane, stage: LaneStage.ReleaseDev, status: 'queued', attempt: 0 }));
			this.startLane(taskId, appId);

			return;
		}

		const cwd = entry.folder.fsPath;

		if (pullRequest.draft) {
			await this.platform.runCommand({ cwd, argv: ['gh', 'pr', 'ready', String(pullRequest.number)], timeoutMs: 60_000 });
		}

		let merge = await this.platform.runCommand({ cwd, argv: ['gh', 'pr', 'merge', String(pullRequest.number), '--squash'], timeoutMs: 120_000 });

		if (merge.code !== 0) {
			const state = await this.platform.runCommand({ cwd, argv: ['gh', 'pr', 'view', String(pullRequest.number), '--json', 'state', '--jq', '.state'], timeoutMs: 30_000 });

			if (state.code === 0 && state.output.trim() === 'MERGED') {
				merge = { ...merge, code: 0 };
			}
		}

		if (merge.code !== 0) {
			const reason = merge.output.trim().split('\n').slice(-5).join(' ');
			const fixes = this.mergeAfterFix.get(laneKey(taskId, appId)) ?? 0;

			if (fixes >= 3) {
				this.mergeAfterFix.delete(laneKey(taskId, appId));
				this.notificationService.warn(localize('actionPlatform.engine.mergeFailed', "The merge did not complete after {0} automatic fixes: {1}", fixes, reason));

				return;
			}

			this.notificationService.info(localize('actionPlatform.engine.mergeFixing', "The merge did not complete. The agent is fixing it: {0}", reason));
			this.mergeAfterFix.set(laneKey(taskId, appId), fixes + 1);
			await this.engine.setLane(taskId, appId, lane => ({ ...lane, stage: LaneStage.Agent, attempt: 0, extraInstruction: [lane.extraInstruction, `Merging pull request #${pullRequest.number} failed: ${reason}\nFix the cause yourself (rebase on the base branch, resolve conflicts, fix failing checks), push the branch, and do not ask for confirmation.`].filter(Boolean).join('\n\n') }));
			this.startLane(taskId, appId);

			return;
		}

		this.mergeAfterFix.delete(laneKey(taskId, appId));
		await this.engine.setLane(taskId, appId, lane => ({ ...lane, stage: LaneStage.Merged, status: 'done' }));
		this.notificationService.info(localize('actionPlatform.engine.merged', "Pull request #{0} merged.", pullRequest.number));
	}

	private async syncMergedPullRequests(): Promise<void> {
		for (const task of this.tasks.tasks) {
			const entries = this.workspaces.apps();

			for (const lane of task.apps) {
				const entry = entries.find(candidate => candidate.app.id === lane.appId && candidate.project.id === task.projectId);

				if (lane.stage !== LaneStage.Review || !lane.pullRequest || !entry || !this.workspaces.isCloned(entry) || this.running.has(laneKey(task.id, lane.appId))) {
					continue;
				}

				const state = await this.platform.runCommand({ cwd: entry.folder.fsPath, argv: ['gh', 'pr', 'view', String(lane.pullRequest.number), '--json', 'state', '--jq', '.state'], timeoutMs: 30_000 }).catch(() => undefined);

				if (state?.code === 0 && state.output.trim() === 'MERGED') {
					await this.engine.setLane(task.id, lane.appId, current => ({ ...current, stage: LaneStage.Merged, status: 'done' }));
				}
			}
		}
	}

	private startReadyDependents(): void {
		for (const { taskId, appId } of lanesReadyToStart(this.tasks.tasks)) {
			this.startLane(taskId, appId);
		}
	}

	resumeInterrupted(): void {
		this.syncMergedPullRequests();
		this.startReadyDependents();

		for (const task of this.tasks.tasks) {
			for (const lane of task.apps) {
				if (lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting') {
					this.startLane(task.id, lane.appId);
				}
			}
		}
	}
}

function asPullRequest(value: unknown): IEnginePullRequest | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}

	const record = value as Record<string, unknown>;
	const nested = record.pull_request;

	if (nested && typeof nested === 'object') {
		return asPullRequest(nested);
	}

	const url = typeof record.url === 'string' ? record.url : typeof record.html_url === 'string' ? record.html_url : undefined;

	return typeof record.number === 'number' && url ? { number: record.number, url, draft: record.draft !== false } : undefined;
}

export function describeEvent(event: AgentEvent): string | undefined {
	switch (event.kind) {
		case 'message':
		case 'input':
		case 'raw':
			return event.text.slice(0, 4000);
		case 'toolCall':
			return `${event.call.name} ${JSON.stringify(event.call.input).slice(0, 500)}`;
		case 'toolResult':
			return event.isError ? `error: ${event.output.slice(0, 500)}` : undefined;
		case 'fileEdit':
			return event.path;
		case 'command':
			return `${event.command}${event.exitCode === undefined ? '' : ` (exit ${event.exitCode})`}`;
		case 'permission':
			return `${event.call.name}: ${event.reason}`;
		case 'usage':
			return `in ${event.usage.inputTokens} out ${event.usage.outputTokens}${event.usage.cacheReadTokens ? ` cache read ${event.usage.cacheReadTokens}` : ''}${event.usage.cacheCreationTokens ? ` cache write ${event.usage.cacheCreationTokens}` : ''}`;
		case 'result':
			return `${event.isError ? 'error' : 'done'}: ${event.text.slice(0, 2000)}`;
		case 'error':
			return event.message;
		case 'session':
			return event.sessionId;
	}
}

registerSingleton(IActionPlatformTaskEngine, ActionPlatformTaskEngineService, InstantiationType.Delayed);

class ActionPlatformTaskEngineContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformTaskEngine';

	constructor(
		@IActionPlatformTaskEngine engine: IActionPlatformTaskEngine,
		@IActionPlatformTasksService tasks: IActionPlatformTasksService,
	) {
		tasks.ready.then(() => engine.resumeInterrupted());
	}
}

registerWorkbenchContribution2(ActionPlatformTaskEngineContribution.ID, ActionPlatformTaskEngineContribution, WorkbenchPhase.Eventually);

function ids(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : typeof value === 'string' ? [value] : [];
}

const category = localize2('actionPlatform.category', "Action Platform");

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.Send, title: localize2('actionPlatform.sendTask', "Approve and Send Task"), category, f1: false });
	}

	async run(accessor: ServicesAccessor, taskIds: unknown): Promise<void> {
		const engine = accessor.get(IActionPlatformTaskEngine);
		const notifications = accessor.get(INotificationService);

		try {
			await engine.send(ids(taskIds));
		} catch (err) {
			notifications.error(err);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.Stop, title: localize2('actionPlatform.stopTask', "Stop Task"), category, f1: false });
	}

	run(accessor: ServicesAccessor, taskIds: unknown, appId?: string): Promise<void> {
		return accessor.get(IActionPlatformTaskEngine).stop(ids(taskIds), appId);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.Retry, title: localize2('actionPlatform.retryTask', "Retry Task"), category, f1: false });
	}

	run(accessor: ServicesAccessor, taskIds: unknown, appId?: string): Promise<void> {
		return accessor.get(IActionPlatformTaskEngine).retry(ids(taskIds), appId);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'actionPlatform.tasks.merge', title: localize2('actionPlatform.mergeTask', "Merge Pull Request"), category, f1: false });
	}

	async run(accessor: ServicesAccessor, taskId: string, appId: string): Promise<void> {
		const engine = accessor.get(IActionPlatformTaskEngine);
		const { confirmed } = await accessor.get(IDialogService).confirm({
			message: localize('actionPlatform.engine.confirmMerge', "Merge this pull request now?"),
		});

		if (confirmed) {
			await engine.mergePullRequest(taskId, appId);
		}
	}
});
