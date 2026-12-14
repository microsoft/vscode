/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTasks.css';
import './media/actionPlatformMissionControl.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { parsePorcelainStatus } from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ICommit, parseLog } from '../common/actionPlatformTaskEngine.js';
import {
	canRunLaneAction,
	IDiffFile,
	ILaneContext,
	inspectStage,
	LaneAction,
	laneStageState,
	LIVE_FILTERS,
	LiveFilter,
	matchesLiveFilter,
	missionCounters,
	parseDiffStat,
	retryInfo,
	taskStageState,
} from '../common/actionPlatformMissionControl.js';
import { ITask, ITaskApp, LANE_STAGES, LaneStage, readyToSend, TaskState } from '../common/actionPlatformTasks.js';
import { IActionPlatformContextUpdates } from './actionPlatformContextUpdates.js';
import { IActionPlatformEventBus } from './actionPlatformEventBus.js';
import { button, formatElapsed, laneElapsed, laneStatusClass, laneStatusLabel, laneUsageLabel, renderCounters, stageLabel, stageStateLabel } from './actionPlatformMissionControlParts.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { describeEvent, IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { ActionPlatformTaskCommands, stateLabel } from './actionPlatformTasksEditor.js';
import { IActionPlatformTasksService, ITaskEventRecord } from './actionPlatformTasksService.js';

export const enum ActionPlatformMissionControlCommands {
	OpenMissionControl = 'actionPlatform.openMissionControl',
	StopAll = 'actionPlatform.tasks.stopAll',
	PauseAll = 'actionPlatform.tasks.pauseAll',
	Merge = 'actionPlatform.tasks.merge',
}

const taskIcon = registerIcon('action-platform-task-icon', Codicon.rocket, localize('actionPlatform.taskIcon', "Icon of the Action Platform task page."));

const LIVE_LIMIT = 2000;

type DetailTab = 'live' | 'input' | 'changes' | 'tests' | 'git' | 'context';

const DETAIL_TABS: readonly DetailTab[] = ['live', 'input', 'changes', 'tests', 'git', 'context'];

function tabLabel(tab: DetailTab): string {
	switch (tab) {
		case 'live': return localize('actionPlatform.mc.tab.live', "Live");
		case 'input': return localize('actionPlatform.mc.tab.input', "Input");
		case 'changes': return localize('actionPlatform.mc.tab.changes', "Changes");
		case 'tests': return localize('actionPlatform.mc.tab.tests', "Tests");
		case 'git': return localize('actionPlatform.mc.tab.git', "Git");
		case 'context': return localize('actionPlatform.mc.tab.context', "Context");
	}
}

function liveFilterLabel(filter: LiveFilter): string {
	switch (filter) {
		case 'all': return localize('actionPlatform.mc.filter.all', "All");
		case 'messages': return localize('actionPlatform.mc.filter.messages', "Messages");
		case 'tools': return localize('actionPlatform.mc.filter.tools', "Tools");
		case 'commands': return localize('actionPlatform.mc.filter.commands', "Commands");
		case 'tests': return localize('actionPlatform.mc.filter.tests', "Tests");
	}
}

export class ActionPlatformTaskInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformTask';

	readonly resource = undefined;

	constructor(readonly taskId: string, private title = '') {
		super();
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformTaskInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || (other instanceof ActionPlatformTaskInput && other.taskId === this.taskId);
	}

	override getName(): string {
		return this.title ? `${this.taskId} ${this.title}` : this.taskId;
	}

	override getIcon(): ThemeIcon {
		return taskIcon;
	}

	setTitle(title: string): void {
		if (title !== this.title) {
			this.title = title;
			this._onDidChangeLabel.fire();
		}
	}
}

interface IGitInfo {
	readonly files: readonly IDiffFile[];
	readonly commits: readonly ICommit[];
	readonly ahead: number;
	readonly behind: number;
	readonly upstream?: string;
	readonly dirty: boolean;
	readonly base: string;
	readonly error?: string;
}

export class ActionPlatformMissionControlEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformTask';

	private root: HTMLElement | undefined;
	private main: HTMLElement | undefined;
	private detail: HTMLElement | undefined;
	private logElement: HTMLElement | undefined;
	private readonly mainStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly detailStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.render(), 100));
	private readonly liveScheduler = this._register(new RunOnceScheduler(() => this.flushLive(), 100));
	private taskId: string | undefined;
	private selectedApp: string | undefined;
	private inspected: { appId: string; stage: LaneStage } | undefined;
	private tab: DetailTab = 'live';
	private liveFilter: LiveFilter = 'all';
	private autoScroll = true;
	private livePaused = false;
	private live: ITaskEventRecord[] = [];
	private pendingLive: ITaskEventRecord[] = [];
	private readonly drafts = new Map<string, string>();
	private readonly git = new Map<string, IGitInfo>();
	private signedIn = false;
	private canWrite = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storage: IStorageService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
		@IActionPlatformTaskEngine private readonly engine: IActionPlatformTaskEngine,
		@IActionPlatformContextUpdates private readonly contextUpdates: IActionPlatformContextUpdates,
		@IActionPlatformEventBus private readonly bus: IActionPlatformEventBus,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IHostService private readonly hostService: IHostService,
	) {
		super(ActionPlatformMissionControlEditor.ID, group, telemetryService, themeService, storage);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks.ap-mc'));

		const page = append(this.root, $('.ap-t-page'));

		this.main = append(page, $('.ap-mc-main'));
		this.detail = append(page, $('.ap-mc-detail'));
		this._register(this.tasksService.onDidChangeTasks(ids => {
			if (this.taskId && ids.includes(this.taskId)) {
				this.renderScheduler.schedule();
			}
		}));
		this._register(this.engine.onDidChangePause(() => this.renderScheduler.schedule()));
		this._register(this.engine.onDidAgentEvent(({ taskId, appId, event }) => {
			const text = describeEvent(event);

			if (taskId === this.taskId && text) {
				this.pendingLive.push({ at: Date.now(), appId, kind: event.kind, text });

				if (!this.liveScheduler.isScheduled()) {
					this.liveScheduler.schedule();
				}
			}
		}));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this.loadSession();
	}

	override async setInput(input: ActionPlatformTaskInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);

		if (this.taskId !== input.taskId) {
			this.taskId = input.taskId;
			this.selectedApp = undefined;
			this.inspected = undefined;
			this.live = [];
			this.pendingLive = [];
			this.git.clear();
		}

		await this.tasksService.ready;
		this.live = (await this.tasksService.readEvents(input.taskId)).slice(-LIVE_LIMIT);
		this.render();
	}

	override clearInput(): void {
		this.taskId = undefined;
		super.clearInput();
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
		}
	}

	private async loadSession(): Promise<void> {
		const session = await this.platform.session().catch(() => undefined);

		this.signedIn = !!session;
		this.canWrite = !!session?.scopes.includes('write');
		this.render();
	}

	private get task(): ITask | undefined {
		return this.taskId ? this.tasksService.get(this.taskId) : undefined;
	}

	private isEditing(container: HTMLElement | undefined): boolean {
		const active = getActiveElement();

		return !!container && isHTMLElement(active) && container.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT');
	}

	private render(): void {
		if (!this.main || !this.detail) {
			return;
		}

		const task = this.task;

		if (this.input instanceof ActionPlatformTaskInput && task) {
			this.input.setTitle(task.title);
		}

		if (this.isEditing(this.main) || this.isEditing(this.detail)) {
			this.renderScheduler.schedule(1000);

			return;
		}

		const store = new DisposableStore();

		this.mainStore.value = store;
		clearNode(this.main);

		if (!task) {
			append(this.main, $('.ap-t-empty')).textContent = this.taskId
				? localize('actionPlatform.mc.missing', "Task {0} was not found.", this.taskId)
				: localize('actionPlatform.mc.noTask', "No task selected.");
			clearNode(this.detail);

			return;
		}

		if (!this.selectedApp || !task.apps.some(lane => lane.appId === this.selectedApp)) {
			this.selectedApp = task.apps[0]?.appId;
		}

		this.renderHeader(this.main, task, store);

		if (this.signedIn && !this.canWrite) {
			append(this.main, $('.ap-mc-banner.warn')).textContent = localize('actionPlatform.mc.readOnlyScope', "Token lacks write scope. Agents still edit, test and commit in their local worktrees. Push, pull request and merge steps are blocked: Needs write scope.");
		}

		if (task.state === TaskState.Draft) {
			this.renderDraft(this.main, task, store);
		} else {
			this.renderPipeline(this.main, task);
			this.renderLanes(this.main, task, store);
			this.renderInspector(this.main, task, store);
			this.renderReviewQueue(this.main, task, store);
		}

		this.renderDetail();
	}

	private laneContext(task: ITask, lane: ITaskApp): ILaneContext {
		return {
			agentRunning: this.engine.isAgentRunning(task.id, lane.appId),
			paused: this.engine.isPaused(task.id, lane.appId),
			canWrite: this.canWrite,
			readOnly: this.tasksService.isReadOnly(task.id),
		};
	}

	private renderHeader(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const header = append(container, $('.ap-t-header'));
		const titles = append(header, $('div'));

		append(titles, $('h1')).textContent = task.title;

		const sub = append(titles, $('.ap-t-muted'));

		sub.textContent = `${task.id} \u00b7 ${stateLabel(task.state)}`;

		if (!task.issue && task.createIssue === false) {
			append(sub, $('span')).textContent = ` \u00b7 ${localize('actionPlatform.mc.noIssue', "No issue")}`;
		}

		if (task.issue) {
			const link = append(sub, $('a.ap-mc-link'));

			link.textContent = ` \u00b7 #${task.issue.number}`;
			link.setAttribute('href', task.issue.url);
			store.add(addDisposableListener(link, EventType.CLICK, e => {
				e.preventDefault();
				this.openerService.open(URI.parse(task.issue!.url));
			}));
		}

		const actions = append(header, $('.ap-t-actions.ap-t-end'));
		const anyAgent = task.apps.some(lane => this.engine.isAgentRunning(task.id, lane.appId) && !this.engine.isPaused(task.id, lane.appId));
		const anyPaused = task.apps.some(lane => this.engine.isPaused(task.id, lane.appId));
		const anyActive = task.apps.some(lane => lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting');

		if (anyPaused) {
			button(actions, '.ap-t-btn', localize('actionPlatform.mc.resumeAll', "Resume All"), store, () => this.engine.resume([task.id]));
		} else {
			button(actions, '.ap-t-btn', localize('actionPlatform.mc.pauseAll', "Pause All"), store, () => this.engine.pause([task.id])).disabled = !anyAgent;
		}

		button(actions, '.ap-t-btn', localize('actionPlatform.mc.stopAll', "Stop All"), store, () => this.stopTask(task)).disabled = !anyActive;
		button(actions, '.ap-t-btn', localize('actionPlatform.mc.openAgents', "All Agents"), store, () => this.commandService.executeCommand(ActionPlatformMissionControlCommands.OpenMissionControl));
		append(container, $('.ap-t-muted.ap-mc-subtitle')).textContent = localize('actionPlatform.mc.subtitle', "One task in, one pull request per app out.");
		renderCounters(container, missionCounters([task]));
	}

	private async stopTask(task: ITask): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			message: localize('actionPlatform.mc.confirmStopTask', "Stop every running, waiting and paused agent of this task? Worktrees and branches are kept."),
			primaryButton: localize({ key: 'actionPlatform.mc.stop', comment: ['&& denotes a mnemonic'] }, "&&Stop"),
		});

		if (confirmed) {
			await this.engine.stop([task.id]);
		}
	}

	private renderDraft(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const card = append(container, $('.ap-t-card.info'));

		append(card, $('h2')).textContent = localize('actionPlatform.mc.draft', "Draft");
		append(card, $('.ap-mc-pre')).textContent = task.description;

		const apps = append(card, $('.ap-t-chips'));

		for (const lane of task.apps) {
			append(apps, $('span.ap-t-chip')).textContent = `${lane.appName} \u00b7 ${lane.provider}${lane.model ? ` ${lane.model}` : ''}`;
		}

		const summary = readyToSend(task);

		append(card, $('h2')).textContent = localize('actionPlatform.mc.willCreate', "What will be created");
		append(card, $('div')).textContent = localize('actionPlatform.mc.creates', "{0} issue, {1} worktrees, {2} branches, {3} agents.", summary.issues, summary.worktrees, summary.branches, summary.agents);
		append(card, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.afterSend', "After you send, everything runs on its own: issue, worktrees, agents, tests, commits, push, draft pull requests and CI. Merging stays manual.");

		const actions = append(card, $('.ap-t-actions.ap-mc-gap'));
		const send = button(actions, '.ap-t-btn.primary', localize('actionPlatform.mc.approveSend', "Approve and Send"), store, () => this.commandService.executeCommand(ActionPlatformTaskCommands.Send, [task.id]));

		send.disabled = !this.signedIn || !task.apps.length || this.tasksService.isReadOnly(task.id);
		send.title = this.signedIn ? '' : localize('actionPlatform.mc.signInToSend', "Sign in to send tasks.");
		button(actions, '.ap-t-btn', localize('actionPlatform.mc.edit', "Edit"), store, () => this.commandService.executeCommand(ActionPlatformTaskCommands.NewTask, { editTaskId: task.id }));
		button(actions, '.ap-t-btn', localize('actionPlatform.mc.discardDraft', "Discard Draft"), store, async () => {
			const { confirmed } = await this.dialogService.confirm({ message: localize('actionPlatform.mc.confirmDiscard', "Discard this draft? It is archived and can be shown again from the Tasks list.") });

			if (confirmed) {
				await this.tasksService.archive([task.id]);
			}
		});
	}

	private renderPipeline(container: HTMLElement, task: ITask): void {
		const pipeline = append(container, $('.ap-mc-pipeline'));

		pipeline.setAttribute('role', 'list');
		pipeline.setAttribute('aria-label', localize('actionPlatform.mc.pipeline', "Task pipeline"));

		for (const stage of LANE_STAGES) {
			const view = taskStageState(task, stage);
			const cell = append(pipeline, $(`.ap-mc-stage.${view.state}`));

			cell.setAttribute('role', 'listitem');
			cell.setAttribute('aria-label', `${stageLabel(stage)}: ${stageStateLabel(view.state)}`);
			append(cell, $('.ap-mc-stage-name')).textContent = stageLabel(stage);
			append(cell, $('.ap-mc-stage-state')).textContent = view.at ? `${stageStateLabel(view.state)} \u00b7 ${fromNow(view.at, true)}` : stageStateLabel(view.state);
		}
	}

	private renderLanes(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const list = append(container, $('.ap-mc-lanes'));
		const max = this.detection.defaults().maxRetries;
		const now = Date.now();
		const cards: HTMLElement[] = [];

		list.setAttribute('role', 'list');
		list.setAttribute('aria-label', localize('actionPlatform.mc.lanes', "App lanes"));

		for (const lane of task.apps) {
			const context = this.laneContext(task, lane);
			const card = append(list, $(`.ap-t-card.ap-mc-lane${lane.appId === this.selectedApp ? '.selected' : ''}`));
			const head = append(card, $('.ap-mc-lane-head'));
			const retry = retryInfo(lane, max);

			cards.push(card);
			card.setAttribute('role', 'listitem');
			card.tabIndex = lane.appId === this.selectedApp ? 0 : -1;
			card.setAttribute('aria-label', `${lane.appName}: ${laneStatusLabel(lane.status)}`);
			store.add(addDisposableListener(card, EventType.CLICK, () => this.select(lane.appId)));
			append(head, $('h2')).textContent = lane.appName;
			append(head, $('span.ap-t-muted')).textContent = `${lane.provider}${lane.model ? ` \u00b7 ${lane.model}` : ''}`;
			append(head, $(`span.ap-t-status.${laneStatusClass(lane.status)}`)).textContent = context.paused ? localize('actionPlatform.mc.paused', "Paused") : laneStatusLabel(lane.status);

			if (retry) {
				append(head, $('span.ap-t-muted')).textContent = localize('actionPlatform.mc.retryOf', "retry {0} of {1}", retry.attempt, retry.max);
			}

			const meta = append(card, $('.ap-mc-meta.ap-t-mono'));
			const git = this.git.get(lane.appId);
			const elapsed = laneElapsed(lane, now);
			const parts = [
				lane.branch,
				lane.worktreePath,
				git ? localize('actionPlatform.mc.files', "{0} files +{1} -{2}", git.files.length, git.files.reduce((sum, file) => sum + file.added, 0), git.files.reduce((sum, file) => sum + file.removed, 0)) : undefined,
				this.testsSummary(lane),
				elapsed !== undefined ? formatElapsed(elapsed) : undefined,
				laneUsageLabel(lane) || undefined,
			];

			meta.textContent = parts.filter(Boolean).join(' \u00b7 ');
			this.renderStageChips(card, lane, store);

			const last = this.lastLine(lane.appId);

			if (last) {
				append(card, $('.ap-mc-last.ap-t-mono')).textContent = last;
			}

			if (lane.blockedReason && !lane.pendingPermission) {
				append(card, $(`.ap-mc-banner.${lane.status === 'failed' ? 'fail' : 'warn'}`)).textContent = lane.blockedReason;
			}

			if (lane.pendingPermission) {
				this.renderPermission(card, task, lane, store);
			}

			this.renderLaneActions(card, task, lane, context, store);
		}

		store.add(addDisposableListener(list, EventType.KEY_DOWN, e => {
			const index = cards.findIndex(card => card === getActiveElement());

			if (index < 0 || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) {
				return;
			}

			e.preventDefault();

			const next = cards[(index + (e.key === 'ArrowDown' ? 1 : cards.length - 1)) % cards.length];

			cards.forEach(card => card.tabIndex = card === next ? 0 : -1);
			next.focus();
		}));
	}

	private renderStageChips(container: HTMLElement, lane: ITaskApp, store: DisposableStore): void {
		const chips = append(container, $('.ap-mc-chips'));

		for (const stage of LANE_STAGES) {
			const view = laneStageState(lane, stage);
			const inspected = this.inspected?.appId === lane.appId && this.inspected.stage === stage;
			const chip = button(chips, `.ap-mc-chip.${view.state}`, stageLabel(stage), store, () => {
				this.inspected = inspected ? undefined : { appId: lane.appId, stage };
				this.selectedApp = lane.appId;
				this.render();
			});

			chip.setAttribute('aria-pressed', String(inspected));
			chip.setAttribute('aria-label', localize('actionPlatform.mc.chipLabel', "{0}: {1}. Show input and output.", stageLabel(stage), stageStateLabel(view.state)));
		}
	}

	private renderPermission(container: HTMLElement, task: ITask, lane: ITaskApp, store: DisposableStore): void {
		const permission = lane.pendingPermission!;
		const banner = append(container, $('.ap-mc-banner.review'));

		append(banner, $('div')).textContent = localize('actionPlatform.mc.outsidePolicy', "Outside the autopilot policy: {0}", permission.reason);
		append(banner, $('.ap-t-mono')).textContent = permission.tool;

		const actions = append(banner, $('.ap-t-actions.ap-mc-gap'));

		button(actions, '.ap-t-btn.primary.small', localize('actionPlatform.mc.allowOnce', "Allow Once"), store, () => this.engine.resolvePermission(task.id, lane.appId, true));
		button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.deny', "Deny"), store, () => this.engine.resolvePermission(task.id, lane.appId, false));
	}

	private renderLaneActions(container: HTMLElement, task: ITask, lane: ITaskApp, context: ILaneContext, store: DisposableStore): void {
		const actions = append(container, $('.ap-t-actions.ap-mc-gap'));
		const add = (action: LaneAction, label: string, run: () => unknown) => {
			if (canRunLaneAction(action, lane, context)) {
				button(actions, '.ap-t-btn.small', label, store, run);
			}
		};

		add(LaneAction.OpenWorktree, localize('actionPlatform.mc.openWorktree', "Open Worktree"), () => this.openWorktree(lane, true));
		add(LaneAction.OpenWorktree, localize('actionPlatform.mc.showScm', "Show in Source Control"), () => this.commandService.executeCommand('workbench.view.scm'));
		add(LaneAction.Retry, localize('actionPlatform.mc.retry', "Retry"), () => this.engine.retry([task.id], lane.appId));
		add(LaneAction.SendInstruction, localize('actionPlatform.mc.sendInstruction', "Send Instruction"), () => {
			this.selectedApp = lane.appId;
			this.tab = 'input';
			this.render();
		});
		add(LaneAction.Pause, localize('actionPlatform.mc.pause', "Pause"), () => this.engine.pause([task.id], lane.appId));
		add(LaneAction.Resume, localize('actionPlatform.mc.resume', "Resume"), () => this.engine.resume([task.id], lane.appId));
		add(LaneAction.Stop, localize('actionPlatform.mc.stopLane', "Stop"), () => this.engine.stop([task.id], lane.appId));
	}

	private renderInspector(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const lane = this.inspected && task.apps.find(entry => entry.appId === this.inspected!.appId);

		if (!lane || !this.inspected) {
			return;
		}

		const inspection = inspectStage(lane, this.inspected.stage);
		const panel = append(container, $('.ap-t-card.ap-mc-inspector'));
		const head = append(panel, $('.ap-mc-lane-head'));

		panel.setAttribute('role', 'region');
		panel.setAttribute('aria-label', localize('actionPlatform.mc.inspector', "Stage inspector"));
		append(head, $('h2')).textContent = `${lane.appName} \u00b7 ${stageLabel(inspection.stage)}`;

		if (inspection.startedAt) {
			append(head, $('span.ap-t-muted')).textContent = inspection.finishedAt ? formatElapsed(inspection.finishedAt - inspection.startedAt) : fromNow(inspection.startedAt, true);
		}

		button(head, '.ap-t-btn.small.ap-t-end', localize('actionPlatform.mc.close', "Close"), store, () => {
			this.inspected = undefined;
			this.render();
		});

		const grid = append(panel, $('.ap-mc-io'));
		const input = append(grid, $('div'));
		const output = append(grid, $('div'));

		append(input, $('.ap-mc-label')).textContent = localize('actionPlatform.mc.inputLabel', "Input");
		append(input, $('pre.ap-mc-pre')).textContent = inspection.input ?? localize('actionPlatform.mc.noInput', "Nothing was sent for this stage.");
		append(output, $('.ap-mc-label')).textContent = localize('actionPlatform.mc.outputLabel', "Output");
		append(output, $('pre.ap-mc-pre')).textContent = [inspection.output, inspection.error].filter(Boolean).join('\n\n') || localize('actionPlatform.mc.noOutput', "No output yet.");
	}

	private renderReviewQueue(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const lanes = task.apps.filter(lane => lane.stage === LaneStage.Review || lane.stage === LaneStage.Merged);

		if (!lanes.length) {
			return;
		}

		const card = append(container, $('.ap-t-card.ap-mc-review'));

		append(card, $('h2')).textContent = localize('actionPlatform.mc.readyForReview', "Ready for review");
		append(card, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.reviewGate', "The only gate: review the diff, then approve or send changes back.");

		for (const lane of lanes) {
			const row = append(card, $('.ap-mc-review-row'));
			const git = this.git.get(lane.appId);

			append(row, $('strong')).textContent = lane.appName;

			const facts = [
				git ? localize('actionPlatform.mc.reviewFiles', "{0} files, {1} commits", git.files.length, git.commits.length) : undefined,
				lane.pullRequest ? `PR #${lane.pullRequest.number}${lane.pullRequest.draft ? localize('actionPlatform.mc.draftSuffix', " (draft)") : ''}` : undefined,
				lane.ci ? `CI ${lane.ci.status}` : undefined,
			];

			append(row, $('span.ap-t-muted')).textContent = facts.filter(Boolean).join(' \u00b7 ');

			const actions = append(row, $('.ap-t-actions.ap-t-end'));

			if (lane.stage === LaneStage.Merged) {
				append(actions, $('span.ap-t-muted')).textContent = localize('actionPlatform.mc.mergedByYou', "Merged by you. The agents never merge on their own.");
				continue;
			}

			const context = this.laneContext(task, lane);

			if (lane.pullRequest) {
				button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.openPr', "Open Pull Request"), store, () => this.openerService.open(URI.parse(lane.pullRequest!.url)));
			}

			if (canRunLaneAction(LaneAction.ReviewDiff, lane, context)) {
				button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.reviewDiff', "Review Diff"), store, () => {
					this.selectedApp = lane.appId;
					this.tab = 'changes';
					this.render();
				});
			}

			const merge = button(actions, '.ap-t-btn.primary.small', localize('actionPlatform.mc.merge', "Merge"), store, () => this.commandService.executeCommand(ActionPlatformMissionControlCommands.Merge, task.id, lane.appId));

			merge.disabled = !canRunLaneAction(LaneAction.Merge, lane, context);
			merge.title = this.canWrite ? '' : localize('actionPlatform.mc.needsWrite', "Needs write scope");
		}

		if (!task.apps.some(lane => canRunLaneAction(LaneAction.RequestChanges, lane, this.laneContext(task, lane)))) {
			return;
		}

		const area = append(card, $('textarea.ap-mc-composer')) as HTMLTextAreaElement;

		area.placeholder = localize('actionPlatform.mc.requestChangesHint', "Describe the changes. The text is sent to every worktree ready for review.");
		area.value = this.drafts.get('review') ?? '';
		store.add(addDisposableListener(area, EventType.INPUT, () => this.drafts.set('review', area.value)));
		button(append(card, $('.ap-t-actions.ap-mc-gap')), '.ap-t-btn', localize('actionPlatform.mc.requestChanges', "Request Changes"), store, async () => {
			const text = area.value.trim();

			if (!text) {
				return;
			}

			this.drafts.delete('review');
			area.blur();
			this.bus.emit({ taskId: task.id, kind: 'input', text, source: 'you' });
			await this.engine.requestChanges(task.id, text);
		});
	}

	private select(appId: string): void {
		if (this.selectedApp !== appId) {
			this.selectedApp = appId;
			this.render();
		}
	}

	private lastLine(appId: string): string | undefined {
		for (let i = this.live.length - 1; i >= 0; i--) {
			const event = this.live[i];

			if (event.appId === appId && event.kind !== 'usage' && event.kind !== 'session' && event.kind !== 'input') {
				return event.text.split('\n').find(line => line.trim())?.slice(0, 200);
			}
		}

		return undefined;
	}

	private testsSummary(lane: ITaskApp): string | undefined {
		const record = [...(lane.stages ?? [])].reverse().find(stage => stage.stage === LaneStage.Tests && stage.status !== 'running');

		if (!record) {
			return undefined;
		}

		return record.status === 'done' ? localize('actionPlatform.mc.testsPassed', "tests passed") : localize('actionPlatform.mc.testsFailed', "tests failed");
	}

	private renderDetail(): void {
		const task = this.task;
		const lane = task?.apps.find(entry => entry.appId === this.selectedApp);

		if (!this.detail) {
			return;
		}

		const store = new DisposableStore();

		this.detailStore.value = store;
		this.logElement = undefined;
		clearNode(this.detail);

		if (!task || !lane || task.state === TaskState.Draft) {
			return;
		}

		const tabs = append(this.detail, $('.ap-t-chips'));

		tabs.setAttribute('role', 'tablist');
		tabs.setAttribute('aria-label', localize('actionPlatform.mc.worktreeTabs', "Worktree of {0}", lane.appName));

		for (const tab of DETAIL_TABS) {
			const element = button(tabs, '.ap-t-chip', tabLabel(tab), store, () => {
				this.tab = tab;
				this.renderDetail();
			});

			element.setAttribute('role', 'tab');
			element.setAttribute('aria-selected', String(tab === this.tab));
			element.setAttribute('aria-pressed', String(tab === this.tab));
		}

		const panel = append(this.detail, $('.ap-t-card.ap-mc-panel'));

		panel.setAttribute('role', 'tabpanel');

		switch (this.tab) {
			case 'live':
				this.renderLive(panel, task, lane, store);
				break;
			case 'input':
				this.renderInputTab(panel, task, lane, store);
				break;
			case 'changes':
				this.renderChanges(panel, lane, store);
				break;
			case 'tests':
				this.renderTests(panel, lane);
				break;
			case 'git':
				this.renderGit(panel, lane, store);
				break;
			case 'context':
				this.renderContext(panel, task, lane, store);
				break;
		}
	}

	private renderLive(panel: HTMLElement, task: ITask, lane: ITaskApp, store: DisposableStore): void {
		const toolbar = append(panel, $('.ap-t-toolbar'));

		for (const filter of LIVE_FILTERS) {
			const chip = button(toolbar, '.ap-t-chip', liveFilterLabel(filter), store, () => {
				this.liveFilter = filter;
				this.renderDetail();
			});

			chip.setAttribute('aria-pressed', String(filter === this.liveFilter));
		}

		const actions = append(toolbar, $('.ap-t-actions.ap-t-end'));
		const scroll = button(actions, '.ap-t-chip', localize('actionPlatform.mc.autoScroll', "Auto-scroll"), store, () => {
			this.autoScroll = !this.autoScroll;
			scroll.setAttribute('aria-pressed', String(this.autoScroll));
		});

		scroll.setAttribute('aria-pressed', String(this.autoScroll));

		const pause = button(actions, '.ap-t-chip', localize('actionPlatform.mc.pauseOutput', "Pause Output"), store, () => {
			this.livePaused = !this.livePaused;
			pause.setAttribute('aria-pressed', String(this.livePaused));

			if (!this.livePaused) {
				this.renderDetail();
			}
		});

		pause.setAttribute('aria-pressed', String(this.livePaused));

		if (canRunLaneAction(LaneAction.Stop, lane, this.laneContext(task, lane))) {
			button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.stopLane', "Stop"), store, () => this.engine.stop([task.id], lane.appId));
		}

		const log = append(panel, $('.ap-mc-log.ap-t-mono'));

		log.setAttribute('role', 'log');
		log.setAttribute('aria-live', 'polite');
		log.setAttribute('aria-label', localize('actionPlatform.mc.liveLabel', "Live output of {0}", lane.appName));
		this.logElement = log;

		const events = this.live.filter(event => event.appId === lane.appId && matchesLiveFilter(this.liveFilter, event.kind, event.text));

		if (!events.length) {
			append(log, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.noOutputYet', "No output yet.");
		}

		for (const event of events.slice(-500)) {
			this.appendLogLine(log, event);
		}

		log.scrollTop = log.scrollHeight;
	}

	private appendLogLine(log: HTMLElement, event: ITaskEventRecord): void {
		const line = append(log, $(`.ap-mc-log-line.${event.kind}`));

		append(line, $('span.ap-t-muted')).textContent = `${new Date(event.at).toLocaleTimeString()} ${event.kind} `;
		append(line, $('span')).textContent = event.text;
	}

	private flushLive(): void {
		const events = this.pendingLive;

		this.pendingLive = [];
		this.live = [...this.live, ...events].slice(-LIVE_LIMIT);

		const lane = this.task?.apps.find(entry => entry.appId === this.selectedApp);
		const log = this.logElement;

		if (log && lane && !this.livePaused) {
			const matching = events.filter(event => event.appId === lane.appId && matchesLiveFilter(this.liveFilter, event.kind, event.text));

			if (matching.length && log.firstElementChild?.classList.contains('ap-t-muted')) {
				clearNode(log);
			}

			for (const event of matching) {
				this.appendLogLine(log, event);
			}

			while (log.childElementCount > 500) {
				log.firstElementChild?.remove();
			}

			if (this.autoScroll) {
				log.scrollTop = log.scrollHeight;
			}
		}

		if (events.some(event => event.kind !== 'usage')) {
			this.updateLastLines();
		}
	}

	private updateLastLines(): void {
		if (this.isEditing(this.main) || this.isEditing(this.detail)) {
			return;
		}

		const lanes = this.main?.querySelectorAll('.ap-mc-lane');
		const task = this.task;

		task?.apps.forEach((lane, index) => {
			const card = lanes?.item(index);
			const last = this.lastLine(lane.appId);

			if (!isHTMLElement(card) || !last) {
				return;
			}

			let element = card.querySelector('.ap-mc-last');

			if (!element) {
				element = $('.ap-mc-last.ap-t-mono');
				card.querySelector('.ap-mc-chips')?.after(element);
			}

			element.textContent = last;
		});
	}

	private renderInputTab(panel: HTMLElement, task: ITask, lane: ITaskApp, store: DisposableStore): void {
		append(panel, $('.ap-mc-label')).textContent = localize('actionPlatform.mc.briefing', "Initial briefing");
		append(panel, $('pre.ap-mc-pre')).textContent = lane.briefing ?? inspectStage(lane, LaneStage.Agent).input ?? localize('actionPlatform.mc.noBriefing', "The briefing is built when the agent starts.");

		const sent = this.live.filter(event => event.appId === lane.appId && event.kind === 'input' && event.text !== lane.briefing).slice(1);
		const since = append(panel, $('.ap-mc-label'));

		since.textContent = localize('actionPlatform.mc.sentSince', "Sent since");

		if (!sent.length) {
			append(panel, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.nothingSent', "Nothing sent since the briefing.");
		}

		for (const event of sent) {
			const row = append(panel, $('.ap-mc-log-line'));

			append(row, $('span.ap-t-muted')).textContent = `${new Date(event.at).toLocaleTimeString()} `;
			append(row, $('span')).textContent = event.text;
		}

		const context = this.laneContext(task, lane);
		const area = append(panel, $('textarea.ap-mc-composer')) as HTMLTextAreaElement;
		const key = `input/${lane.appId}`;

		area.placeholder = localize('actionPlatform.mc.instructionHint', "Instruction for the agent working on {0}", lane.appName);
		area.value = this.drafts.get(key) ?? '';
		area.disabled = !canRunLaneAction(LaneAction.SendInstruction, lane, context);
		store.add(addDisposableListener(area, EventType.INPUT, () => this.drafts.set(key, area.value)));

		const actions = append(panel, $('.ap-t-actions.ap-mc-gap'));
		const send = button(actions, '.ap-t-btn.primary', localize('actionPlatform.mc.sendToAgent', "Send to Agent"), store, async () => {
			const text = area.value.trim();

			if (!text) {
				return;
			}

			const delivered = await this.engine.sendInput(task.id, lane.appId, text);

			if (!delivered) {
				this.notificationService.warn(localize('actionPlatform.mc.notDelivered', "The agent is not running. Retry the lane with the instruction instead."));

				return;
			}

			this.bus.emit({ taskId: task.id, appId: lane.appId, kind: 'input', text, source: 'you' });
			this.drafts.delete(key);
			area.value = '';
			this.pendingLive.push({ at: Date.now(), appId: lane.appId, kind: 'input', text });
			this.liveScheduler.schedule();
		});

		send.disabled = area.disabled;

		if (area.disabled) {
			append(actions, $('span.ap-t-muted')).textContent = localize('actionPlatform.mc.agentNotRunning', "Instructions reach the agent while it runs.");
		}
	}

	private renderChanges(panel: HTMLElement, lane: ITaskApp, store: DisposableStore): void {
		const git = this.git.get(lane.appId);
		const toolbar = append(panel, $('.ap-t-toolbar'));

		button(toolbar, '.ap-t-btn.small', localize('actionPlatform.mc.refresh', "Refresh"), store, () => this.loadGit(lane));

		if (lane.worktreePath) {
			button(toolbar, '.ap-t-btn.small', localize('actionPlatform.mc.openNewWindow', "Open Worktree in New Window"), store, () => this.openWorktree(lane, true));
			button(toolbar, '.ap-t-btn.small', localize('actionPlatform.mc.showScm', "Show in Source Control"), store, () => this.commandService.executeCommand('workbench.view.scm'));
		}

		if (!git) {
			this.loadGit(lane);
			append(panel, $('.ap-t-muted')).textContent = lane.worktreePath ? localize('actionPlatform.mc.loading', "Loading...") : localize('actionPlatform.mc.noWorktree', "No worktree yet.");

			return;
		}

		if (git.error) {
			append(panel, $('.ap-mc-banner.fail')).textContent = git.error;

			return;
		}

		if (!git.files.length) {
			append(panel, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.noChanges', "No committed changes against {0} yet.", git.base);
		}

		const list = append(panel, $('.ap-mc-files'));

		list.setAttribute('role', 'list');

		for (const file of git.files) {
			const row = append(list, $('.ap-mc-file'));

			row.setAttribute('role', 'listitem');
			append(row, $('span.ap-t-mono')).textContent = file.path;
			append(row, $('span.ap-mc-added')).textContent = `+${file.added}`;
			append(row, $('span.ap-mc-removed')).textContent = `-${file.removed}`;

			const actions = append(row, $('.ap-t-actions.ap-t-end'));

			button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.diff', "Diff"), store, () => this.openDiff(lane, file.path, git.base));
			button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.openInEditor', "Open in Editor"), store, () => this.editorService.openEditor({ resource: joinPath(URI.file(lane.worktreePath!), file.path) }));
		}
	}

	private renderTests(panel: HTMLElement, lane: ITaskApp): void {
		const runs = (lane.stages ?? []).filter(stage => stage.stage === LaneStage.Tests);

		if (!runs.length) {
			append(panel, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.noTests', "No test run yet.");

			return;
		}

		for (const run of runs.slice(-5).reverse()) {
			const head = append(panel, $('.ap-mc-lane-head'));
			const tone = run.status === 'done' ? 'pass' : run.status === 'failed' ? 'fail' : 'warn';

			append(head, $('strong.ap-t-mono')).textContent = run.input ?? localize('actionPlatform.mc.testCommand', "Test command");
			append(head, $(`span.ap-t-status.${tone}`)).textContent = run.status === 'done' ? localize('actionPlatform.mc.passed', "Passed") : run.status === 'failed' ? localize('actionPlatform.mc.failedTests', "Failed") : localize('actionPlatform.mc.runningTests', "Running");
			append(head, $('span.ap-t-muted')).textContent = fromNow(run.startedAt, true);
			append(panel, $('pre.ap-mc-pre')).textContent = [run.output, run.error?.message].filter(Boolean).join('\n\n') || localize('actionPlatform.mc.noOutput', "No output yet.");
		}
	}

	private renderGit(panel: HTMLElement, lane: ITaskApp, store: DisposableStore): void {
		const git = this.git.get(lane.appId);

		if (!git) {
			this.loadGit(lane);
		}

		const table = append(panel, $('table'));
		const push = !git ? '' : !git.upstream
			? (this.canWrite ? localize('actionPlatform.mc.notPushed', "Not pushed") : localize('actionPlatform.mc.needsWrite', "Needs write scope"))
			: git.ahead ? localize('actionPlatform.mc.toPush', "{0} commits to push", git.ahead) : localize('actionPlatform.mc.pushed', "Pushed");
		const rows: [string, string][] = [
			[localize('actionPlatform.mc.branch', "Branch"), lane.branch ?? ''],
			[localize('actionPlatform.mc.base', "Base"), git?.base ?? 'develop'],
			[localize('actionPlatform.mc.aheadBehind', "Ahead/behind"), git ? `${git.commits.length} / ${git.behind}` : ''],
			[localize('actionPlatform.mc.pushState', "Push state"), push],
			[localize('actionPlatform.mc.pullRequest', "Pull request"), lane.pullRequest ? `#${lane.pullRequest.number}` : ''],
		];

		for (const [label, value] of rows) {
			const row = append(table, $('tr'));

			append(row, $('th')).textContent = label;
			append(row, $('td.ap-t-mono')).textContent = value;
		}

		append(panel, $('.ap-mc-label')).textContent = localize('actionPlatform.mc.commits', "Commits");

		if (!git?.commits.length) {
			append(panel, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.noCommits', "No commits yet.");
		}

		for (const commit of git?.commits ?? []) {
			append(panel, $('.ap-mc-log-line.ap-t-mono')).textContent = `${commit.sha.slice(0, 8)} ${commit.subject}`;
		}

		button(append(panel, $('.ap-t-actions.ap-mc-gap')), '.ap-t-btn.small', localize('actionPlatform.mc.refresh', "Refresh"), store, () => this.loadGit(lane));
	}

	private renderContext(panel: HTMLElement, task: ITask, lane: ITaskApp, store: DisposableStore): void {
		append(panel, $('.ap-mc-label')).textContent = localize('actionPlatform.mc.notesRead', "Context notes read by the agent are part of the briefing in the Input tab.");
		append(panel, $('h2')).textContent = localize('actionPlatform.mc.proposedUpdates', "Proposed Context updates");

		const updates = lane.contextUpdates ?? [];

		if (!updates.length) {
			append(panel, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.noUpdates', "The agent proposed no Context updates.");

			return;
		}

		updates.forEach((update, index) => {
			const card = append(panel, $('.ap-t-card'));
			const head = append(card, $('.ap-mc-lane-head'));

			append(head, $('strong')).textContent = update.title;
			append(head, $('span.ap-t-muted')).textContent = update.kind === 'edit' ? localize('actionPlatform.mc.editNote', "Edit") : localize('actionPlatform.mc.newNote', "New note");

			if (update.tags.length) {
				append(head, $('span.ap-t-muted')).textContent = update.tags.join(', ');
			}

			append(card, $('pre.ap-mc-pre')).textContent = update.body;

			if (update.resolution) {
				append(card, $('.ap-t-muted')).textContent = update.resolution === 'saved' ? localize('actionPlatform.mc.saved', "Saved") : localize('actionPlatform.mc.discarded', "Discarded");

				return;
			}

			const actions = append(card, $('.ap-t-actions'));
			const save = button(actions, '.ap-t-btn.primary.small', localize('actionPlatform.mc.save', "Save"), store, () => this.run(() => this.contextUpdates.save(task.id, lane.appId, index)));

			save.disabled = !this.canWrite;
			save.title = this.canWrite ? '' : localize('actionPlatform.mc.needsWrite', "Needs write scope");
			button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.discard', "Discard"), store, () => this.run(() => this.contextUpdates.discard(task.id, lane.appId, index)));
		});
	}

	private async run(action: () => Promise<unknown>): Promise<void> {
		try {
			await action();
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private async loadGit(lane: ITaskApp): Promise<void> {
		const taskId = this.taskId;
		const repository = taskId ? this.engine.laneRepository(taskId, lane.appId) : undefined;

		if (!taskId || !lane.worktreePath || !this.platform.supportsGit) {
			return;
		}

		if (!repository) {
			this.git.set(lane.appId, { files: [], commits: [], ahead: 0, behind: 0, dirty: false, base: 'develop', error: localize('actionPlatform.mc.repoNotOpen', "The app repository is not cloned in this workspace.") });
			this.renderDetail();

			return;
		}

		const { repo, defaultBranch: base } = repository;
		const path = lane.worktreePath;

		try {
			const [diff, log, status] = await Promise.all([
				this.platform.taskGit({ op: 'diffStat', repo, path, base }),
				this.platform.taskGit({ op: 'log', repo, path, base }),
				this.platform.taskGit({ op: 'status', repo, path }),
			]);
			const parsed = parsePorcelainStatus(status.stdout);

			this.git.set(lane.appId, { files: parseDiffStat(diff.stdout), commits: parseLog(log.stdout), ahead: parsed.ahead, behind: parsed.behind, upstream: parsed.upstream, dirty: parsed.dirty, base, error: diff.ok ? undefined : diff.stderr.trim() });
		} catch (err) {
			this.git.set(lane.appId, { files: [], commits: [], ahead: 0, behind: 0, dirty: false, base, error: toErrorMessage(err) });
		}

		if (taskId === this.taskId) {
			this.render();
		}
	}

	private async openDiff(lane: ITaskApp, path: string, base: string): Promise<void> {
		const resource = joinPath(URI.file(lane.worktreePath!), path);

		await this.editorService.openEditor({
			original: { resource: resource.with({ scheme: 'git', query: JSON.stringify({ path: resource.fsPath, ref: `origin/${base}` }) }) },
			modified: { resource },
			label: localize('actionPlatform.mc.diffLabel', "{0} ({1} against {2})", path, lane.appName, base),
			options: { pinned: true },
		});
	}

	private async openWorktree(lane: ITaskApp, newWindow: boolean): Promise<void> {
		if (lane.worktreePath) {
			await this.hostService.openWindow([{ folderUri: URI.file(lane.worktreePath) }], { forceNewWindow: newWindow });
		}
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformMissionControlEditor, ActionPlatformMissionControlEditor.ID, localize('actionPlatform.taskEditor', "Action Platform Task")),
	[new SyncDescriptor(ActionPlatformTaskInput)]
);

class ActionPlatformTaskInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(input: ActionPlatformTaskInput): string {
		return input.taskId;
	}

	deserialize(_instantiationService: unknown, value: string): ActionPlatformTaskInput {
		return new ActionPlatformTaskInput(value);
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformTaskInput.ID, ActionPlatformTaskInputSerializer);

const category = localize2('actionPlatform.category', "Action Platform");

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.Open, title: localize2('actionPlatform.openTask', "Open Task"), category, f1: false });
	}

	async run(accessor: ServicesAccessor, id: string): Promise<void> {
		const task = accessor.get(IActionPlatformTasksService).get(id);

		if (task) {
			await accessor.get(IEditorService).openEditor(new ActionPlatformTaskInput(task.id, task.title), { pinned: true });
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformMissionControlCommands.StopAll, title: localize2('actionPlatform.stopAll', "Stop All Agents"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const tasks = accessor.get(IActionPlatformTasksService);
		const engine = accessor.get(IActionPlatformTaskEngine);
		const { confirmed } = await accessor.get(IDialogService).confirm({
			message: localize('actionPlatform.mc.confirmStopAll', "Stop every running, waiting and paused agent in every task? Worktrees and branches are kept."),
			primaryButton: localize({ key: 'actionPlatform.mc.stopAllButton', comment: ['&& denotes a mnemonic'] }, "&&Stop All"),
		});

		if (confirmed) {
			await engine.stop(tasks.tasks.filter(task => !task.archived).map(task => task.id));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformMissionControlCommands.PauseAll, title: localize2('actionPlatform.pauseAll', "Pause All Agents"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const tasks = accessor.get(IActionPlatformTasksService);

		await accessor.get(IActionPlatformTaskEngine).pause(tasks.tasks.filter(task => !task.archived).map(task => task.id));
	}
});
