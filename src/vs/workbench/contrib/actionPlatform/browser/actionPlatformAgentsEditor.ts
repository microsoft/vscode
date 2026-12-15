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
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { IWorktreeEntry, parseWorktreeList } from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IActionPlatformEvent, IEventFilter, matchesEvent, orphanWorktrees, TIMELINE_KINDS } from '../common/actionPlatformEvents.js';
import { laneBucket, missionCounters } from '../common/actionPlatformMissionControl.js';
import { ITask, ITaskApp, LaneStage } from '../common/actionPlatformTasks.js';
import { IActionPlatformEventBus } from './actionPlatformEventBus.js';
import { ActionPlatformMissionControlCommands, ActionPlatformTaskInput } from './actionPlatformMissionControlEditor.js';
import { button, formatElapsed, laneElapsed, laneStatusClass, laneStatusLabel, laneUsageLabel, renderCounters, stageLabel } from './actionPlatformMissionControlParts.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { ActionPlatformTaskCommands } from './actionPlatformTasksEditor.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';

type AgentsSection = 'worktrees' | 'output' | 'inputs' | 'runtime' | 'timeline';

const SECTIONS: readonly AgentsSection[] = ['worktrees', 'output', 'inputs', 'runtime', 'timeline'];

const FEED_LIMIT = 1000;

const agentsIcon = registerIcon('action-platform-agents-icon', Codicon.radioTower, localize('actionPlatform.agentsIcon', "Icon of the Action Platform agents page."));

function sectionLabel(section: AgentsSection): string {
	switch (section) {
		case 'worktrees': return localize('actionPlatform.agents.worktrees', "Worktrees");
		case 'output': return localize('actionPlatform.agents.allOutput', "All Output");
		case 'inputs': return localize('actionPlatform.agents.inputs', "Inputs");
		case 'runtime': return localize('actionPlatform.agents.runtime', "Runtime");
		case 'timeline': return localize('actionPlatform.agents.timeline', "Timeline");
	}
}

export class ActionPlatformAgentsInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformAgents';

	readonly resource = undefined;

	constructor(public section: AgentsSection = 'worktrees') {
		super();
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformAgentsInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof ActionPlatformAgentsInput;
	}

	override getName(): string {
		return localize('actionPlatform.agentsEditorName', "Mission Control");
	}

	override getIcon(): ThemeIcon {
		return agentsIcon;
	}
}

interface IWorktreeRow {
	readonly task?: ITask;
	readonly lane?: ITaskApp;
	readonly app: string;
	readonly repo?: string;
	readonly branch: string;
	readonly path: string;
}

interface IFollow {
	readonly taskId: string;
	readonly appId: string;
}

export class ActionPlatformAgentsEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformAgents';

	private root: HTMLElement | undefined;
	private feed: HTMLElement | undefined;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.render(), 200));
	private section: AgentsSection = 'worktrees';
	private filter: { taskId: string; appId: string; kind: string; text: string } = { taskId: '', appId: '', kind: '', text: '' };
	private follow: IFollow | undefined;
	private orphans: IWorktreeRow[] = [];
	private orphansLoaded = false;
	private signedIn = false;
	private canWrite = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storage: IStorageService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
		@IActionPlatformTaskEngine private readonly engine: IActionPlatformTaskEngine,
		@IActionPlatformEventBus private readonly bus: IActionPlatformEventBus,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IHostService private readonly hostService: IHostService,
	) {
		super(ActionPlatformAgentsEditor.ID, group, telemetryService, themeService, storage);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks.ap-mc'));
		this._register(this.tasksService.onDidChangeTasks(() => this.renderScheduler.schedule()));
		this._register(this.engine.onDidChangePause(() => this.renderScheduler.schedule()));
		this._register(this.bus.onDidEmit(events => this.onEvents(events)));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this._register(this.backend.onDidChange(() => this.loadSession()));
		this.bus.ready.then(() => this.render());
		this.loadSession();
	}

	override async setInput(input: ActionPlatformAgentsInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.section = input.section;
		this.render();
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
		}
	}

	showSection(section: AgentsSection): void {
		this.section = section;

		if (this.input instanceof ActionPlatformAgentsInput) {
			this.input.section = section;
		}

		this.render();
	}

	private async loadSession(): Promise<void> {
		const access = await this.backend.access();

		this.signedIn = access.connected;
		this.canWrite = access.canWrite;
		this.render();
	}

	private lanes(): { task: ITask; lane: ITaskApp }[] {
		return this.tasksService.tasks.filter(task => !task.archived).flatMap(task => task.apps.map(lane => ({ task, lane })));
	}

	private render(): void {
		if (!this.root) {
			return;
		}

		const active = getActiveElement();

		if (isHTMLElement(active) && this.root.contains(active) && active.tagName === 'INPUT') {
			this.renderScheduler.schedule(1000);

			return;
		}

		const store = new DisposableStore();

		this.renderStore.value = store;
		this.feed = undefined;
		clearNode(this.root);

		const page = append(this.root, $('.ap-t-page'));
		const header = append(page, $('.ap-t-header'));
		const titles = append(header, $('div'));

		append(titles, $('h1')).textContent = localize('actionPlatform.agents.title', "Mission control");
		append(titles, $('.ap-t-muted')).textContent = localize('actionPlatform.mc.subtitle', "One task in, one pull request per app out.");

		const actions = append(header, $('.ap-t-actions.ap-t-end'));

		button(actions, '.ap-t-btn', localize('actionPlatform.mc.pauseAll', "Pause All"), store, () => this.commandService.executeCommand(ActionPlatformMissionControlCommands.PauseAll));
		button(actions, '.ap-t-btn', localize('actionPlatform.mc.stopAll', "Stop All"), store, () => this.commandService.executeCommand(ActionPlatformMissionControlCommands.StopAll));
		button(actions, '.ap-t-btn.primary', localize('actionPlatform.tasks.new', "New Task"), store, () => this.commandService.executeCommand(ActionPlatformTaskCommands.NewTask));
		renderCounters(page, missionCounters(this.tasksService.tasks));
		this.renderStrip(page, store);

		const tabs = append(page, $('.ap-t-chips'));

		tabs.setAttribute('role', 'tablist');

		for (const section of SECTIONS) {
			const tab = button(tabs, '.ap-t-chip', sectionLabel(section), store, () => this.showSection(section));

			tab.setAttribute('role', 'tab');
			tab.setAttribute('aria-selected', String(section === this.section));
			tab.setAttribute('aria-pressed', String(section === this.section));
		}

		const panel = append(page, $('.ap-t-card.ap-mc-panel'));

		panel.setAttribute('role', 'tabpanel');

		switch (this.section) {
			case 'worktrees':
				this.renderWorktrees(panel, store);
				break;
			case 'output':
				this.renderFeed(panel, store, {}, true);
				break;
			case 'inputs':
				this.renderFeed(panel, store, { kinds: ['input'] }, false);
				break;
			case 'runtime':
				this.renderRuntime(panel);
				break;
			case 'timeline':
				this.renderFeed(panel, store, { kinds: TIMELINE_KINDS }, false);
				break;
		}
	}

	private renderStrip(page: HTMLElement, store: DisposableStore): void {
		const live = this.lanes().filter(({ lane }) => lane.status === 'running' || lane.status === 'waiting' || lane.status === 'queued');

		if (!live.length) {
			return;
		}

		const strip = append(page, $('.ap-t-chips.ap-mc-strip'));

		strip.setAttribute('role', 'list');
		strip.setAttribute('aria-label', localize('actionPlatform.agents.liveStrip', "Live agents"));

		for (const { task, lane } of live) {
			const chip = button(strip, `.ap-mc-chip.${lane.status === 'waiting' ? 'blocked' : 'running'}`, `${task.id} ${lane.appName} \u00b7 ${lane.status === 'waiting' ? laneStatusLabel(lane.status) : stageLabel(lane.stage)}`, store, () => this.openTask(task.id));

			chip.setAttribute('role', 'listitem');
		}
	}

	private worktreeRows(): IWorktreeRow[] {
		const rows: IWorktreeRow[] = this.lanes()
			.filter(({ lane }) => !!lane.worktreePath)
			.map(({ task, lane }) => ({ task, lane, app: lane.appName, repo: this.engine.laneRepository(task.id, lane.appId)?.repo, branch: lane.branch ?? '', path: lane.worktreePath! }));

		return [...rows, ...this.orphans];
	}

	private async loadOrphans(): Promise<void> {
		if (this.orphansLoaded || !this.platform.supportsGit) {
			return;
		}

		this.orphansLoaded = true;

		const linked = this.tasksService.tasks.flatMap(task => task.apps.map(lane => lane.worktreePath)).filter((path): path is string => !!path);
		const orphans: IWorktreeRow[] = [];

		for (const app of this.workspaces.apps().filter(entry => this.workspaces.isCloned(entry))) {
			const repo = app.folder.fsPath;
			const result = await this.platform.taskGit({ op: 'worktreeList', repo }).catch(() => undefined);
			const entries: IWorktreeEntry[] = result?.ok ? parseWorktreeList(result.stdout) : [];

			for (const entry of orphanWorktrees(entries, repo, linked)) {
				orphans.push({ app: app.app.name, repo, branch: entry.branch?.replace(/^refs\/heads\//, '') ?? '', path: entry.path });
			}
		}

		this.orphans = orphans;
		this.render();
	}

	private renderWorktrees(panel: HTMLElement, store: DisposableStore): void {
		this.loadOrphans();

		const rows = this.worktreeRows();

		if (!rows.length) {
			append(panel, $('.ap-t-empty')).textContent = localize('actionPlatform.agents.noWorktrees', "No worktrees yet. Send a task to create one.");

			return;
		}

		const table = append(panel, $('table'));
		const headers = [
			localize('actionPlatform.agents.colTask', "Task"),
			localize('actionPlatform.agents.colApp', "App"),
			localize('actionPlatform.agents.colBranch', "Branch"),
			localize('actionPlatform.agents.colAgent', "Agent"),
			localize('actionPlatform.agents.colStatus', "Status"),
			localize('actionPlatform.agents.colStage', "Stage"),
			localize('actionPlatform.agents.colPush', "Push state"),
			localize('actionPlatform.agents.colActivity', "Last activity"),
			localize('actionPlatform.agents.colUsage', "Usage"),
			localize('actionPlatform.agents.colActions', "Actions"),
		];
		const head = append(append(table, $('thead')), $('tr'));

		table.setAttribute('role', 'grid');
		table.setAttribute('aria-label', localize('actionPlatform.agents.worktrees', "Worktrees"));

		for (const text of headers) {
			append(head, $('th')).textContent = text;
		}

		const body = append(table, $('tbody'));

		for (const row of rows) {
			this.renderWorktreeRow(body, row, store);
		}
	}

	private renderWorktreeRow(body: HTMLElement, row: IWorktreeRow, store: DisposableStore): void {
		const tr = append(body, $('tr'));
		const lane = row.lane;
		const task = row.task;
		const last = task && lane ? this.bus.query({ taskId: task.id, appId: lane.appId }, 1)[0] : undefined;
		const followed = !!task && !!lane && this.follow?.taskId === task.id && this.follow.appId === lane.appId;

		append(tr, $('td.ap-t-mono')).textContent = task?.id ?? localize('actionPlatform.agents.notLinked', "Not linked");
		append(tr, $('td')).textContent = row.app;

		const branch = append(tr, $('td.ap-t-mono'));

		append(branch, $('div')).textContent = row.branch;
		append(branch, $('div.ap-t-muted')).textContent = row.path;
		append(tr, $('td')).textContent = lane ? `${lane.provider}${lane.model ? ` ${lane.model}` : ''}` : '';
		append(append(tr, $('td')), $(`span.ap-t-status.${lane ? laneStatusClass(lane.status) : ''}`)).textContent = lane ? (this.engine.isPaused(task!.id, lane.appId) ? localize('actionPlatform.mc.paused', "Paused") : laneStatusLabel(lane.status)) : '';
		append(tr, $('td')).textContent = lane ? stageLabel(lane.stage) : '';
		append(tr, $('td')).textContent = !lane ? '' : !this.canWrite && this.signedIn
			? localize('actionPlatform.mc.needsWrite', "Needs write scope")
			: lane.pullRequest ? localize('actionPlatform.agents.pushedPr', "Pushed, PR #{0}", lane.pullRequest.number) : localize('actionPlatform.mc.notPushed', "Not pushed");
		append(tr, $('td.ap-t-muted')).textContent = last ? fromNow(last.at, true) : '';
		append(tr, $('td')).textContent = lane ? laneUsageLabel(lane) : '';

		const actions = append(append(tr, $('td')), $('.ap-t-actions'));

		if (task) {
			button(actions, '.ap-t-btn.small', localize('actionPlatform.agents.open', "Open"), store, () => this.openTask(task.id));
		}

		button(actions, '.ap-t-btn.small', localize('actionPlatform.agents.newWindow', "Open in New Window"), store, () => this.hostService.openWindow([{ folderUri: URI.file(row.path) }], { forceNewWindow: true }));
		button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.showScm', "Show in Source Control"), store, () => this.commandService.executeCommand('workbench.view.scm'));

		if (task && lane) {
			const follow = button(actions, '.ap-t-chip', localize('actionPlatform.agents.follow', "Follow"), store, () => {
				this.follow = followed ? undefined : { taskId: task.id, appId: lane.appId };
				this.filter = { ...this.filter, taskId: this.follow?.taskId ?? '', appId: this.follow?.appId ?? '' };
				this.showSection(this.follow ? 'output' : 'worktrees');
			});

			follow.setAttribute('aria-pressed', String(followed));

			if (lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting') {
				button(actions, '.ap-t-btn.small', localize('actionPlatform.mc.stopLane', "Stop"), store, () => this.engine.stop([task.id], lane.appId));
			}
		}

		if (row.repo && (!lane || !(lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting'))) {
			button(actions, '.ap-t-btn.small', localize('actionPlatform.agents.remove', "Remove Worktree"), store, () => this.removeWorktree(row));
		}
	}

	private async removeWorktree(row: IWorktreeRow): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			message: localize('actionPlatform.agents.confirmRemove', "Remove the worktree {0}? Its branch is kept; uncommitted changes make git refuse.", row.path),
			primaryButton: localize({ key: 'actionPlatform.agents.removeButton', comment: ['&& denotes a mnemonic'] }, "&&Remove"),
		});

		if (!confirmed || !row.repo) {
			return;
		}

		try {
			const result = await this.platform.taskGit({ op: 'worktreeRemove', repo: row.repo, path: row.path, confirmed: true });

			if (!result.ok) {
				throw new Error(result.stderr.trim() || 'git worktree remove failed');
			}

			if (row.task && row.lane) {
				await this.tasksService.update(row.task.id, task => ({ ...task, apps: task.apps.map(lane => lane.appId === row.lane!.appId ? { ...lane, worktreePath: undefined } : lane) }));
			}

			this.orphansLoaded = false;
			this.orphans = this.orphans.filter(orphan => orphan.path !== row.path);
			this.render();
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private renderFeed(panel: HTMLElement, store: DisposableStore, base: IEventFilter, kindFilter: boolean): void {
		const toolbar = append(panel, $('.ap-t-toolbar'));
		const tasks = this.tasksService.tasks.filter(task => !task.archived);
		const select = (label: string, value: string, options: readonly [string, string][], change: (value: string) => void) => {
			const element = append(toolbar, $('select')) as HTMLSelectElement;

			element.setAttribute('aria-label', label);

			for (const [key, text] of [['', label] as [string, string], ...options]) {
				const option = append(element, $('option')) as HTMLOptionElement;

				option.value = key;
				option.textContent = text;
				option.selected = key === value;
			}

			store.add(addDisposableListener(element, EventType.CHANGE, () => {
				change(element.value);
				this.render();
			}));
		};

		select(localize('actionPlatform.agents.allTasks', "All tasks"), this.filter.taskId, tasks.map(task => [task.id, `${task.id} ${task.title}`]), value => this.filter = { ...this.filter, taskId: value, appId: '' });
		select(localize('actionPlatform.agents.allApps', "All apps"), this.filter.appId, [...new Map(tasks.flatMap(task => task.apps.map(lane => [lane.appId, lane.appName] as [string, string]))).entries()], value => this.filter = { ...this.filter, appId: value });

		if (kindFilter) {
			select(localize('actionPlatform.agents.allKinds', "All kinds"), this.filter.kind, ['message', 'toolCall', 'toolResult', 'fileEdit', 'command', 'permission', 'result', 'error'].map(kind => [kind, kind]), value => this.filter = { ...this.filter, kind: value });
		}

		const search = append(toolbar, $('input.ap-t-input')) as HTMLInputElement;

		search.placeholder = localize('actionPlatform.agents.searchFeed', "Search");
		search.setAttribute('aria-label', search.placeholder);
		search.value = this.filter.text;
		store.add(addDisposableListener(search, EventType.CHANGE, () => {
			this.filter = { ...this.filter, text: search.value };
			this.render();
		}));

		if (this.follow) {
			button(toolbar, '.ap-t-chip.ap-t-end', localize('actionPlatform.agents.following', "Following {0}", this.follow.taskId), store, () => {
				this.follow = undefined;
				this.render();
			}).setAttribute('aria-pressed', 'true');
		}

		const feed = append(panel, $('.ap-mc-log.ap-mc-feed.ap-t-mono'));
		const events = this.bus.query(this.feedFilter(base), FEED_LIMIT);

		feed.setAttribute('role', 'log');
		feed.setAttribute('aria-live', 'polite');
		feed.setAttribute('aria-label', sectionLabel(this.section));
		feed.dataset.base = JSON.stringify(base);
		this.feed = feed;

		if (!events.length) {
			append(feed, $('.ap-t-muted')).textContent = localize('actionPlatform.agents.noEvents', "Nothing yet. Agent output appears here as soon as a task runs.");
		}

		for (const event of events) {
			this.appendEvent(feed, event, store);
		}

		feed.scrollTop = feed.scrollHeight;
		store.add(addDisposableListener(feed, EventType.WHEEL, () => {
			if (this.follow) {
				this.follow = undefined;
			}
		}));
	}

	private feedFilter(base: IEventFilter): IEventFilter {
		return {
			...base,
			taskId: this.follow?.taskId ?? (this.filter.taskId || undefined),
			appId: this.follow?.appId ?? (this.filter.appId || undefined),
			kinds: base.kinds ?? (this.filter.kind ? [this.filter.kind] : undefined),
			text: this.filter.text || undefined,
		};
	}

	private appendEvent(feed: HTMLElement, event: IActionPlatformEvent, store: DisposableStore): void {
		const line = append(feed, $(`.ap-mc-log-line.${event.kind}`));
		const task = this.tasksService.get(event.taskId);
		const app = task?.apps.find(lane => lane.appId === event.appId)?.appName ?? '';
		const prefix = append(line, $('a.ap-mc-link'));

		prefix.textContent = `${event.taskId}${app ? ` ${app}` : ''}`;
		prefix.tabIndex = 0;
		store.add(addDisposableListener(prefix, EventType.CLICK, () => this.openTask(event.taskId)));
		append(line, $('span.ap-t-muted')).textContent = ` ${new Date(event.at).toLocaleTimeString()} ${event.source === 'you' ? localize('actionPlatform.agents.byYou', "you") : event.kind} `;
		append(line, $('span')).textContent = event.text;
	}

	private onEvents(events: readonly IActionPlatformEvent[]): void {
		const feed = this.feed;

		if (!feed || this.section === 'worktrees' || this.section === 'runtime') {
			return;
		}

		const base = JSON.parse(feed.dataset.base ?? '{}') as IEventFilter;
		const filter = this.feedFilter(base);
		const store = this.renderStore.value;
		const matching = events.filter(event => matchesEvent(event, filter));

		if (!matching.length || !store) {
			return;
		}

		if (feed.firstElementChild?.classList.contains('ap-t-muted')) {
			clearNode(feed);
		}

		const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;

		for (const event of matching) {
			this.appendEvent(feed, event, store);
		}

		while (feed.childElementCount > FEED_LIMIT) {
			feed.firstElementChild?.remove();
		}

		if (atBottom || this.follow) {
			feed.scrollTop = feed.scrollHeight;
		}
	}

	private renderRuntime(panel: HTMLElement): void {
		const now = Date.now();
		const lanes = this.lanes();
		const processes = lanes.filter(({ task, lane }) => this.engine.isAgentRunning(task.id, lane.appId));
		const queued = lanes.filter(({ lane }) => lane.status === 'queued');
		const polling = lanes.filter(({ lane }) => lane.stage === LaneStage.Ci && lane.status === 'running');
		const defaults = this.detection.defaults();

		append(panel, $('h2')).textContent = localize('actionPlatform.agents.processes', "Agent processes");

		if (!processes.length) {
			append(panel, $('.ap-t-muted')).textContent = localize('actionPlatform.agents.noProcesses', "No agent process is running.");
		}

		for (const { task, lane } of processes) {
			const elapsed = laneElapsed(lane, now);

			append(panel, $('.ap-mc-log-line')).textContent = [
				`${task.id} ${lane.appName}`,
				lane.provider,
				this.engine.isPaused(task.id, lane.appId) ? localize('actionPlatform.mc.paused', "Paused") : localize('actionPlatform.mc.lane.running', "Running"),
				elapsed !== undefined ? formatElapsed(elapsed) : undefined,
			].filter(Boolean).join(' \u00b7 ');
		}

		append(panel, $('h2.ap-mc-gap')).textContent = localize('actionPlatform.agents.queue', "Queue ({0} running at most)", defaults.maxParallel);

		if (!queued.length) {
			append(panel, $('.ap-t-muted')).textContent = localize('actionPlatform.agents.noQueue', "No lane is waiting for a slot.");
		}

		for (const { task, lane } of queued) {
			append(panel, $('.ap-mc-log-line')).textContent = `${task.id} ${lane.appName}`;
		}

		append(panel, $('h2.ap-mc-gap')).textContent = localize('actionPlatform.agents.polling', "Polling");
		append(panel, $('.ap-t-muted')).textContent = polling.length
			? localize('actionPlatform.agents.pollingCi', "{0} lanes poll CI every {1} seconds.", polling.length, defaults.ciPollInterval)
			: localize('actionPlatform.agents.noPolling', "No lane is polling CI.");

		const waiting = lanes.filter(({ lane }) => laneBucket(lane) === 'waiting').length;

		if (waiting) {
			append(panel, $('.ap-mc-banner.review')).textContent = localize('actionPlatform.agents.waitingNote', "{0} lanes are waiting for you.", waiting);
		}
	}

	private openTask(taskId: string): void {
		const task = this.tasksService.get(taskId);

		if (task) {
			this.editorService.openEditor(new ActionPlatformTaskInput(task.id, task.title), { pinned: true });
		}
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformAgentsEditor, ActionPlatformAgentsEditor.ID, localize('actionPlatform.agentsEditor', "Action Platform Mission Control")),
	[new SyncDescriptor(ActionPlatformAgentsInput)]
);

class ActionPlatformAgentsInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(input: ActionPlatformAgentsInput): string {
		return input.section;
	}

	deserialize(_instantiationService: unknown, value: string): ActionPlatformAgentsInput {
		return new ActionPlatformAgentsInput((SECTIONS as readonly string[]).includes(value) ? value as AgentsSection : 'worktrees');
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformAgentsInput.ID, ActionPlatformAgentsInputSerializer);

class ActionPlatformEventBusContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformEventBus';

	constructor(@IActionPlatformEventBus bus: IActionPlatformEventBus) {
		super();
		bus.ready.catch(() => undefined);
	}
}

registerWorkbenchContribution2(ActionPlatformEventBusContribution.ID, ActionPlatformEventBusContribution, WorkbenchPhase.AfterRestored);

async function openAgents(accessor: ServicesAccessor, section: AgentsSection): Promise<void> {
	const pane = await accessor.get(IEditorService).openEditor(new ActionPlatformAgentsInput(section), { pinned: true });

	if (pane instanceof ActionPlatformAgentsEditor) {
		pane.showSection(section);
	}
}

const category = localize2('actionPlatform.category', "Action Platform");

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformMissionControlCommands.OpenMissionControl, title: localize2('actionPlatform.openMissionControl', "Open Mission Control"), category, f1: true });
	}

	async run(accessor: ServicesAccessor, taskId?: unknown): Promise<void> {
		const task = typeof taskId === 'string' ? accessor.get(IActionPlatformTasksService).get(taskId) : undefined;

		if (task) {
			await accessor.get(IEditorService).openEditor(new ActionPlatformTaskInput(task.id, task.title), { pinned: true });

			return;
		}

		await openAgents(accessor, 'worktrees');
	}
});

for (const [id, section, title] of [
	['actionPlatform.openWorktrees', 'worktrees', localize2('actionPlatform.openWorktrees', "Open Agent Worktrees")],
	['actionPlatform.openAllOutput', 'output', localize2('actionPlatform.openAllOutput', "Open All Agent Output")],
	['actionPlatform.openInputs', 'inputs', localize2('actionPlatform.openInputs', "Open Agent Inputs")],
	['actionPlatform.openRuntime', 'runtime', localize2('actionPlatform.openRuntime', "Open Agent Runtime")],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id, title, category, f1: true });
		}

		run(accessor: ServicesAccessor): Promise<void> {
			return openAgents(accessor, section);
		}
	});
}
