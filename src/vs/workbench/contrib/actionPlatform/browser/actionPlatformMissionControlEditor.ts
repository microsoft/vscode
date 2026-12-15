/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTasks.css';
import './media/actionPlatformMissionControl.css';
import './media/actionPlatformTaskDetails.css';
import './media/actionPlatformInitiatives.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getActiveElement, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IAction, toAction } from '../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { parsePorcelainStatus } from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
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
import { parseAnsi } from '../common/actionPlatformAnsi.js';
import { ICommit, parseLog } from '../common/actionPlatformTaskEngine.js';
import {
	aggregateStep,
	canRunLaneAction,
	classifyError,
	filterLanes,
	IDiffFile,
	ILaneContext,
	inspectStage,
	isNearBottom,
	LaneAction,
	laneError,
	laneStepState,
	taskRounds,
	type ITaskRound,
	LIVE_FILTERS,
	LiveFilter,
	matchesLiveFilter,
	MetricKey,
	missionCounters,
	parseDiffStat,
	redactSecrets,
	retryInfo,
	shortenPath,
	splitContextUpdates,
	StepState,
} from '../common/actionPlatformMissionControl.js';
import { initiativeLaneGraph, taskLaneRelations } from '../common/actionPlatformInitiatives.js';
import { initiativeSiblingLanes, ITask, ITaskApp, LANE_STAGES, laneDependencyState, LaneStage, LaneStatus, readyToSend, TaskState } from '../common/actionPlatformTasks.js';
import { IActionPlatformContextUpdates } from './actionPlatformContextUpdates.js';
import { renderErrorAlert } from './actionPlatformErrorAlert.js';
import { IActionPlatformEventBus } from './actionPlatformEventBus.js';
import { renderLaneGraph } from './actionPlatformInitiativeParts.js';
import { IActionPlatformInitiativesService } from './actionPlatformInitiativesService.js';
import { button, formatElapsed, formatTokens, laneElapsed, laneStatusClass, laneStatusLabel, laneUsageLabel, stageLabel } from './actionPlatformMissionControlParts.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { describeEvent, IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { ActionPlatformTaskCommands, stateLabel } from './actionPlatformTasksEditor.js';
import { IActionPlatformTaskDetailHost } from './actionPlatformTaskDetailView.js';
import { IActionPlatformTasksService, ITaskEventRecord } from './actionPlatformTasksService.js';

export const enum ActionPlatformMissionControlCommands {
	OpenMissionControl = 'actionPlatform.openMissionControl',
	StopAll = 'actionPlatform.tasks.stopAll',
	PauseAll = 'actionPlatform.tasks.pauseAll',
	Merge = 'actionPlatform.tasks.merge',
}

const taskIcon = registerIcon('action-platform-task-icon', Codicon.rocket, localize('actionPlatform.taskIcon', "Icon of the Action Platform task page."));

const LIVE_LIMIT = 2000;

const LOG_LINES = 500;

const LOGS_HEIGHT_KEY = 'actionPlatform.taskDetails.logsHeight';

const MIN_AREA_HEIGHT = 160;

const RESIZE_STEP = 24;

const PAGE_CHROME_HEIGHT = 56;

type DetailTab = 'live' | 'input' | 'changes' | 'tests' | 'git' | 'context';

const DETAIL_TABS: readonly DetailTab[] = ['live', 'input', 'changes', 'tests', 'git', 'context'];

const METRICS: readonly MetricKey[] = ['running', 'waiting', 'review', 'blocked', 'failed'];

const METRIC_ICONS: Readonly<Record<MetricKey, ThemeIcon>> = {
	running: Codicon.play,
	waiting: Codicon.account,
	review: Codicon.layers,
	blocked: Codicon.circleSlash,
	failed: Codicon.error,
};

function logIcon(kind: string): ThemeIcon {
	switch (kind) {
		case 'message': return Codicon.comment;
		case 'result': return Codicon.check;
		case 'command': return Codicon.terminal;
		case 'toolCall': return Codicon.tools;
		case 'toolResult': return Codicon.output;
		case 'fileEdit': return Codicon.edit;
		case 'error': return Codicon.error;
		case 'permission': return Codicon.shield;
		case 'input': return Codicon.account;
		case 'usage': return Codicon.dashboard;
		default: return Codicon.circleSmall;
	}
}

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
		case 'errors': return localize('actionPlatform.mc.filter.errors', "Errors");
	}
}

function metricLabel(metric: MetricKey): string {
	switch (metric) {
		case 'running': return localize('actionPlatform.mc.running', "Running");
		case 'waiting': return localize('actionPlatform.mc.waiting', "Waiting for you");
		case 'review': return localize('actionPlatform.mc.review', "Ready for review");
		case 'blocked': return localize('actionPlatform.mc.blocked', "Blocked");
		case 'failed': return localize('actionPlatform.mc.failed', "Failed");
	}
}

function metricTooltip(metric: MetricKey, count: number): string {
	switch (metric) {
		case 'running': return localize('actionPlatform.mc.runningTip', "{0} apps with a running or queued agent. Click to filter.", count);
		case 'waiting': return localize('actionPlatform.mc.waitingTip', "{0} apps waiting for your input. Click to filter.", count);
		case 'review': return localize('actionPlatform.mc.reviewTip', "{0} apps ready for review. Click to filter.", count);
		case 'blocked': return localize('actionPlatform.mc.blockedTip', "{0} apps blocked or stopped. Click to filter.", count);
		case 'failed': return localize('actionPlatform.mc.failedTip', "{0} apps that failed. Click to filter.", count);
	}
}

function stepStateLabel(state: StepState): string {
	switch (state) {
		case 'done': return localize('actionPlatform.mc.step.done', "Completed");
		case 'running': return localize('actionPlatform.mc.step.running', "Running");
		case 'failed': return localize('actionPlatform.mc.step.failed', "Failed");
		case 'blocked': return localize('actionPlatform.mc.step.blocked', "Blocked");
		case 'waiting': return localize('actionPlatform.mc.step.waiting', "Waiting for you");
		case 'pending': return localize('actionPlatform.mc.step.pending', "Pending");
		case 'skipped': return localize('actionPlatform.mc.step.skipped', "Skipped");
		case 'partial': return localize('actionPlatform.mc.step.partial', "Partially completed");
	}
}

function stepIcon(state: StepState): ThemeIcon | undefined {
	switch (state) {
		case 'done': return Codicon.check;
		case 'running': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'failed': return Codicon.close;
		case 'blocked': return Codicon.circleSlash;
		case 'waiting': return Codicon.bell;
		case 'skipped': return Codicon.dash;
		case 'partial': return Codicon.ellipsis;
		default: return undefined;
	}
}

function laneIcon(status: LaneStatus): ThemeIcon {
	switch (status) {
		case 'running':
		case 'queued': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'waiting': return Codicon.bell;
		case 'done': return Codicon.passFilled;
		case 'failed': return Codicon.error;
		case 'blocked': return Codicon.circleSlash;
		case 'stopped': return Codicon.debugStop;
		default: return Codicon.circleLargeOutline;
	}
}

function taskStateTone(state: TaskState): string {
	switch (state) {
		case TaskState.Running: return 'warn';
		case TaskState.Waiting: return 'review';
		case TaskState.ReadyForReview:
		case TaskState.Done: return 'pass';
		case TaskState.Blocked:
		case TaskState.Failed: return 'fail';
		default: return '';
	}
}

function findByFocusKey(container: Element, key: string): HTMLElement | undefined {
	for (const child of container.children) {
		if (isHTMLElement(child) && child.dataset.focusKey === key) {
			return child;
		}

		const found = findByFocusKey(child, key);

		if (found) {
			return found;
		}
	}

	return undefined;
}

function focusByKey(container: HTMLElement, key: string | undefined): void {
	if (key) {
		findByFocusKey(container, key)?.focus();
	}
}

function iconButton(container: HTMLElement, classes: string, icon: ThemeIcon, label: string, store: DisposableStore, run: () => unknown, showLabel = true): HTMLButtonElement {
	const element = button(container, classes, '', store, run);

	element.appendChild(renderIcon(icon));

	if (showLabel) {
		append(element, $('span')).textContent = label;
	} else {
		element.setAttribute('aria-label', label);
	}

	element.title = label;

	return element;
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

interface ILiveView {
	readonly toolbar: HTMLElement;
	readonly log: HTMLElement;
	readonly jump: HTMLElement;
}

export class ActionPlatformMissionControlEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformTask';

	private root: HTMLElement | undefined;
	private main: HTMLElement | undefined;
	private page: HTMLElement | undefined;
	private detail: HTMLElement | undefined;
	private logsHeight: number | undefined;
	private resizer: HTMLElement | undefined;
	private tabBar: HTMLElement | undefined;
	private body: HTMLElement | undefined;
	private liveView: ILiveView | undefined;
	private liveStop: HTMLButtonElement | undefined;
	private readonly lastLineElements = new Map<string, HTMLElement>();
	private readonly mainStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly docked = this._register(new MutableDisposable<IDisposable>());
	private readonly detailStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly bodyStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly tabBarStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly liveToolbarStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly renderScheduler = this._register(new RunOnceScheduler(() => this.render(), 100));
	private readonly liveScheduler = this._register(new RunOnceScheduler(() => this.flushLive(), 100));
	private taskId: string | undefined;
	private selectedApp: string | undefined;
	private inspected: { appId: string; stage: LaneStage } | undefined;
	private metricFilter: MetricKey | undefined;
	private stageFilter: LaneStage | undefined;
	private readonly expanded = new Map<string, boolean>();
	private descriptionExpanded = false;
	private roundsOpen = false;
	private readonly openRounds = new Set<number>();
	private sendingChanges = false;
	private tab: DetailTab = 'live';
	private detailKey: string | undefined;
	private liveFilter: LiveFilter = 'all';
	private liveQuery = '';
	private readonly liveClearedAt = new Map<string, number>();
	private autoScroll = true;
	private following = true;
	private unseen = 0;
	private logsMaximized = false;
	private readonly logMarkdown = new Map<Element, IDisposable>();
	private liveScrollTop: number | undefined;
	private livePaused = false;
	private liveRaw = false;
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
		@IStorageService private readonly storage: IStorageService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
		@IActionPlatformInitiativesService private readonly initiatives: IActionPlatformInitiativesService,
		@IActionPlatformTaskEngine private readonly engine: IActionPlatformTaskEngine,
		@IActionPlatformContextUpdates private readonly contextUpdates: IActionPlatformContextUpdates,
		@IActionPlatformEventBus private readonly bus: IActionPlatformEventBus,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IHostService private readonly hostService: IHostService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IMarkdownRendererService private readonly markdownRenderer: IMarkdownRendererService,
		@IActionPlatformTaskDetailHost private readonly detailHost: IActionPlatformTaskDetailHost,
	) {
		super(ActionPlatformMissionControlEditor.ID, group, telemetryService, themeService, storage);
		this._register(toDisposable(() => this.disposeLogMarkdown()));
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks.ap-mc.ap-td'));

		const page = append(this.root, $('.ap-t-page.ap-td-page'));

		this.page = page;
		this.main = append(page, $('.ap-mc-main.ap-td-main'));
		this.resizer = append(page, $('.ap-td-resizer'));
		this.detail = append(page, $('.ap-mc-detail.ap-td-detail'));
		this.logsHeight = this.storage.getNumber(LOGS_HEIGHT_KEY, StorageScope.PROFILE);
		this.createResizer(this.resizer);
		this.applyLogsHeight();
		this._register(this.tasksService.onDidChangeTasks(ids => {
			if (this.taskId && ids.includes(this.taskId)) {
				this.renderScheduler.schedule();
			}
		}));
		this._register(this.initiatives.onDidChange(() => this.renderScheduler.schedule()));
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
		this._register(this.backend.onDidChange(() => this.loadSession()));
		this.loadSession();
	}

	override async setInput(input: ActionPlatformTaskInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);

		if (this.taskId !== input.taskId) {
			this.taskId = input.taskId;
			this.selectedApp = undefined;
			this.inspected = undefined;
			this.metricFilter = undefined;
			this.stageFilter = undefined;
			this.expanded.clear();
			this.liveClearedAt.clear();
			this.descriptionExpanded = false;
			this.roundsOpen = false;
			this.openRounds.clear();
			this.following = true;
			this.liveScrollTop = undefined;
			this.detailKey = undefined;
			this.live = [];
			this.pendingLive = [];
			this.git.clear();
		}

		await this.tasksService.ready;
		this.live = (await this.tasksService.readEvents(input.taskId)).slice(-LIVE_LIMIT);
		this.detailKey = undefined;
		this.render();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);

		if (visible) {
			this.dock();
		} else {
			this.undock();
		}
	}

	private dock(): void {
		if (!this.detail || !this.taskId || this.detailHost.element === this.detail) {
			return;
		}

		this.root?.classList.add('ap-td-detail-docked');
		this.docked.value = this.detailHost.attach(this.detail);
	}

	private undock(): void {
		this.docked.clear();
		this.root?.classList.remove('ap-td-detail-docked');
	}

	override clearInput(): void {
		this.undock();
		this.taskId = undefined;
		super.clearInput();
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
			this.applyLogsHeight(dimension.height);
		}
	}

	private maxLogsHeight(pageHeight: number): number {
		return Math.max(MIN_AREA_HEIGHT, pageHeight - PAGE_CHROME_HEIGHT - MIN_AREA_HEIGHT);
	}

	private applyLogsHeight(pageHeight: number | undefined = this.page?.clientHeight): void {
		const resizer = this.resizer;
		const detail = this.detail;

		if (!resizer || !detail) {
			return;
		}

		if (this.logsHeight === undefined || !pageHeight) {
			detail.classList.remove('ap-td-sized');
			detail.style.removeProperty('--ap-td-logs-height');

			return;
		}

		const height = Math.min(Math.max(this.logsHeight, MIN_AREA_HEIGHT), this.maxLogsHeight(pageHeight));

		detail.classList.add('ap-td-sized');
		detail.style.setProperty('--ap-td-logs-height', `${height}px`);
		resizer.setAttribute('aria-valuemin', String(MIN_AREA_HEIGHT));
		resizer.setAttribute('aria-valuemax', String(this.maxLogsHeight(pageHeight)));
		resizer.setAttribute('aria-valuenow', String(height));
	}

	private setLogsHeight(height: number, persist: boolean): void {
		const pageHeight = this.page?.clientHeight ?? 0;

		this.logsHeight = Math.min(Math.max(height, MIN_AREA_HEIGHT), this.maxLogsHeight(pageHeight));
		this.applyLogsHeight(pageHeight);

		if (persist) {
			this.storage.store(LOGS_HEIGHT_KEY, this.logsHeight, StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	private currentLogsHeight(): number {
		return this.detail?.getBoundingClientRect().height ?? MIN_AREA_HEIGHT;
	}

	private createResizer(handle: HTMLElement): void {
		handle.setAttribute('role', 'separator');
		handle.setAttribute('aria-orientation', 'horizontal');
		handle.setAttribute('aria-label', localize('actionPlatform.mc.resizeLogs', "Resize Logs"));
		handle.tabIndex = 0;

		this._register(addDisposableListener(handle, EventType.POINTER_DOWN, (event: PointerEvent) => {
			const startY = event.clientY;
			const startHeight = this.currentLogsHeight();

			event.preventDefault();
			handle.setPointerCapture(event.pointerId);
			handle.classList.add('active');

			const drag = new DisposableStore();

			drag.add(addDisposableListener(handle, EventType.POINTER_MOVE, (move: PointerEvent) => {
				this.setLogsHeight(startHeight + startY - move.clientY, false);
			}));

			const end = () => {
				drag.dispose();
				handle.classList.remove('active');
				this.setLogsHeight(this.currentLogsHeight(), true);
			};

			drag.add(addDisposableListener(handle, EventType.POINTER_UP, end));
			drag.add(addDisposableListener(handle, 'pointercancel', end));
		}));

		this._register(addDisposableListener(handle, EventType.KEY_DOWN, (event: KeyboardEvent) => {
			if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
				return;
			}

			event.preventDefault();
			this.setLogsHeight(this.currentLogsHeight() + (event.key === 'ArrowUp' ? RESIZE_STEP : -RESIZE_STEP), true);
		}));
	}

	private async loadSession(): Promise<void> {
		const access = await this.backend.access();

		this.signedIn = access.connected;
		this.canWrite = access.canWrite;
		this.render();
	}

	private get task(): ITask | undefined {
		return this.taskId ? this.tasksService.get(this.taskId) : undefined;
	}

	private isEditing(container: HTMLElement | undefined): boolean {
		const active = getActiveElement();

		return !!container && isHTMLElement(active) && container.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.tagName === 'SELECT');
	}

	private render(): void {
		if (!this.main || !this.detail) {
			return;
		}

		const task = this.task;

		if (this.input instanceof ActionPlatformTaskInput && task) {
			this.input.setTitle(task.title);
		}

		if (this.isEditing(this.main)) {
			this.renderScheduler.schedule(1000);

			return;
		}

		const active = getActiveElement();
		const focusKey = isHTMLElement(active) && this.main.contains(active) ? active.dataset.focusKey : undefined;
		const store = new DisposableStore();

		this.mainStore.value = store;
		this.lastLineElements.clear();
		clearNode(this.main);

		if (!task) {
			append(this.main, $('.ap-t-empty')).textContent = this.taskId
				? localize('actionPlatform.mc.missing', "Task {0} was not found.", this.taskId)
				: localize('actionPlatform.mc.noTask', "No task selected.");
			this.clearDetail();

			return;
		}

		if (!this.selectedApp || !task.apps.some(lane => lane.appId === this.selectedApp)) {
			this.selectedApp = task.apps[0]?.appId;
		}

		this.renderHeader(this.main, task, store);

		if (this.signedIn && !this.canWrite) {
			const banner = append(this.main, $('.ap-td-note.warn'));

			banner.appendChild(renderIcon(Codicon.warning));
			append(banner, $('span')).textContent = localize('actionPlatform.mc.readOnlyScope', "Token lacks write scope. Agents still edit, test and commit in their local worktrees. Push, pull request and merge steps are blocked: Needs write scope.");
		}

		if (task.state === TaskState.Draft) {
			this.renderDraft(this.main, task, store);
		} else {
			if (task.apps.some(lane => lane.stage === LaneStage.Review || lane.stage === LaneStage.Merged)) {
				this.renderReviewQueue(this.main, task, store);
			} else {
				this.renderStatePanel(this.main, task, store);
			}

			this.renderMetrics(this.main, task, store);
			this.renderPipeline(this.main, task, store);
			this.renderInitiative(this.main, task, store);
			this.renderLanes(this.main, task, store);
			this.renderInspector(this.main, task, store);
		}

		focusByKey(this.main, focusKey);

		this.syncDetail();

		if (this.isVisible()) {
			this.dock();
		}
	}

	private laneContext(task: ITask, lane: ITaskApp): ILaneContext {
		return {
			agentRunning: this.engine.isAgentRunning(task.id, lane.appId),
			paused: this.engine.isPaused(task.id, lane.appId),
			canWrite: this.canWrite,
			readOnly: this.tasksService.isReadOnly(task.id),
		};
	}

	private showMenu(anchor: HTMLElement, actions: IAction[]): void {
		if (actions.length) {
			this.contextMenuService.showContextMenu({ getAnchor: () => anchor, getActions: () => actions });
		}
	}

	private renderHeader(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const header = append(container, $('.ap-td-header'));
		const titles = append(header, $('.ap-td-titles'));
		const titleRow = append(titles, $('.ap-td-title-row'));
		const tone = taskStateTone(task.state);

		append(titleRow, $('h1')).textContent = task.title;
		append(titleRow, $(`span.ap-t-status.${tone || 'neutral'}`)).textContent = stateLabel(task.state);

		const initiative = task.initiativeId ? this.initiatives.get(task.initiativeId) : undefined;

		if (initiative) {
			const chip = button(titleRow, '.ap-ini-chip', '', store, () => this.commandService.executeCommand(ActionPlatformTaskCommands.OpenInitiative, initiative.id));

			append(chip, $('span.ap-ini-diamond'));
			append(chip, $('span')).textContent = initiative.name;
			chip.title = localize('actionPlatform.mc.openInitiative', "Open Initiative");
			chip.dataset.focusKey = 'initiative';
		}

		const sub = append(titles, $('.ap-td-sub'));

		append(sub, $('span.ap-t-mono')).textContent = task.id;
		iconButton(sub, '.ap-td-btn.icon.compact', Codicon.copy, localize('actionPlatform.mc.copyTaskId', "Copy Task ID"), store, () => this.clipboardService.writeText(task.id), false);

		if (task.apps.length) {
			append(sub, $('span.ap-td-sep')).textContent = '/';
			append(sub, $('span.ap-td-crumb')).textContent = task.apps.length > 2 ? localize('actionPlatform.mc.crumbApps', "{0} apps", task.apps.length) : task.apps.map(lane => lane.appName).join(', ');
		}

		if (task.issue) {
			const issue = task.issue;

			append(sub, $('span.ap-td-sep')).textContent = '/';

			const link = append(sub, $('a.ap-td-link'));

			link.textContent = localize('actionPlatform.mc.issueCrumb', "Issue #{0}", issue.number);
			link.setAttribute('href', issue.url);
			link.title = localize('actionPlatform.mc.openIssue', "Open Issue");
			store.add(addDisposableListener(link, EventType.CLICK, e => {
				e.preventDefault();
				this.openerService.open(URI.parse(issue.url));
			}));
		} else if (task.createIssue === false) {
			append(sub, $('span.ap-td-sep')).textContent = '/';
			append(sub, $('span')).textContent = localize('actionPlatform.mc.noIssue', "No issue");
		}

		if (task.description.trim() && task.state !== TaskState.Draft) {
			const description = append(titles, $(`.ap-td-desc${this.descriptionExpanded ? '.expanded' : ''}`));

			const rendered = store.add(this.markdownRenderer.render(new MarkdownString(task.description)));

			rendered.element.classList.add('ap-td-markdown');
			description.appendChild(rendered.element);

			if (task.description.length > 160 || task.description.includes('\n')) {
				const toggle = button(titles, '.ap-td-link-button', this.descriptionExpanded ? localize('actionPlatform.mc.showLess', "Show Less") : localize('actionPlatform.mc.showMore', "Show More"), store, () => {
					this.descriptionExpanded = !this.descriptionExpanded;
					this.render();
				});

				toggle.dataset.focusKey = 'description';
				toggle.setAttribute('aria-expanded', String(this.descriptionExpanded));
			}
		}

		const actions = append(header, $('.ap-td-actions'));
		const anyAgent = task.apps.some(lane => this.engine.isAgentRunning(task.id, lane.appId) && !this.engine.isPaused(task.id, lane.appId));
		const anyPaused = task.apps.some(lane => this.engine.isPaused(task.id, lane.appId));
		const anyActive = task.apps.some(lane => lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting');

		const needsRetry = task.apps.some(lane => (lane.status === 'blocked' && !lane.dependencyWait) || lane.status === 'failed' || lane.status === 'stopped');

		if (needsRetry && !anyActive) {
			iconButton(actions, '.ap-td-btn.primary', Codicon.debugRerun, localize('actionPlatform.mc.retryAll', "Retry"), store, () => this.engine.retry([task.id])).dataset.focusKey = 'retry';
		}

		if (anyActive || anyPaused) {
			if (anyPaused) {
				iconButton(actions, '.ap-td-btn', Codicon.debugContinue, localize('actionPlatform.mc.resumeAll', "Resume All"), store, () => this.engine.resume([task.id])).dataset.focusKey = 'pause';
			} else {
				const pause = iconButton(actions, '.ap-td-btn', Codicon.debugPause, localize('actionPlatform.mc.pauseAll', "Pause All"), store, () => this.engine.pause([task.id]));

				pause.disabled = !anyAgent;
				pause.dataset.focusKey = 'pause';
			}

			const stop = iconButton(actions, '.ap-td-btn', Codicon.debugStop, localize('actionPlatform.mc.stopAll', "Stop All"), store, () => this.stopTask(task));

			stop.disabled = !anyActive;
			stop.dataset.focusKey = 'stop';
		}

		iconButton(actions, '.ap-td-btn', Codicon.hubot, localize('actionPlatform.mc.openAgents', "All Agents"), store, () => this.commandService.executeCommand(ActionPlatformMissionControlCommands.OpenMissionControl)).dataset.focusKey = 'agents';

		const more = iconButton(actions, '.ap-td-btn.icon', Codicon.ellipsis, localize('actionPlatform.mc.moreActions', "More Actions"), store, () => this.showMenu(more, [
			...(task.issue ? [toAction({ id: 'issue', label: localize('actionPlatform.mc.openIssue', "Open Issue"), run: () => this.openerService.open(URI.parse(task.issue!.url)) })] : []),
			toAction({ id: 'copyId', label: localize('actionPlatform.mc.copyTaskId', "Copy Task ID"), run: () => this.clipboardService.writeText(task.id) }),
			toAction({ id: 'pauseEvery', label: localize('actionPlatform.mc.pauseEvery', "Pause Agents in Every Task"), run: () => this.commandService.executeCommand(ActionPlatformMissionControlCommands.PauseAll) }),
			toAction({ id: 'stopEvery', label: localize('actionPlatform.mc.stopEvery', "Stop Agents in Every Task"), run: () => this.commandService.executeCommand(ActionPlatformMissionControlCommands.StopAll) }),
			toAction({ id: 'usage', label: localize('actionPlatform.mc.openUsage', "Open Usage"), run: () => this.commandService.executeCommand('actionPlatform.openUsage') }),
		]), false);

		more.dataset.focusKey = 'more';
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
		const card = append(container, $('.ap-t-card.info.ap-td-card'));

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

	private renderInitiative(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const initiative = task.initiativeId ? this.initiatives.get(task.initiativeId) : undefined;

		if (!initiative) {
			return;
		}

		const graph = initiativeLaneGraph(this.tasksService.tasks.filter(candidate => candidate.initiativeId === initiative.id));

		if (!graph.nodes.length) {
			return;
		}

		const section = append(container, $('.ap-ini-section.ap-td-initiative'));
		const head = append(section, $('.ap-ini-section-head'));

		append(head, $('h2')).textContent = localize('actionPlatform.mc.initiativeLanes', "Initiative lanes");
		append(head, $('span.ap-ini-spacer'));
		button(head, '.ap-ini-link', localize('actionPlatform.mc.openInitiativeLink', "Open Initiative"), store, () => this.commandService.executeCommand(ActionPlatformTaskCommands.OpenInitiative, initiative.id)).dataset.focusKey = 'initiativeLink';
		renderLaneGraph(append(section, $('.ap-ini-box.ap-ini-graph-box')), graph, task.id, store, taskId => this.commandService.executeCommand(ActionPlatformTaskCommands.Open, taskId));

		const relations = taskLaneRelations(task.id, graph);
		const boxes = append(section, $('.ap-ini-relations'));
		const waiting = append(boxes, $('.ap-ini-relation'));
		const blocking = append(boxes, $('.ap-ini-relation'));

		append(waiting, $('h2')).textContent = localize('actionPlatform.mc.waitingOn', "Waiting on");
		append(blocking, $('h2')).textContent = localize('actionPlatform.mc.blocking', "Blocking");

		const row = (host: HTMLElement, satisfied: boolean, text: string, status?: string) => {
			const item = append(host, $('.ap-ini-relation-row'));

			append(item, $(`span.ap-ini-dot.${satisfied ? 'ok' : 'warn'}`));
			append(item, $('span')).textContent = text;

			if (status) {
				append(item, $(`span.ap-ini-relation-status.${satisfied ? 'ok' : 'warn'}`)).textContent = status;
			}
		};

		for (const edge of relations.waitingOn) {
			row(append(waiting, $('.ap-ini-box')), edge.satisfied, edge.satisfied
				? localize('actionPlatform.mc.waitingOnReached', "{0} reached {1}", edge.from.lane.appName, stageLabel(edge.stage))
				: localize('actionPlatform.mc.waitingOnPending', "{0} has not reached {1}", edge.from.lane.appName, stageLabel(edge.stage)), edge.satisfied ? localize('actionPlatform.mc.satisfied', "satisfied") : localize('actionPlatform.mc.pending', "waiting"));
		}

		for (const edge of relations.blocking) {
			row(append(blocking, $('.ap-ini-box')), edge.satisfied, localize('actionPlatform.mc.blockingLane', "{0} starts after {1} reaches {2}", edge.to.lane.appName, edge.from.lane.appName, stageLabel(edge.stage)));
		}

		if (!relations.waitingOn.length) {
			append(waiting, $('.ap-ini-hint')).textContent = localize('actionPlatform.mc.noWaiting', "This task waits for nothing.");
		}

		if (!relations.blocking.length) {
			append(blocking, $('.ap-ini-hint')).textContent = localize('actionPlatform.mc.noBlocking', "Nothing waits for this task.");
		}
	}

	private renderMetrics(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const counters = missionCounters([task]);
		const bar = append(container, $('.ap-td-metrics'));

		bar.setAttribute('role', 'group');
		bar.setAttribute('aria-label', localize('actionPlatform.mc.countersLabel', "Agent counters"));

		for (const metric of METRICS) {
			const value = counters[metric];
			const active = this.metricFilter === metric;
			if (!value && !active) {
				continue;
			}

			const cell = button(bar, `.ap-td-metric.${metric}${active ? '.active' : ''}${value ? '' : '.zero'}`, '', store, () => {
				this.metricFilter = active ? undefined : metric;
				this.render();
			});

			append(cell, $('span.ap-td-metric-icon')).appendChild(renderIcon(METRIC_ICONS[metric]));

			const text = append(cell, $('span.ap-td-metric-text'));

			append(text, $('span.ap-td-metric-value')).textContent = String(value);
			append(text, $('span.ap-td-metric-label')).textContent = metricLabel(metric);
			cell.title = metricTooltip(metric, value);
			cell.setAttribute('aria-pressed', String(active));
			cell.setAttribute('aria-label', `${metricLabel(metric)}: ${value}`);
			cell.dataset.focusKey = `metric/${metric}`;
		}

		const usage = append(bar, $('.ap-td-metric.usage'));
		const tokens = formatTokens(counters.inputTokens + counters.outputTokens);

		append(usage, $('span.ap-td-metric-icon')).appendChild(renderIcon(Codicon.dashboard));

		const usageText = append(usage, $('span.ap-td-metric-text'));

		append(usageText, $('span.ap-td-metric-value')).textContent = tokens;
		append(usageText, $('span.ap-td-metric-label')).textContent = localize('actionPlatform.mc.tokensLabel', "tokens");
		usage.title = [
			localize('actionPlatform.mc.usageAcross', "Usage across {0} worktrees", counters.worktrees),
			localize('actionPlatform.mc.usageInput', "Input (not cached): {0}", counters.inputTokens.toLocaleString()),
			localize('actionPlatform.mc.usageOutput', "Output: {0}", counters.outputTokens.toLocaleString()),
			counters.cacheReadTokens || counters.cacheCreationTokens ? localize('actionPlatform.mc.usageCache', "Cache read: {0} \u00b7 Cache write: {1}", counters.cacheReadTokens.toLocaleString(), counters.cacheCreationTokens.toLocaleString()) : undefined,
			counters.requests ? localize('actionPlatform.mc.usageRequests', "Requests: {0}", counters.requests) : undefined,
			counters.cost ? localize('actionPlatform.mc.usageCost', "Estimated cost: ~${0}", counters.cost.toFixed(2)) : undefined,
		].filter(Boolean).join('\n');
		usage.setAttribute('aria-label', usage.title);
	}

	private renderPipeline(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const rounds = taskRounds(task);
		const current = rounds[rounds.length - 1];
		const head = append(container, $('.ap-td-pipeline-head'));

		append(head, $('h2')).textContent = localize('actionPlatform.mc.pipelineTitle', "Pipeline");

		if (rounds.length > 1) {
			append(head, $('span.ap-td-faint')).textContent = localize('actionPlatform.mc.roundOf', "Round {0} of {1}", rounds.length, rounds.length);
		}

		this.renderRound(append(container, $('.ap-td-rounds')), current.apps, task.apps.length > 1, rounds.length - 1, false, store);

		if (rounds.length < 2) {
			return;
		}

		const previous = rounds.length - 1;
		const section = append(container, $('.ap-td-history'));
		const bar = append(section, $('.ap-td-history-bar'));
		const toggle = button(bar, '.ap-td-link-button.ap-td-history-toggle', '', store, () => {
			this.roundsOpen = !this.roundsOpen;
			this.render();
		});

		toggle.appendChild(renderIcon(this.roundsOpen ? Codicon.chevronDown : Codicon.chevronRight));
		append(toggle, $('span')).textContent = localize('actionPlatform.mc.previousRounds', "Previous rounds ({0})", previous);
		toggle.setAttribute('aria-expanded', String(this.roundsOpen));
		toggle.dataset.focusKey = 'rounds';

		if (!this.roundsOpen) {
			return;
		}

		const list = append(section, $('.ap-td-history-list'));

		for (let index = previous - 1; index >= 0; index--) {
			this.renderHistoryRow(list, rounds[index], index, store);
		}
	}

	private renderHistoryRow(list: HTMLElement, round: ITaskRound, index: number, store: DisposableStore): void {
		const open = this.openRounds.has(index);
		const row = append(list, $('.ap-td-history-row'));
		const head = button(row, '.ap-td-history-head', '', store, () => {
			if (open) {
				this.openRounds.delete(index);
			} else {
				this.openRounds.add(index);
			}

			this.render();
		});
		const trigger = !round.from || !round.to
			? localize('actionPlatform.mc.round.start', "Started")
			: round.from.failed
				? localize('actionPlatform.mc.round.triggerFailure', "{0} failed", stageLabel(round.from.stage))
				: localize('actionPlatform.mc.round.triggerChanges', "Changes requested");
		const states = LANE_STAGES.map(stage => aggregateStep(round.apps, stage));
		const failed = states.find(view => view.state === 'failed');
		const last = [...states].reverse().find(view => view.state === 'done' || view.state === 'failed');
		const at = states.reduce<number | undefined>((latest, view) => view.at !== undefined && (latest === undefined || view.at > latest) ? view.at : latest, undefined);

		head.setAttribute('aria-expanded', String(open));
		head.appendChild(renderIcon(open ? Codicon.chevronDown : Codicon.chevronRight));
		append(head, $('span.ap-td-history-round')).textContent = localize('actionPlatform.mc.round.number', "Round {0}", index + 1);
		append(head, $('span.ap-td-history-trigger')).textContent = trigger;
		append(head, $('span.ap-td-history-stage')).textContent = round.to ? stageLabel(round.to) : '';
		append(head, $(`span.ap-td-history-result.${failed ? 'failed' : 'done'}`)).textContent = failed ? localize('actionPlatform.mc.round.failed', "Failed at {0}", stageLabel(failed.stage)) : last ? localize('actionPlatform.mc.round.passed', "Reached {0}", stageLabel(last.stage)) : '';
		append(head, $('span.ap-td-faint')).textContent = at !== undefined ? fromNow(at, true, true) : '';
		head.dataset.focusKey = `round/${index}`;

		if (open) {
			this.renderRound(append(row, $('.ap-td-history-body')), round.apps, round.apps.length > 1, index, true, store);
		}
	}

	private stepperScroll = 0;
	private liveStepper: HTMLElement | undefined;

	private restoreStepperScroll(): void {
		const restore = () => {
			if (this.liveStepper) {
				this.liveStepper.scrollLeft = this.stepperScroll;
			}
		};

		restore();

		if (this.liveStepper) {
			getWindow(this.liveStepper).requestAnimationFrame(restore);
		}
	}

	private renderRound(container: HTMLElement, apps: readonly ITaskApp[], many: boolean, roundIndex: number, closed: boolean, store: DisposableStore): void {
		const stepper = append(container, $(`.ap-td-stepper${closed ? '.closed' : ''}`));

		if (!closed) {
			this.liveStepper = stepper;
		}

		stepper.setAttribute('role', 'list');
		stepper.setAttribute('aria-label', localize('actionPlatform.mc.pipeline', "Task pipeline"));

		for (const stage of LANE_STAGES) {
			const view = aggregateStep(apps, stage);
			const active = this.stageFilter === stage && !closed;
			const step = append(stepper, $(`.ap-td-step.${view.state}${active ? '.active' : ''}`));
			const control = button(step, '.ap-td-step-button', '', store, () => {
				this.stageFilter = active ? undefined : stage;
				this.inspected = active || !this.selectedApp ? undefined : { appId: this.selectedApp, stage };
				this.stepperScroll = stepper.scrollLeft;
				this.render();
				this.restoreStepperScroll();
			});
			const dot = append(control, $('span.ap-td-step-dot'));
			const icon = stepIcon(view.state);
			const count = many && view.mixed ? localize('actionPlatform.mc.stepCount', "{0}/{1}", view.done, view.total) : '';
			const details = [
				stepStateLabel(view.state),
				many ? localize('actionPlatform.mc.stepApps', "{0} of {1} apps completed", view.done, view.total) : undefined,
				view.duration !== undefined ? localize('actionPlatform.mc.stepDuration', "Took {0}", formatElapsed(view.duration)) : undefined,
				view.at !== undefined ? fromNow(view.at, true, true) : undefined,
			].filter(Boolean);

			step.setAttribute('role', 'listitem');

			if (icon) {
				dot.appendChild(renderIcon(icon));
			}

			append(step, $('span.ap-td-step-line'));
			append(control, $('span.ap-td-step-name')).textContent = stageLabel(stage);

			if (count) {
				append(control, $('span.ap-td-step-count')).textContent = count;
			}

			control.title = `${stageLabel(stage)}: ${details.join(' \u00b7 ')}`;
			control.setAttribute('aria-label', control.title);
			control.setAttribute('aria-pressed', String(active));
			control.dataset.focusKey = `step/${roundIndex}/${stage}`;
		}
	}

	private isExpanded(task: ITask, lane: ITaskApp): boolean {
		const manual = this.expanded.get(lane.appId);

		if (manual !== undefined) {
			return manual;
		}

		return task.apps.length === 1 || lane.status === 'failed' || lane.status === 'blocked' || lane.status === 'waiting' || !!lane.pendingPermission;
	}

	private renderLanes(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const lanes = filterLanes(task.apps, this.metricFilter, this.stageFilter);
		const max = this.detection.defaults().maxRetries;
		const now = Date.now();
		const many = task.apps.length > 1;
		const toggles: HTMLElement[] = [];

		if (this.metricFilter || this.stageFilter) {
			const bar = append(container, $('.ap-td-filter'));
			const labels = [this.metricFilter ? metricLabel(this.metricFilter) : undefined, this.stageFilter ? stageLabel(this.stageFilter) : undefined].filter(Boolean);

			bar.appendChild(renderIcon(Codicon.filter));
			append(bar, $('span')).textContent = localize('actionPlatform.mc.filteredBy', "Showing {0} of {1} apps: {2}", lanes.length, task.apps.length, labels.join(', '));
			button(bar, '.ap-td-link-button', localize('actionPlatform.mc.clearFilter', "Clear Filter"), store, () => {
				this.metricFilter = undefined;
				this.stageFilter = undefined;
				this.inspected = undefined;
				this.render();
			}).dataset.focusKey = 'clearFilter';
		}

		const list = append(container, $('.ap-td-lanes'));

		list.setAttribute('role', 'list');
		list.setAttribute('aria-label', localize('actionPlatform.mc.lanes', "App lanes"));

		for (const lane of lanes) {
			const context = this.laneContext(task, lane);
			const expanded = this.isExpanded(task, lane);
			const waitingOnLane = lane.status === 'blocked' && !!lane.dependencyWait;
			const tone = waitingOnLane ? '' : laneStatusClass(lane.status);
			const card = append(list, $(`.ap-td-lane.${lane.status}${tone ? `.${tone}` : ''}${lane.appId === this.selectedApp ? '.selected' : ''}${expanded ? '.expanded' : ''}`));
			const head = append(card, $('.ap-td-lane-head'));
			const retry = retryInfo(lane, max);
			const elapsed = laneElapsed(lane, now);
			const dependency = waitingOnLane ? laneDependencyState(task, lane, initiativeSiblingLanes(task, this.tasksService.tasks)) : undefined;
			const status = context.paused ? localize('actionPlatform.mc.paused', "Paused") : dependency?.waitingFor ?? laneStatusLabel(lane.status);

			card.setAttribute('role', 'listitem');
			store.add(addDisposableListener(head, EventType.CLICK, () => this.toggleLane(task, lane)));

			const toggle = button(head, '.ap-td-lane-toggle', '', store, () => this.toggleLane(task, lane));

			toggles.push(toggle);
			toggle.dataset.focusKey = `lane/${lane.appId}`;
			toggle.tabIndex = lane.appId === this.selectedApp ? 0 : -1;
			toggle.setAttribute('aria-expanded', String(expanded));
			toggle.setAttribute('aria-label', `${lane.appName}: ${status}`);
			toggle.appendChild(renderIcon(expanded ? Codicon.chevronDown : Codicon.chevronRight));

			const icon = append(toggle, $('span.ap-td-lane-icon'));

			icon.appendChild(renderIcon(context.paused ? Codicon.debugPause : waitingOnLane ? Codicon.clock : laneIcon(lane.status)));
			append(toggle, $('strong.ap-td-lane-name')).textContent = lane.appName;

			const facts = [
				`${lane.provider}${lane.model ? ` ${lane.model}` : ''}`,
				elapsed !== undefined ? formatElapsed(elapsed) : undefined,
			].filter(Boolean);

			append(toggle, $('span.ap-td-lane-facts')).textContent = facts.join(' \u00b7 ');

			if (many) {
				this.renderMiniProgress(head, lane);
			}

			if (retry) {
				append(head, $('span.ap-td-faint')).textContent = localize('actionPlatform.mc.retryOf', "retry {0} of {1}", retry.attempt, retry.max);
			}

			append(head, $(`span.ap-t-status.${tone || 'neutral'}`)).textContent = status;

			if (lane.status === 'waiting' && lane.blockedReason?.startsWith('Waiting for your approval')) {
				const approveButton = iconButton(head, '.ap-td-btn.primary.compact', Codicon.check, localize('actionPlatform.mc.approveContinue', "Approve and Continue"), store, async () => {
					await this.engine.approveGate(task.id, lane.appId);
					this.renderScheduler.schedule();
				});

				approveButton.dataset.focusKey = `approve/${lane.appId}`;
			}

			if (canRunLaneAction(LaneAction.Retry, lane, context)) {
				const retryButton = iconButton(head, '.ap-td-btn.compact', Codicon.refresh, localize('actionPlatform.mc.retry', "Retry"), store, () => this.engine.retry([task.id], lane.appId));

				retryButton.dataset.focusKey = `retry/${lane.appId}`;
			}

			const more = iconButton(head, '.ap-td-btn.icon.compact', Codicon.ellipsis, localize('actionPlatform.mc.laneActions', "Actions for {0}", lane.appName), store, () => this.showMenu(more, this.laneActions(task, lane, context)), false);

			more.dataset.focusKey = `more/${lane.appId}`;

			if (expanded) {
				this.renderLaneBody(card, task, lane, store);
			}
		}

		if (!lanes.length) {
			append(list, $('.ap-td-empty')).textContent = localize('actionPlatform.mc.noMatch', "No app matches this filter.");
		}

		store.add(addDisposableListener(list, EventType.KEY_DOWN, e => {
			const index = toggles.findIndex(toggle => toggle === getActiveElement());

			if (index < 0 || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) {
				return;
			}

			e.preventDefault();

			const next = toggles[(index + (e.key === 'ArrowDown' ? 1 : toggles.length - 1)) % toggles.length];

			toggles.forEach(toggle => toggle.tabIndex = toggle === next ? 0 : -1);
			next.focus();
		}));
	}

	private toggleLane(task: ITask, lane: ITaskApp): void {
		this.expanded.set(lane.appId, !this.isExpanded(task, lane));
		this.selectedApp = lane.appId;
		this.render();
	}

	private renderMiniProgress(container: HTMLElement, lane: ITaskApp): void {
		const mini = append(container, $('span.ap-td-mini'));
		const states = LANE_STAGES.map(stage => laneStepState(lane, stage));

		mini.setAttribute('role', 'img');
		mini.setAttribute('aria-label', states.map(view => `${stageLabel(view.stage)}: ${stepStateLabel(view.state)}`).join(', '));
		mini.title = mini.getAttribute('aria-label')!;

		for (const view of states) {
			append(mini, $(`span.ap-td-mini-dot.${view.state}`));
		}
	}

	private laneActions(task: ITask, lane: ITaskApp, context: ILaneContext): IAction[] {
		const actions: IAction[] = [];
		const add = (action: LaneAction | undefined, id: string, label: string, run: () => unknown) => {
			if (!action || canRunLaneAction(action, lane, context)) {
				actions.push(toAction({ id, label, run }));
			}
		};

		add(LaneAction.OpenWorktree, 'openWorktree', localize('actionPlatform.mc.openWorktree', "Open Worktree"), () => this.openWorktree(lane, true));
		add(LaneAction.OpenWorktree, 'scm', localize('actionPlatform.mc.showScm', "Show in Source Control"), () => this.commandService.executeCommand('workbench.view.scm'));
		add(LaneAction.SendInstruction, 'instruction', localize('actionPlatform.mc.sendInstruction', "Send Instruction"), () => this.showTab(lane.appId, 'input'));
		add(LaneAction.Pause, 'pause', localize('actionPlatform.mc.pause', "Pause"), () => this.engine.pause([task.id], lane.appId));
		add(LaneAction.Resume, 'resume', localize('actionPlatform.mc.resume', "Resume"), () => this.engine.resume([task.id], lane.appId));
		add(LaneAction.Stop, 'stop', localize('actionPlatform.mc.stopLane', "Stop"), () => this.engine.stop([task.id], lane.appId));

		if (lane.pullRequest) {
			add(undefined, 'pr', localize('actionPlatform.mc.openPr', "Open Pull Request"), () => this.openerService.open(URI.parse(lane.pullRequest!.url)));
		}

		add(undefined, 'live', localize('actionPlatform.mc.showLive', "Show Live Output"), () => this.showTab(lane.appId, 'live'));

		return actions;
	}

	private showTab(appId: string, tab: DetailTab): void {
		this.selectedApp = appId;
		this.tab = tab;
		this.render();
	}

	private renderLaneBody(card: HTMLElement, task: ITask, lane: ITaskApp, store: DisposableStore): void {
		const body = append(card, $('.ap-td-lane-body'));
		const git = this.git.get(lane.appId);

		append(body, $('h3.ap-td-section-title')).textContent = localize('actionPlatform.mc.agentDetails', "Agent details");

		const facts = append(body, $('.ap-td-facts'));
		const fact = (icon: ThemeIcon, label: string, value: string | undefined, options: { href?: string; copy?: boolean; path?: boolean } = {}) => {
			if (!value) {
				return;
			}

			const row = append(facts, $('.ap-td-fact'));
			const name = append(row, $('span.ap-td-fact-label'));

			name.appendChild(renderIcon(icon));
			append(name, $('span')).textContent = label;

			const cell = append(row, $('span.ap-td-fact-value'));

			if (options.href) {
				const href = options.href;
				const link = append(cell, $('a.ap-td-link'));

				link.textContent = value;
				link.setAttribute('href', href);
				store.add(addDisposableListener(link, EventType.CLICK, e => {
					e.preventDefault();
					e.stopPropagation();
					this.openerService.open(URI.parse(href));
				}));
			} else {
				const text = append(cell, $('span.ap-t-mono'));

				text.textContent = options.path ? shortenPath(value, 72) : value;
				text.title = value;
			}

			if (options.copy) {
				const copy = iconButton(cell, '.ap-td-btn.icon.compact.ap-td-copy', Codicon.copy, localize('actionPlatform.mc.copyValue', "Copy {0}", label), store, () => {
					this.clipboardService.writeText(value);
					copy.classList.add('copied');
					copy.replaceChildren(renderIcon(Codicon.check));
					setTimeout(() => {
						copy.classList.remove('copied');
						copy.replaceChildren(renderIcon(Codicon.copy));
					}, 1200);
				}, false);
			}
		};
		const commit = git?.commits[0];

		fact(Codicon.pulse, localize('actionPlatform.mc.currentStage', "Current stage"), stageLabel(lane.stage));
		fact(Codicon.gitBranch, localize('actionPlatform.mc.branch', "Branch"), lane.branch, { copy: true });
		fact(Codicon.gitPullRequest, localize('actionPlatform.mc.pullRequest', "Pull request"),lane.pullRequest ? `#${lane.pullRequest.number}${lane.pullRequest.draft ? localize('actionPlatform.mc.draftSuffix', " (draft)") : ''}` : undefined, { href: lane.pullRequest?.url });
		fact(Codicon.gitCommit, localize('actionPlatform.mc.lastCommit', "Last commit"), commit ? `${commit.sha.slice(0, 8)} ${commit.subject}` : undefined);
		fact(Codicon.folder, localize('actionPlatform.mc.worktree', "Worktree"), lane.worktreePath, { copy: true, path: true });
		fact(Codicon.diff, localize('actionPlatform.mc.changes', "Changes"), git && !git.error ? localize('actionPlatform.mc.files', "{0} files +{1} -{2}", git.files.length, git.files.reduce((sum, file) => sum + file.added, 0), git.files.reduce((sum, file) => sum + file.removed, 0)) : undefined);
		fact(Codicon.beaker, localize('actionPlatform.mc.tab.tests', "Tests"), this.testsSummary(lane));
		fact(Codicon.play, localize('actionPlatform.mc.ci', "CI"), lane.ci ? `#${lane.ci.runNumber} ${lane.ci.status}` : undefined);
		fact(Codicon.dashboard, localize('actionPlatform.mc.usageLabel', "Usage"), laneUsageLabel(lane) || undefined);

		const detailActions = append(body, $('.ap-t-actions.ap-mc-gap'));

		if (lane.worktreePath) {
			button(detailActions, '.ap-td-btn.compact', localize('actionPlatform.mc.openWorktree', "Open Worktree"), store, () => this.openWorktree(lane, true));
		}

		if (lane.pullRequest) {
			button(detailActions, '.ap-td-btn.compact', localize('actionPlatform.mc.openPr', "Open Pull Request"), store, () => this.openerService.open(URI.parse(lane.pullRequest!.url)));
		}

		button(detailActions, '.ap-td-btn.compact', localize('actionPlatform.mc.showLive', "Show Live Output"), store, () => this.showTab(lane.appId, 'live'));

		if (task.apps.length > 1) {
			this.renderStageChips(body, lane, store);
		}

		const error = laneError(lane);

		if (error && classifyError(error.message, error.kind).code === 'stopped') {
			append(body, $('.ap-td-note')).textContent = localize('actionPlatform.mc.stoppedAt', "Stopped at {0}. Retry to continue from this stage.", stageLabel(error.stage));
		} else if (error && !lane.pendingPermission) {
			renderErrorAlert(body, { message: error.message, kind: error.kind }, this.clipboardService, store);
		}

		if (lane.pendingPermission) {
			this.renderPermission(body, task, lane, store);
		} else if (lane.status === 'waiting') {
			const note = append(body, $('.ap-td-note.review'));

			note.appendChild(renderIcon(Codicon.bell));
			append(note, $('span')).textContent = localize('actionPlatform.mc.waitingInput', "The agent is waiting for you.");
			button(note, '.ap-td-link-button', localize('actionPlatform.mc.reply', "Reply"), store, () => this.showTab(lane.appId, 'input'));
		}

		const last = this.lastLine(lane.appId);

		if (last && (lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting')) {
			const element = append(body, $('.ap-mc-last.ap-td-last.ap-t-mono'));

			element.textContent = last;
			this.lastLineElements.set(lane.appId, element);
		}
	}

	private renderStageChips(container: HTMLElement, lane: ITaskApp, store: DisposableStore): void {
		const chips = append(container, $('.ap-td-lane-steps'));

		for (const stage of LANE_STAGES) {
			const view = laneStepState(lane, stage);
			const inspected = this.inspected?.appId === lane.appId && this.inspected.stage === stage;
			const chip = button(chips, `.ap-td-lane-step.${view.state}`, '', store, () => {
				this.inspected = inspected ? undefined : { appId: lane.appId, stage };
				this.selectedApp = lane.appId;
				this.render();
			});
			append(chip, $(`span.ap-td-mini-dot.${view.state}`));
			append(chip, $('span')).textContent = stageLabel(stage);
			chip.dataset.focusKey = `chip/${lane.appId}/${stage}`;
			chip.setAttribute('aria-pressed', String(inspected));
			chip.setAttribute('aria-label', localize('actionPlatform.mc.chipLabel', "{0}: {1}. Show input and output.", stageLabel(stage), stepStateLabel(view.state)));
			chip.title = chip.getAttribute('aria-label')!;
		}
	}

	private renderPermission(container: HTMLElement, task: ITask, lane: ITaskApp, store: DisposableStore): void {
		const permission = lane.pendingPermission!;
		const banner = append(container, $('.ap-td-request'));
		const head = append(banner, $('.ap-td-request-head'));

		head.appendChild(renderIcon(Codicon.bell));
		append(head, $('strong')).textContent = localize('actionPlatform.mc.asks', "{0} ({1}) asks for approval", lane.appName, lane.provider);
		append(banner, $('div')).textContent = localize('actionPlatform.mc.outsidePolicy', "Outside the autopilot policy: {0}", permission.reason);
		append(banner, $('.ap-t-mono.ap-td-request-tool')).textContent = redactSecrets(permission.tool);

		const actions = append(banner, $('.ap-t-actions.ap-mc-gap'));

		button(actions, '.ap-td-btn.primary', localize('actionPlatform.mc.allowOnce', "Allow Once"), store, () => this.engine.resolvePermission(task.id, lane.appId, true)).dataset.focusKey = `allow/${lane.appId}`;
		button(actions, '.ap-td-btn', localize('actionPlatform.mc.allowAll', "Allow All"), store, () => this.engine.approveAll(task.id)).dataset.focusKey = `allowAll/${lane.appId}`;
		button(actions, '.ap-td-btn', localize('actionPlatform.mc.deny', "Deny"), store, () => this.engine.resolvePermission(task.id, lane.appId, false)).dataset.focusKey = `deny/${lane.appId}`;
	}

	private renderInspector(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const lane = this.inspected && task.apps.find(entry => entry.appId === this.inspected!.appId);

		if (!lane || !this.inspected) {
			return;
		}

		const inspection = inspectStage(lane, this.inspected.stage);
		const panel = append(container, $('.ap-td-card.ap-mc-inspector'));
		const head = append(panel, $('.ap-mc-lane-head'));

		panel.setAttribute('role', 'region');
		panel.setAttribute('aria-label', localize('actionPlatform.mc.inspector', "Stage inspector"));
		append(head, $('h2')).textContent = `${lane.appName} \u00b7 ${stageLabel(inspection.stage)}`;

		if (inspection.startedAt) {
			append(head, $('span.ap-t-muted')).textContent = inspection.finishedAt ? formatElapsed(inspection.finishedAt - inspection.startedAt) : fromNow(inspection.startedAt, true);
		}

		iconButton(head, '.ap-td-btn.icon.compact.ap-t-end', Codicon.close, localize('actionPlatform.mc.close', "Close"), store, () => {
			this.inspected = undefined;
			this.render();
		}, false).dataset.focusKey = 'inspectorClose';

		const grid = append(panel, $('.ap-mc-io'));
		const input = append(grid, $('div'));
		const output = append(grid, $('div'));

		append(input, $('.ap-mc-label')).textContent = localize('actionPlatform.mc.inputLabel', "Input");
		append(input, $('pre.ap-mc-pre')).textContent = inspection.input ? redactSecrets(inspection.input) : localize('actionPlatform.mc.noInput', "Nothing was sent for this stage.");
		append(output, $('.ap-mc-label')).textContent = localize('actionPlatform.mc.outputLabel', "Output");
		append(output, $('pre.ap-mc-pre')).textContent = redactSecrets([inspection.output, inspection.error].filter(Boolean).join('\n\n')) || localize('actionPlatform.mc.noOutput', "No output yet.");
	}

	private renderStatePanel(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const failed = task.apps.filter(lane => lane.status === 'blocked' || lane.status === 'failed' || lane.status === 'stopped');
		const waiting = task.apps.filter(lane => lane.status === 'waiting');
		const active = task.apps.filter(lane => lane.status === 'running' || lane.status === 'queued');
		const done = task.apps.length > 0 && task.apps.every(lane => lane.status === 'done');
		let icon = Codicon.sync;
		let tone = 'running';
		let title = localize('actionPlatform.mc.panelRunning', "Running");
		let lines: string[] = active.map(lane => `${lane.appName}: ${stageLabel(lane.stage)}`);

		if (failed.length && !active.length) {
			icon = Codicon.error;
			tone = 'failed';
			title = localize('actionPlatform.mc.panelFailed', "Needs attention");
			lines = failed.map(lane => `${lane.appName}: ${laneError(lane)?.message ?? lane.blockedReason ?? stageLabel(lane.stage)}`);
		} else if (waiting.length) {
			icon = Codicon.bell;
			tone = 'waiting';
			title = localize('actionPlatform.mc.panelWaiting', "Waiting for you");
			lines = waiting.map(lane => `${lane.appName}: ${stageLabel(lane.stage)}`);
		} else if (done) {
			icon = Codicon.passFilled;
			tone = 'done';
			title = localize('actionPlatform.mc.panelDone', "Completed");
			lines = [];
		} else if (!active.length) {
			return;
		}

		const card = append(container, $(`.ap-td-card.ap-td-action-panel.${tone}`));
		const head = append(card, $('.ap-td-action-title'));

		head.appendChild(renderIcon(icon));
		append(head, $('h2')).textContent = title;

		for (const line of lines.slice(0, 3)) {
			append(card, $('.ap-t-muted.ap-td-panel-line')).textContent = line;
		}

		if (tone === 'failed') {
			button(append(card, $('.ap-t-actions.ap-mc-gap')), '.ap-td-btn.primary', localize('actionPlatform.mc.retry', "Retry"), store, () => this.engine.retry([task.id]));
		}
	}

	private renderReviewQueue(container: HTMLElement, task: ITask, store: DisposableStore): void {
		const lanes = task.apps.filter(lane => lane.stage === LaneStage.Review || lane.stage === LaneStage.Merged);

		if (!lanes.length) {
			return;
		}

		const card = append(container, $('.ap-td-card.ap-mc-review.ap-td-action-panel'));
		const title = append(card, $('.ap-td-action-title'));

		title.appendChild(renderIcon(Codicon.passFilled));
		append(title, $('h2')).textContent = lanes.every(lane => lane.stage === LaneStage.Merged) ? localize('actionPlatform.mc.allMerged', "Merged") : localize('actionPlatform.mc.readyForReview', "Ready for review");

		for (const lane of lanes) {
			const row = append(card, $('.ap-mc-review-row'));
			const git = this.git.get(lane.appId);

			append(row, $('strong')).textContent = lane.appName;

			const facts = [
				lane.pullRequest ? `PR #${lane.pullRequest.number}${lane.pullRequest.draft ? localize('actionPlatform.mc.draftSuffix', " (draft)") : ''}` : undefined,
				this.testsSummary(lane),
				lane.ci ? `CI #${lane.ci.runNumber} ${lane.ci.status}` : undefined,
				git ? localize('actionPlatform.mc.reviewFiles', "{0} files, {1} commits", git.files.length, git.commits.length) : undefined,
			];

			append(row, $('span.ap-t-muted')).textContent = facts.filter(Boolean).join(' \u00b7 ');

			const actions = append(row, $('.ap-t-actions.ap-t-end'));

			if (lane.stage === LaneStage.Merged) {
				append(actions, $('span.ap-t-muted')).textContent = localize('actionPlatform.mc.mergedDone', "Pull request merged. Nothing left to do.");
				continue;
			}

			const context = this.laneContext(task, lane);

			if (lane.pullRequest) {
				button(actions, '.ap-td-btn.compact', localize('actionPlatform.mc.openPr', "Open Pull Request"), store, () => this.openerService.open(URI.parse(lane.pullRequest!.url))).dataset.focusKey = `openPr/${lane.appId}`;
			}

			if (canRunLaneAction(LaneAction.ReviewDiff, lane, context)) {
				button(actions, '.ap-td-btn.compact', localize('actionPlatform.mc.reviewDiff', "Review Diff"), store, () => this.showTab(lane.appId, 'changes')).dataset.focusKey = `reviewDiff/${lane.appId}`;
			}

			const merge = button(actions, '.ap-td-btn.compact.primary', localize('actionPlatform.mc.merge', "Merge"), store, () => this.commandService.executeCommand(ActionPlatformMissionControlCommands.Merge, task.id, lane.appId));

			merge.dataset.focusKey = `merge/${lane.appId}`;
			merge.disabled = !canRunLaneAction(LaneAction.Merge, lane, context);
			merge.title = !this.canWrite ? localize('actionPlatform.mc.needsWrite', "Needs write scope") : lane.pullRequest?.draft ? localize('actionPlatform.mc.mergeDraft', "The pull request is a draft. Merge marks it ready first, then merges it.") : '';
		}

		if (!task.apps.some(lane => canRunLaneAction(LaneAction.RequestChanges, lane, this.laneContext(task, lane)))) {
			return;
		}

		const area = append(card, $('textarea.ap-mc-composer')) as HTMLTextAreaElement;

		area.placeholder = localize('actionPlatform.mc.requestChangesHint', "Describe requested changes...");
		area.rows = 1;
		area.value = this.drafts.get('review') ?? '';

		const fit = () => {
			area.style.height = 'auto';
			area.style.height = `${Math.min(area.scrollHeight, 220)}px`;
		};
		const send = button(append(card, $('.ap-t-actions.ap-mc-gap')), '.ap-td-btn', this.sendingChanges ? localize('actionPlatform.mc.sending', "Sending...") : localize('actionPlatform.mc.requestChanges', "Request Changes"), store, async () => {
			const text = area.value.trim();

			if (!text || this.sendingChanges) {
				return;
			}

			this.sendingChanges = true;
			this.drafts.delete('review');
			area.blur();
			this.bus.emit({ taskId: task.id, kind: 'input', text, source: 'you' });

			try {
				await this.engine.requestChanges(task.id, text);
			} finally {
				this.sendingChanges = false;
			}
		});
		const sync = () => {
			send.disabled = !area.value.trim() || this.sendingChanges;
			fit();
		};

		store.add(addDisposableListener(area, EventType.INPUT, () => {
			this.drafts.set('review', area.value);
			sync();
		}));
		store.add(addDisposableListener(area, EventType.KEY_DOWN, (event: KeyboardEvent) => {
			if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
				event.preventDefault();
				send.click();
			}
		}));
		sync();
	}

	private lastLine(appId: string): string | undefined {
		for (let i = this.live.length - 1; i >= 0; i--) {
			const event = this.live[i];

			if (event.appId === appId && event.kind !== 'usage' && event.kind !== 'session' && event.kind !== 'input') {
				return redactSecrets(event.text.split('\n').find(line => line.trim())?.slice(0, 200) ?? '');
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

	private clearDetail(): void {
		if (this.detail) {
			this.detailStore.clear();
			this.bodyStore.clear();
			this.tabBarStore.clear();
			this.liveToolbarStore.clear();
			this.tabBar = undefined;
			this.body = undefined;
			this.liveView = undefined;
			this.liveStop = undefined;
			this.detailKey = undefined;
			clearNode(this.detail);
		}
	}

	private syncDetail(): void {
		const task = this.task;
		const lane = task?.apps.find(entry => entry.appId === this.selectedApp);

		if (!task || !lane || task.state === TaskState.Draft) {
			this.clearDetail();

			return;
		}

		const key = `${task.id}/${lane.appId}/${this.tab}`;

		if (!this.body || key !== this.detailKey) {
			this.renderDetail();

			return;
		}

		this.renderTabBar(task, lane);

		if (this.tab === 'live') {
			this.renderLiveToolbar(task, lane);
		} else if (!this.isEditing(this.body)) {
			this.renderBody(task, lane);
		}
	}

	private renderDetail(): void {
		const task = this.task;
		const lane = task?.apps.find(entry => entry.appId === this.selectedApp);

		if (!this.detail) {
			return;
		}

		if (this.liveView) {
			this.liveScrollTop = this.liveView.log.scrollTop;
		}

		this.clearDetail();

		if (!task || !lane || task.state === TaskState.Draft) {
			return;
		}

		const store = new DisposableStore();

		this.detailStore.value = store;
		this.detailKey = `${task.id}/${lane.appId}/${this.tab}`;

		const panel = append(this.detail, $('.ap-td-panel'));

		this.tabBar = append(panel, $('.ap-td-tabbar'));
		this.body = append(panel, $('.ap-td-body'));
		this.body.setAttribute('role', 'tabpanel');
		this.body.id = 'ap-td-tabpanel';
		this.renderTabBar(task, lane);
		this.renderBody(task, lane);
	}

	private renderTabBar(task: ITask, lane: ITaskApp): void {
		const bar = this.tabBar;

		if (!bar) {
			return;
		}

		const store = new DisposableStore();
		const focusKey = isHTMLElement(getActiveElement()) && bar.contains(getActiveElement()) ? (getActiveElement() as HTMLElement).dataset.focusKey : undefined;

		this.tabBarStore.value = store;
		clearNode(bar);

		const tabs = append(bar, $('.ap-td-tabs'));
		const tabButtons: HTMLButtonElement[] = [];

		tabs.setAttribute('role', 'tablist');
		tabs.setAttribute('aria-label', localize('actionPlatform.mc.worktreeTabs', "Worktree of {0}", lane.appName));

		for (const tab of DETAIL_TABS) {
			const selected = tab === this.tab;
			const element = button(tabs, `.ap-td-tab${selected ? '.active' : ''}`, tabLabel(tab), store, () => {
				if (this.tab !== tab) {
					this.tab = tab;
					this.renderDetail();
				}
			});

			tabButtons.push(element);
			element.setAttribute('role', 'tab');
			element.setAttribute('aria-selected', String(selected));
			element.setAttribute('aria-controls', 'ap-td-tabpanel');
			element.tabIndex = selected ? 0 : -1;
			element.dataset.focusKey = `tab/${tab}`;

			if (tab === 'input' && (lane.pendingPermission || lane.status === 'waiting')) {
				append(element, $('span.ap-td-tab-dot')).setAttribute('aria-label', localize('actionPlatform.mc.pendingRequest', "Pending request"));
			}
		}

		store.add(addDisposableListener(tabs, EventType.KEY_DOWN, e => {
			const index = tabButtons.findIndex(element => element === getActiveElement());

			if (index < 0 || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) {
				return;
			}

			e.preventDefault();
			tabButtons[(index + (e.key === 'ArrowRight' ? 1 : tabButtons.length - 1)) % tabButtons.length].focus();
		}));

		if (task.apps.length > 1) {
			const picker = append(bar, $('select.ap-td-app-picker')) as HTMLSelectElement;

			picker.setAttribute('aria-label', localize('actionPlatform.mc.pickApp', "App shown in the panel"));

			for (const entry of task.apps) {
				const option = append(picker, $('option')) as HTMLOptionElement;

				option.value = entry.appId;
				option.textContent = `${entry.appName} \u00b7 ${laneStatusLabel(entry.status)}`;
				option.selected = entry.appId === lane.appId;
			}

			store.add(addDisposableListener(picker, EventType.CHANGE, () => {
				this.selectedApp = picker.value;
				picker.blur();
				this.render();
			}));
		} else {
			append(bar, $('span.ap-td-faint.ap-td-tabbar-app')).textContent = lane.appName;
		}

		focusByKey(bar, focusKey);
	}

	private renderBody(task: ITask, lane: ITaskApp): void {
		const body = this.body;

		if (!body) {
			return;
		}

		const scrollTop = body.scrollTop;
		const store = new DisposableStore();

		this.bodyStore.value = store;
		this.liveToolbarStore.clear();
		this.liveView = undefined;
		this.liveStop = undefined;
		clearNode(body);
		body.classList.toggle('live', this.tab === 'live');

		switch (this.tab) {
			case 'live':
				this.renderLive(body, task, lane, store);
				break;
			case 'input':
				this.renderInputTab(body, task, lane, store);
				break;
			case 'changes':
				this.renderChanges(body, lane, store);
				break;
			case 'tests':
				this.renderTests(body, lane);
				break;
			case 'git':
				this.renderGit(body, lane, store);
				break;
			case 'context':
				this.renderContext(body, task, lane, store);
				break;
		}

		if (this.tab !== 'live') {
			body.scrollTop = scrollTop;
		}
	}

	private renderLive(panel: HTMLElement, task: ITask, lane: ITaskApp, store: DisposableStore): void {
		const toolbar = append(panel, $('.ap-td-livebar'));
		const wrap = append(panel, $('.ap-td-logwrap'));
		const log = append(wrap, $('.ap-td-log'));
		const jump = append(wrap, $('button.ap-td-jump')) as HTMLButtonElement;

		log.setAttribute('role', 'log');
		log.setAttribute('aria-live', 'polite');
		log.setAttribute('aria-label', localize('actionPlatform.mc.liveLabel', "Live output of {0}", lane.appName));
		log.tabIndex = 0;
		jump.appendChild(renderIcon(Codicon.arrowDown));
		append(jump, $('span')).textContent = localize('actionPlatform.mc.jumpLatest', "Jump to Latest");
		jump.hidden = true;
		store.add(addDisposableListener(jump, EventType.CLICK, () => {
			this.following = true;
			this.unseen = 0;
			jump.hidden = true;
			log.scrollTop = log.scrollHeight;
		}));
		store.add(addDisposableListener(log, EventType.SCROLL, () => {
			this.following = isNearBottom(log.scrollTop, log.clientHeight, log.scrollHeight);
			this.liveScrollTop = log.scrollTop;

			if (this.following) {
				this.unseen = 0;
				jump.hidden = true;
			}
		}));

		this.liveView = { toolbar, log, jump };
		this.renderLiveToolbar(task, lane);
		this.renderLogLines();

		if (this.following || this.liveScrollTop === undefined) {
			log.scrollTop = log.scrollHeight;
		} else {
			log.scrollTop = this.liveScrollTop;
		}
	}

	private renderLiveToolbar(task: ITask, lane: ITaskApp): void {
		const view = this.liveView;

		if (!view) {
			return;
		}

		const toolbar = view.toolbar;

		if (this.isEditing(toolbar)) {
			if (this.liveStop) {
				this.liveStop.disabled = !canRunLaneAction(LaneAction.Stop, lane, this.laneContext(task, lane));
			}

			return;
		}

		const focusKey = isHTMLElement(getActiveElement()) && toolbar.contains(getActiveElement()) ? (getActiveElement() as HTMLElement).dataset.focusKey : undefined;
		const store = new DisposableStore();

		this.liveToolbarStore.value = store;
		clearNode(toolbar);

		const filters = append(toolbar, $('.ap-td-segmented'));

		filters.setAttribute('role', 'group');
		filters.setAttribute('aria-label', localize('actionPlatform.mc.liveFilters', "Filter output"));

		for (const filter of LIVE_FILTERS) {
			const chip = button(filters, `.ap-td-segment${filter === this.liveFilter ? '.active' : ''}`, liveFilterLabel(filter), store, () => {
				this.liveFilter = filter;
				this.following = true;
				this.renderLiveToolbar(task, lane);
				this.renderLogLines();
			});

			chip.setAttribute('aria-pressed', String(filter === this.liveFilter));
			chip.dataset.focusKey = `filter/${filter}`;
		}

		const search = append(toolbar, $('.ap-td-search'));

		search.appendChild(renderIcon(Codicon.search));

		const query = append(search, $('input')) as HTMLInputElement;

		query.type = 'search';
		query.value = this.liveQuery;
		query.placeholder = localize('actionPlatform.mc.searchOutput', "Search output");
		query.setAttribute('aria-label', query.placeholder);
		query.dataset.focusKey = 'search';
		store.add(addDisposableListener(query, EventType.INPUT, () => {
			this.liveQuery = query.value;
			this.renderLogLines();
		}));

		const actions = append(toolbar, $('.ap-td-live-actions'));
		const scroll = iconButton(actions, `.ap-td-toggle${this.autoScroll ? '.active' : ''}`, Codicon.arrowDown, localize('actionPlatform.mc.autoScroll', "Auto-scroll"), store, () => {
			this.autoScroll = !this.autoScroll;
			this.following = this.autoScroll;
			scroll.classList.toggle('active', this.autoScroll);
			scroll.setAttribute('aria-pressed', String(this.autoScroll));

			if (this.autoScroll) {
				view.jump.hidden = true;
				view.log.scrollTop = view.log.scrollHeight;
			}
		});

		scroll.setAttribute('aria-pressed', String(this.autoScroll));
		scroll.dataset.focusKey = 'autoScroll';

		const pause = iconButton(actions, `.ap-td-toggle${this.livePaused ? '.active' : ''}`, this.livePaused ? Codicon.debugContinue : Codicon.debugPause, localize('actionPlatform.mc.pauseOutput', "Pause Output"), store, () => {
			this.livePaused = !this.livePaused;
			this.renderLiveToolbar(task, lane);

			if (!this.livePaused) {
				this.renderLogLines();
			}
		});

		pause.setAttribute('aria-pressed', String(this.livePaused));
		pause.dataset.focusKey = 'pauseOutput';
		const raw = iconButton(actions, `.ap-td-toggle${this.liveRaw ? '.active' : ''}`, Codicon.code, localize('actionPlatform.mc.rawOutput', "Raw Output"), store, () => {
			this.liveRaw = !this.liveRaw;
			this.renderLiveToolbar(task, lane);
			this.renderLogLines();
		}, false);

		raw.setAttribute('aria-pressed', String(this.liveRaw));
		raw.dataset.focusKey = 'rawOutput';

		const maximize = iconButton(actions, `.ap-td-toggle${this.logsMaximized ? '.active' : ''}`, this.logsMaximized ? Codicon.screenNormal : Codicon.screenFull, this.logsMaximized ? localize('actionPlatform.mc.restoreLogs', "Restore Layout") : localize('actionPlatform.mc.maximizeLogs', "Maximize Logs"), store, () => {
			this.logsMaximized = !this.logsMaximized;
			this.root?.classList.toggle('ap-td-logs-max', this.logsMaximized);
			this.renderLiveToolbar(task, lane);
		}, false);

		maximize.setAttribute('aria-pressed', String(this.logsMaximized));
		maximize.dataset.focusKey = 'maximizeLogs';
		iconButton(actions, '.ap-td-btn.icon.compact', Codicon.copy, localize('actionPlatform.mc.copyOutput', "Copy Output"), store, () => this.clipboardService.writeText(this.visibleEvents(lane.appId).map(event => `${new Date(event.at).toLocaleTimeString()} ${event.kind} ${redactSecrets(event.text)}`).join('\n')), false).dataset.focusKey = 'copyOutput';
		iconButton(actions, '.ap-td-btn.icon.compact', Codicon.clearAll, localize('actionPlatform.mc.clearView', "Clear View"), store, () => {
			this.liveClearedAt.set(lane.appId, Date.now());
			this.renderLogLines();
		}, false).dataset.focusKey = 'clearView';

		const stop = iconButton(actions, '.ap-td-btn.compact.ap-td-live-stop', Codicon.debugStop, localize('actionPlatform.mc.stopLane', "Stop"), store, () => this.engine.stop([task.id], lane.appId));

		stop.disabled = !canRunLaneAction(LaneAction.Stop, lane, this.laneContext(task, lane));
		stop.dataset.focusKey = 'stopLane';
		this.liveStop = stop;

		focusByKey(toolbar, focusKey);
	}

	private matchesLive(event: ITaskEventRecord, appId: string): boolean {
		const query = this.liveQuery.trim().toLowerCase();

		return event.appId === appId
			&& event.at >= (this.liveClearedAt.get(appId) ?? 0)
			&& matchesLiveFilter(this.liveFilter, event.kind, event.text)
			&& (!query || event.text.toLowerCase().includes(query) || event.kind.toLowerCase().includes(query));
	}

	private visibleEvents(appId: string): ITaskEventRecord[] {
		return this.live.filter(event => this.matchesLive(event, appId));
	}

	private renderLogLines(): void {
		const view = this.liveView;

		if (!view || !this.selectedApp) {
			return;
		}

		const events = this.visibleEvents(this.selectedApp);

		this.disposeLogMarkdown();
		clearNode(view.log);
		this.unseen = 0;

		if (!events.length) {
			append(view.log, $('.ap-td-log-empty')).textContent = localize('actionPlatform.mc.noOutputYet', "No output yet.");
		}

		for (const event of events.slice(-LOG_LINES)) {
			this.appendLogLine(view.log, event);
		}

		if (this.following) {
			view.log.scrollTop = view.log.scrollHeight;
			view.jump.hidden = true;
		}
	}

	private appendLogLine(log: HTMLElement, event: ITaskEventRecord): void {
		const line = append(log, $(`.ap-td-log-line.ap-mc-log-line.${event.kind}`));

		append(line, $('span.ap-td-log-time')).textContent = new Date(event.at).toLocaleTimeString();

		const icon = append(line, $('span.ap-td-log-icon'));
		const body = append(line, $('.ap-td-log-text'));
		const text = redactSecrets(event.text);

		icon.appendChild(renderIcon(logIcon(event.kind)));
		icon.title = event.kind;

		if (this.liveRaw) {
			body.textContent = text;
			body.classList.add('ap-td-log-raw');

			return;
		}

		if (event.kind === 'message' || event.kind === 'result') {
			const split = splitContextUpdates(text);

			if (split.text) {
				const rendered = this.markdownRenderer.render(new MarkdownString(split.text));

				rendered.element.classList.add('ap-td-markdown');
				body.appendChild(rendered.element);
				this.logMarkdown.set(line, rendered);
			}

			if (split.updates.length) {
				const details = append(body, $('details.ap-td-log-updates'));

				append(details, $('summary')).textContent = localize('actionPlatform.mc.contextUpdatesCount', "Context updates ({0})", split.updates.length);
				append(details, $('pre')).textContent = split.updates.join('\n\n');
			}

			return;
		}

		const prefix = event.kind === 'command' ? '$ ' : '';

		for (const segment of parseAnsi(`${prefix}${text}`)) {
			const span = append(body, $('span'));

			span.textContent = segment.text;
			span.classList.add(...segment.classes);
		}
	}

	private removeFirstLogLine(log: HTMLElement): void {
		const first = log.firstElementChild;

		if (first) {
			this.logMarkdown.get(first)?.dispose();
			this.logMarkdown.delete(first);
			first.remove();
		}
	}

	private disposeLogMarkdown(): void {
		for (const entry of this.logMarkdown.values()) {
			entry.dispose();
		}

		this.logMarkdown.clear();
	}

	private flushLive(): void {
		const events = this.pendingLive;

		this.pendingLive = [];
		this.live = [...this.live, ...events].slice(-LIVE_LIMIT);

		const appId = this.selectedApp;
		const view = this.liveView;

		if (view && appId && !this.livePaused) {
			const matching = events.filter(event => this.matchesLive(event, appId));

			if (matching.length && view.log.firstElementChild?.classList.contains('ap-td-log-empty')) {
				clearNode(view.log);
			}

			for (const event of matching) {
				this.appendLogLine(view.log, event);
			}

			while (view.log.childElementCount > LOG_LINES) {
				this.removeFirstLogLine(view.log);
			}

			if (matching.length) {
				if (this.autoScroll && this.following) {
					view.log.scrollTop = view.log.scrollHeight;
				} else {
					this.unseen += matching.length;
					view.jump.hidden = false;
					(view.jump.lastElementChild as HTMLElement).textContent = localize('actionPlatform.mc.newEvents', "{0} New Events", this.unseen);
				}
			}
		}

		if (events.some(event => event.kind !== 'usage')) {
			this.updateLastLines();
		}
	}

	private updateLastLines(): void {
		for (const [appId, element] of this.lastLineElements) {
			const last = this.lastLine(appId);

			if (last) {
				element.textContent = last;
			}
		}
	}

	private renderInputTab(panel: HTMLElement, task: ITask, lane: ITaskApp, store: DisposableStore): void {
		if (lane.pendingPermission) {
			this.renderPermission(panel, task, lane, store);
		} else if (lane.status === 'waiting') {
			const note = append(panel, $('.ap-td-note.review'));

			note.appendChild(renderIcon(Codicon.bell));
			append(note, $('span')).textContent = localize('actionPlatform.mc.waitingFor', "{0} ({1}) is waiting for your reply.", lane.appName, lane.provider);
		}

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
		const send = button(actions, '.ap-td-btn.primary', localize('actionPlatform.mc.sendToAgent', "Send to Agent"), store, async () => {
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
			renderErrorAlert(panel, { message: git.error, kind: 'git' }, this.clipboardService, store);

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
			append(panel, $('pre.ap-mc-pre')).textContent = redactSecrets([run.output, run.error?.message].filter(Boolean).join('\n\n')) || localize('actionPlatform.mc.noOutput', "No output yet.");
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

		table.classList.add('ap-td-table');

		for (const [label, value] of rows) {
			const row = append(table, $('tr'));
			const cell = append(row, $('td.ap-t-mono'));

			row.insertBefore($('th'), cell).textContent = label;

			if (label === rows[4][0] && lane.pullRequest) {
				const url = lane.pullRequest.url;
				const link = append(cell, $('a.ap-td-link'));

				link.textContent = value;
				link.setAttribute('href', url);
				store.add(addDisposableListener(link, EventType.CLICK, e => {
					e.preventDefault();
					this.openerService.open(URI.parse(url));
				}));
			} else {
				cell.textContent = value;
			}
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
			this.render();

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
