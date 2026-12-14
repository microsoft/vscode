/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTaskList.css';
import { $, addDisposableListener, append, clearNode, disposableWindowInterval, EventType, getActiveElement, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewDescriptorService, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IActivityService, NumberBadge } from '../../../services/activity/common/activity.js';
import { IEditorService, SIDE_GROUP } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { VIEWLET_ID } from '../../files/common/files.js';
import { issueTaskDescription } from '../common/actionPlatformAppIssues.js';
import { canRunAction, ITask, TaskAction, TaskState } from '../common/actionPlatformTasks.js';
import { appSummary, DEFAULT_TASK_LIST_FILTER, filterTaskList, groupByPeriod, IRelativeAge, ITaskListFilter, relativeAge, TaskListSort, TaskPeriod } from '../common/actionPlatformTaskList.js';
import { IActionPlatformAppIssues, IAppIssuesResult } from './actionPlatformAppIssues.js';
import { ActionPlatformTaskInput } from './actionPlatformMissionControlEditor.js';
import { ActionPlatformNewTaskInput } from './actionPlatformNewTaskEditor.js';
import { ACTION_PLATFORM_QUICK_SETUP_COMMAND, isQuickSetupDone } from './actionPlatformQuickSetup.js';
import { ActionPlatformTaskCommands, stateLabel } from './actionPlatformTasksEditor.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';

const TASKS_VIEW_CONTAINER_ID = 'workbench.view.actionPlatformTasks';
const TASKS_VIEW_ID = 'workbench.view.actionPlatformTasks.list';
const TASKS_EXPLORER_VIEW_ID = 'workbench.view.actionPlatformTasks.explorer';

const tasksIcon = registerIcon('action-platform-tasks-icon', Codicon.tasklist, localize('actionPlatform.tasksIcon', "Icon of the Action Platform Tasks view and editor."));

const STATE_OPTIONS: readonly TaskState[] = [TaskState.Draft, TaskState.Running, TaskState.Waiting, TaskState.ReadyForReview, TaskState.Blocked, TaskState.Failed, TaskState.Done, TaskState.Archived];

type TasksTab = 'tasks' | 'issues';

function stateIcon(state: TaskState): { icon: ThemeIcon; tone: string } {
	switch (state) {
		case TaskState.Draft: return { icon: Codicon.file, tone: 'neutral' };
		case TaskState.Running: return { icon: ThemeIcon.modify(Codicon.loading, 'spin'), tone: 'neutral' };
		case TaskState.Waiting: return { icon: Codicon.bell, tone: 'warning' };
		case TaskState.ReadyForReview: return { icon: Codicon.gitPullRequest, tone: 'info' };
		case TaskState.Done: return { icon: Codicon.check, tone: 'success' };
		case TaskState.Failed: return { icon: Codicon.error, tone: 'error' };
		case TaskState.Blocked: return { icon: Codicon.circleSlash, tone: 'warning' };
		case TaskState.Archived: return { icon: Codicon.archive, tone: 'neutral' };
	}
}

function periodLabel(period: TaskPeriod): string {
	switch (period) {
		case TaskPeriod.Today: return localize('actionPlatform.taskList.today', "Today");
		case TaskPeriod.Yesterday: return localize('actionPlatform.taskList.yesterday', "Yesterday");
		case TaskPeriod.Week: return localize('actionPlatform.taskList.week', "Previous 7 Days");
		case TaskPeriod.Month: return localize('actionPlatform.taskList.month', "Previous 30 Days");
		case TaskPeriod.Older: return localize('actionPlatform.taskList.older', "Older");
	}
}

function ageLabel(age: IRelativeAge): string {
	switch (age.unit) {
		case 'now': return localize('actionPlatform.taskList.now', "now");
		case 'minutes': return age.value === 1 ? localize('actionPlatform.taskList.minute', "1 min ago") : localize('actionPlatform.taskList.minutes', "{0} mins ago", age.value);
		case 'hours': return age.value === 1 ? localize('actionPlatform.taskList.hour', "1 hr ago") : localize('actionPlatform.taskList.hours', "{0} hrs ago", age.value);
		case 'days': return age.value === 1 ? localize('actionPlatform.taskList.day', "1 day ago") : localize('actionPlatform.taskList.days', "{0} days ago", age.value);
		case 'weeks': return age.value === 1 ? localize('actionPlatform.taskList.week1', "1 wk ago") : localize('actionPlatform.taskList.weeks', "{0} wks ago", age.value);
		case 'months': return age.value === 1 ? localize('actionPlatform.taskList.month1', "1 mo ago") : localize('actionPlatform.taskList.months', "{0} mos ago", age.value);
		case 'years': return age.value === 1 ? localize('actionPlatform.taskList.year', "1 yr ago") : localize('actionPlatform.taskList.years', "{0} yrs ago", age.value);
	}
}

interface ITaskRow {
	readonly element: HTMLElement;
	readonly icon: HTMLElement;
	readonly title: HTMLElement;
	readonly apps: HTMLElement;
	readonly time: HTMLElement;
	readonly store: DisposableStore;
	task: ITask;
}

interface IGroupHeader {
	readonly element: HTMLButtonElement;
	readonly chevron: HTMLElement;
	readonly count: HTMLElement;
	readonly store: DisposableStore;
}

class TasksPane extends ViewPane {

	private root: HTMLElement | undefined;
	private listHost: HTMLElement | undefined;
	private emptyHost: HTMLElement | undefined;
	private issuesHost: HTMLElement | undefined;
	private tabButtons = new Map<TasksTab, HTMLButtonElement>();
	private stateSelect: HTMLSelectElement | undefined;
	private filterPanel: HTMLElement | undefined;
	private filterButton: HTMLButtonElement | undefined;
	private appSelect: HTMLSelectElement | undefined;
	private clearButton: HTMLButtonElement | undefined;
	private searchInput: HTMLInputElement | undefined;
	private sortSelect: HTMLSelectElement | undefined;
	private order: HTMLElement[] = [];
	private tab: TasksTab = 'tasks';
	private filter: ITaskListFilter = DEFAULT_TASK_LIST_FILTER;
	private selectedTask: string | undefined;
	private readonly collapsed = new Set<TaskPeriod>();
	private readonly rows = new Map<string, ITaskRow>();
	private readonly headers = new Map<TaskPeriod, IGroupHeader>();
	private readonly emptyStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly issuesStore = this._register(new MutableDisposable<DisposableStore>());
	private issuesByApp = new Map<string, IAppIssuesResult>();
	private issuesLoading = false;
	private issuesRequest = 0;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformAppIssues private readonly appIssues: IActionPlatformAppIssues,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IClipboardService private readonly clipboardService: IClipboardService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		const root = this.root = append(container, $('.ap-tl'));

		this.renderTabs(root);
		this.renderFilters(root);

		this.listHost = append(root, $('.ap-tl-list'));
		this.listHost.setAttribute('role', 'listbox');
		this.listHost.setAttribute('aria-label', localize('actionPlatform.taskList.label', "Tasks"));
		this.emptyHost = append(root, $('.ap-tl-empty'));
		this.issuesHost = append(root, $('.ap-tl-list.ap-tl-issues'));

		this._register(addDisposableListener(this.listHost, EventType.KEY_DOWN, e => this.onListKey(e)));
		this._register(this.tasksService.onDidChangeTasks(() => this.refresh()));
		this._register(this.workspaces.onDidChange(() => {
			this.fillAppSelect();

			if (this.tab === 'issues') {
				this.loadIssues();
			}
		}));
		this._register(this.appIssues.onDidChange(() => this.tab === 'issues' && this.loadIssues()));
		this._register(this.editorService.onDidActiveEditorChange(() => this.syncWithEditor()));
		this._register(disposableWindowInterval(getWindow(root), () => this.refresh(), 60 * 1000));
		this.tasksService.ready.then(() => this.refresh());
		this.syncWithEditor();
		this.setTab('tasks');
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);

		if (this.root) {
			this.root.style.height = `${height}px`;
		}
	}

	override focus(): void {
		super.focus();

		[...this.rows.values()].find(row => row.element.tabIndex === 0)?.element.focus();
	}

	private renderTabs(root: HTMLElement): void {
		const tabs = append(root, $('.ap-tl-tabs'));

		tabs.setAttribute('role', 'tablist');

		const entries: [TasksTab, string][] = [
			['tasks', localize('actionPlatform.taskList.tabTasks', "Tasks")],
			['issues', localize('actionPlatform.taskList.tabIssues', "Issues")],
		];

		for (const [tab, label] of entries) {
			const button = append(tabs, $('button.ap-tl-tab')) as HTMLButtonElement;

			button.type = 'button';
			button.textContent = label;
			button.setAttribute('role', 'tab');
			this.tabButtons.set(tab, button);
			this._register(addDisposableListener(button, EventType.CLICK, () => this.setTab(tab)));
		}
	}

	private iconButton(container: HTMLElement, icon: ThemeIcon, label: string, run: () => unknown): HTMLButtonElement {
		const button = append(container, $(`button.ap-tl-icon-button${ThemeIcon.asCSSSelector(icon)}`)) as HTMLButtonElement;

		button.type = 'button';
		button.setAttribute('aria-label', label);
		this._register(this.hoverService.setupDelayedHover(button, { content: label }));
		this._register(addDisposableListener(button, EventType.CLICK, e => {
			e.stopPropagation();
			run();
		}));

		return button;
	}

	private renderFilters(root: HTMLElement): void {
		const filters = append(root, $('.ap-tl-filters'));
		const searchBox = append(filters, $('.ap-tl-search'));

		append(searchBox, $(`span.ap-tl-search-icon${ThemeIcon.asCSSSelector(Codicon.search)}`));

		const search = this.searchInput = append(searchBox, $('input.ap-tl-search-input')) as HTMLInputElement;

		search.placeholder = localize('actionPlatform.taskList.search', "Search tasks...");
		search.setAttribute('aria-label', search.placeholder);
		this._register(addDisposableListener(search, EventType.INPUT, () => this.setFilter({ search: search.value })));

		this.clearButton = this.iconButton(searchBox, Codicon.close, localize('actionPlatform.taskList.clearSearch', "Clear Search"), () => {
			search.value = '';
			this.setFilter({ search: '' });
			search.focus();
		});
		this.filterButton = this.iconButton(searchBox, Codicon.filter, localize('actionPlatform.taskList.moreFilters', "More Filters"), () => {
			if (this.filterPanel) {
				this.filterPanel.hidden = !this.filterPanel.hidden;
				this.filterButton?.setAttribute('aria-expanded', String(!this.filterPanel.hidden));
			}
		});
		this.filterButton.setAttribute('aria-expanded', 'false');

		const panel = this.filterPanel = append(filters, $('.ap-tl-filter-panel'));

		panel.hidden = true;

		const appLabel = append(panel, $('label.ap-tl-field-label'));

		appLabel.textContent = localize('actionPlatform.taskList.application', "Application");
		this.appSelect = append(panel, $('select.ap-tl-select')) as HTMLSelectElement;
		this.appSelect.id = `${this.id}.application`;
		appLabel.setAttribute('for', this.appSelect.id);
		this.fillAppSelect();
		this._register(addDisposableListener(this.appSelect, EventType.CHANGE, () => this.setFilter({ appKey: this.appSelect?.value || undefined })));

		const sortLabel = append(panel, $('label.ap-tl-field-label'));
		const sort = this.sortSelect = append(panel, $('select.ap-tl-select')) as HTMLSelectElement;
		const sorts: [TaskListSort, string][] = [
			['updated', localize('actionPlatform.taskList.sortUpdated', "Sort by last updated")],
			['created', localize('actionPlatform.taskList.sortCreated', "Sort by created")],
		];

		sortLabel.textContent = localize('actionPlatform.taskList.sort', "Sort");
		sort.id = `${this.id}.sort`;
		sortLabel.setAttribute('for', sort.id);

		for (const [value, label] of sorts) {
			const option = append(sort, $('option')) as HTMLOptionElement;

			option.value = value;
			option.textContent = label;
		}

		this._register(addDisposableListener(sort, EventType.CHANGE, () => this.setFilter({ sort: sort.value as TaskListSort })));

		const state = this.stateSelect = append(filters, $('select.ap-tl-select.ap-tl-state')) as HTMLSelectElement;
		const all = append(state, $('option')) as HTMLOptionElement;

		state.setAttribute('aria-label', localize('actionPlatform.taskList.status', "Status"));
		all.value = 'all';
		all.textContent = localize('actionPlatform.taskList.allStatuses', "All statuses");

		for (const value of STATE_OPTIONS) {
			const option = append(state, $('option')) as HTMLOptionElement;

			option.value = value;
			option.textContent = stateLabel(value);
		}

		this._register(addDisposableListener(state, EventType.CHANGE, () => this.setFilter({ state: state.value as TaskState | 'all' })));
		this.updateFilterChrome();
	}

	private fillAppSelect(): void {
		const select = this.appSelect;

		if (!select) {
			return;
		}

		clearNode(select);

		const all = append(select, $('option')) as HTMLOptionElement;

		all.value = '';
		all.textContent = localize('actionPlatform.taskList.allApplications', "All applications");

		for (const app of this.workspaces.apps()) {
			const option = append(select, $('option')) as HTMLOptionElement;

			option.value = app.key;
			option.textContent = `${app.project.name} / ${app.app.name}`;
			option.selected = app.key === this.filter.appKey;
		}
	}

	private updateFilterChrome(): void {
		if (this.clearButton) {
			this.clearButton.hidden = !this.filter.search;
		}

		this.filterButton?.classList.toggle('active', !!this.filter.appKey || this.filter.sort !== DEFAULT_TASK_LIST_FILTER.sort);

		if (this.stateSelect) {
			this.stateSelect.hidden = this.tab !== 'tasks';
		}
	}

	private setFilter(change: Partial<ITaskListFilter>): void {
		this.filter = { ...this.filter, ...change };
		this.updateFilterChrome();

		if (this.tab === 'tasks') {
			this.refresh();
		} else {
			this.renderIssues();
		}
	}

	private setTab(tab: TasksTab): void {
		this.tab = tab;

		for (const [key, button] of this.tabButtons) {
			button.classList.toggle('active', key === tab);
			button.setAttribute('aria-selected', String(key === tab));
			button.tabIndex = key === tab ? 0 : -1;
		}

		if (this.listHost && this.issuesHost && this.emptyHost) {
			this.listHost.hidden = tab !== 'tasks';
			this.issuesHost.hidden = tab !== 'issues';
			this.emptyHost.hidden = true;
		}

		this.updateFilterChrome();

		if (tab === 'issues') {
			this.loadIssues();
		} else {
			this.refresh();
		}
	}

	private syncWithEditor(): void {
		const active = this.editorService.activeEditor;

		if (active instanceof ActionPlatformTaskInput) {
			this.selectedTask = active.taskId;
		} else if (active instanceof ActionPlatformNewTaskInput) {
			this.selectedTask = undefined;
		} else {
			return;
		}

		this.updateSelection();
	}

	private updateSelection(): void {
		const visible = [...this.rows.values()].filter(row => !row.element.hidden);
		const focusable = visible.find(row => row.task.id === this.selectedTask) ?? visible[0];

		for (const row of this.rows.values()) {
			const selected = row.task.id === this.selectedTask;

			row.element.classList.toggle('selected', selected);
			row.element.setAttribute('aria-selected', String(selected));
			row.element.tabIndex = row === focusable ? 0 : -1;
		}
	}

	private refresh(): void {
		const list = this.listHost;
		const empty = this.emptyHost;

		if (!list || !empty || this.tab !== 'tasks') {
			return;
		}

		const now = Date.now();
		const tasks = filterTaskList(this.tasksService.tasks, this.filter);
		const groups = groupByPeriod(tasks, now, this.filter.sort === 'created' ? task => task.createdAt : task => task.updatedAt);
		const order: HTMLElement[] = [];
		const seenRows = new Set<string>();
		const seenGroups = new Set<TaskPeriod>();

		for (const group of groups) {
			const header = this.headers.get(group.period) ?? this.createHeader(group.period);
			const collapsed = this.collapsed.has(group.period);

			seenGroups.add(group.period);
			header.count.textContent = String(group.tasks.length);
			header.element.setAttribute('aria-expanded', String(!collapsed));
			header.chevron.className = `ap-tl-chevron ${ThemeIcon.asClassName(collapsed ? Codicon.chevronRight : Codicon.chevronDown)}`;
			order.push(header.element);

			for (const task of group.tasks) {
				const row = this.rows.get(task.id) ?? this.createRow(task);

				seenRows.add(task.id);
				row.task = task;
				row.element.hidden = collapsed;
				this.updateRow(row, now);
				order.push(row.element);
			}
		}

		for (const [id, row] of this.rows) {
			if (!seenRows.has(id)) {
				row.element.remove();
				row.store.dispose();
				this.rows.delete(id);
			}
		}

		for (const [period, header] of this.headers) {
			if (!seenGroups.has(period)) {
				header.element.remove();
				header.store.dispose();
				this.headers.delete(period);
			}
		}

		let cursor = list.firstChild;

		for (const element of order) {
			if (element === cursor) {
				cursor = cursor.nextSibling;
			} else {
				list.insertBefore(element, cursor);
			}
		}

		this.order = order;
		this.updateSelection();
		this.renderEmpty(empty, tasks.length);
	}

	private renderEmpty(empty: HTMLElement, count: number): void {
		const store = new DisposableStore();

		this.emptyStore.value = store;
		clearNode(empty);
		empty.hidden = count > 0;

		if (count > 0) {
			return;
		}

		const hasAny = this.tasksService.tasks.length > 0;

		append(empty, $('div')).textContent = hasAny
			? localize('actionPlatform.taskList.noMatch', "No tasks match these filters.")
			: localize('actionPlatform.taskList.noTasks', "No tasks yet. Describe an outcome once; agents work in parallel worktrees and open one pull request per app.");

		const action = append(empty, $('button.ap-tl-button')) as HTMLButtonElement;

		action.type = 'button';
		action.textContent = hasAny ? localize('actionPlatform.taskList.resetFilters', "Reset Filters") : localize('actionPlatform.taskList.newTask', "New Task");
		store.add(addDisposableListener(action, EventType.CLICK, () => {
			if (hasAny) {
				this.resetFilters();
			} else {
				this.commandService.executeCommand(ActionPlatformTaskCommands.NewTask);
			}
		}));
	}

	private resetFilters(): void {
		this.filter = DEFAULT_TASK_LIST_FILTER;

		for (const control of [this.searchInput, this.stateSelect, this.appSelect, this.sortSelect]) {
			if (control) {
				control.value = control === this.stateSelect ? 'all' : control === this.sortSelect ? DEFAULT_TASK_LIST_FILTER.sort : '';
			}
		}

		this.updateFilterChrome();
		this.refresh();
	}

	private createHeader(period: TaskPeriod): IGroupHeader {
		const element = $('button.ap-tl-group.ap-tl-nav') as HTMLButtonElement;
		const chevron = append(element, $('span.ap-tl-chevron'));

		element.type = 'button';
		append(element, $('span.ap-tl-group-label')).textContent = periodLabel(period);

		const count = append(element, $('span.ap-tl-group-count'));
		const store = new DisposableStore();
		const header = { element, chevron, count, store };

		store.add(addDisposableListener(element, EventType.CLICK, () => {
			if (this.collapsed.has(period)) {
				this.collapsed.delete(period);
			} else {
				this.collapsed.add(period);
			}

			this.refresh();
		}));
		this.headers.set(period, header);

		return header;
	}

	private createRow(task: ITask): ITaskRow {
		const store = new DisposableStore();
		const element = $('.ap-tl-row.ap-tl-nav');
		const icon = append(element, $('span.ap-tl-status'));
		const text = append(element, $('.ap-tl-text'));
		const title = append(text, $('.ap-tl-title'));
		const apps = append(text, $('.ap-tl-apps'));
		const time = append(element, $('span.ap-tl-time'));
		const more = append(element, $(`button.ap-tl-icon-button.ap-tl-more${ThemeIcon.asCSSSelector(Codicon.ellipsis)}`)) as HTMLButtonElement;
		const row: ITaskRow = { element, icon, title, apps, time, store, task };

		element.setAttribute('role', 'option');
		element.dataset.taskId = task.id;
		more.type = 'button';
		more.tabIndex = -1;
		more.setAttribute('aria-label', localize('actionPlatform.taskList.actions', "Task Actions"));
		store.add(this.hoverService.setupDelayedHover(title, () => ({ content: row.task.title })));
		store.add(addDisposableListener(element, EventType.CLICK, () => this.open(row.task)));
		store.add(addDisposableListener(element, EventType.CONTEXT_MENU, e => {
			e.preventDefault();
			this.showMenu(row.task, { x: e.clientX, y: e.clientY });
		}));
		store.add(addDisposableListener(more, EventType.CLICK, e => {
			e.stopPropagation();
			this.showMenu(row.task, more);
		}));
		this.rows.set(task.id, row);

		return row;
	}

	private updateRow(row: ITaskRow, now: number): void {
		const task = row.task;
		const { icon, tone } = stateIcon(task.state);
		const time = this.filter.sort === 'created' ? task.createdAt : task.updatedAt;
		const apps = appSummary(task.apps.map(app => app.appName)) || localize('actionPlatform.taskList.noApps', "No apps");

		row.icon.className = `ap-tl-status ${tone} ${ThemeIcon.asClassName(icon)}`;
		row.icon.title = stateLabel(task.state);
		row.title.textContent = task.title;
		row.apps.textContent = apps;
		row.time.textContent = ageLabel(relativeAge(time, now));
		row.element.setAttribute('aria-label', localize('actionPlatform.taskList.rowLabel', "{0}, {1}, {2}", task.title, stateLabel(task.state), apps));
	}

	private navigable(): HTMLElement[] {
		return this.order.filter(element => !element.hidden);
	}

	private onListKey(e: KeyboardEvent): void {
		const event = new StandardKeyboardEvent(e);
		const items = this.navigable();
		const active = getActiveElement();
		const index = items.findIndex(item => item === active);

		if (index < 0) {
			return;
		}

		const current = items[index];
		const task = current.dataset.taskId ? this.tasksService.get(current.dataset.taskId) : undefined;
		let next: HTMLElement | undefined;

		if (event.keyCode === KeyCode.DownArrow) {
			next = items[Math.min(items.length - 1, index + 1)];
		} else if (event.keyCode === KeyCode.UpArrow) {
			next = items[Math.max(0, index - 1)];
		} else if (event.keyCode === KeyCode.Home) {
			next = items[0];
		} else if (event.keyCode === KeyCode.End) {
			next = items[items.length - 1];
		} else if (task && (event.keyCode === KeyCode.Enter || event.keyCode === KeyCode.Space)) {
			event.preventDefault();
			this.open(task);

			return;
		} else if (task && (event.keyCode === KeyCode.ContextMenu || (event.shiftKey && event.keyCode === KeyCode.F10))) {
			event.preventDefault();
			this.showMenu(task, current);

			return;
		} else {
			return;
		}

		event.preventDefault();

		for (const item of items) {
			if (item.classList.contains('ap-tl-row')) {
				item.tabIndex = item === next ? 0 : -1;
			}
		}

		next?.focus();
	}

	private async open(task: ITask): Promise<void> {
		this.selectedTask = task.id;
		this.updateSelection();
		await this.run(() => this.commandService.executeCommand(ActionPlatformTaskCommands.Open, task.id));
	}

	private async run(action: () => Promise<unknown>): Promise<void> {
		try {
			await action();
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private showMenu(task: ITask, anchor: HTMLElement | { x: number; y: number }): void {
		const readOnly = this.tasksService.isReadOnly(task.id);
		const actions: IAction[] = [
			toAction({ id: 'actionPlatform.taskList.open', label: localize('actionPlatform.taskList.openTask', "Open Task"), run: () => this.open(task) }),
			toAction({ id: 'actionPlatform.taskList.openSide', label: localize('actionPlatform.taskList.openSide', "Open to the Side"), run: () => this.run(() => this.editorService.openEditor(new ActionPlatformTaskInput(task.id, task.title), { pinned: true }, SIDE_GROUP)) }),
		];

		if (task.state === TaskState.Draft && !readOnly) {
			actions.push(toAction({ id: 'actionPlatform.taskList.edit', label: localize('actionPlatform.taskList.editDraft', "Edit Draft"), run: () => this.run(() => this.commandService.executeCommand(ActionPlatformTaskCommands.NewTask, { editTaskId: task.id })) }));
		}

		if (canRunAction(TaskAction.Retry, task.state, readOnly)) {
			actions.push(toAction({ id: 'actionPlatform.taskList.retry', label: localize('actionPlatform.taskList.retry', "Retry"), run: () => this.run(() => this.commandService.executeCommand(ActionPlatformTaskCommands.Retry, [task.id])) }));
		}

		actions.push(toAction({ id: 'actionPlatform.taskList.copyId', label: localize('actionPlatform.taskList.copyId', "Copy Task ID"), run: () => this.clipboardService.writeText(task.id) }));

		if (canRunAction(TaskAction.Archive, task.state, readOnly)) {
			actions.push(new Separator());
			actions.push(toAction({ id: 'actionPlatform.taskList.archive', label: localize('actionPlatform.taskList.archive', "Archive"), run: () => this.archive(task) }));
		}

		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
		});
	}

	private async archive(task: ITask): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			message: localize('actionPlatform.taskList.confirmArchive', "Archive {0}?", task.id),
			detail: localize('actionPlatform.taskList.confirmArchiveDetail', "Archived tasks are hidden from the list. Pick the Archived status to see them again."),
			primaryButton: localize({ key: 'actionPlatform.taskList.archiveButton', comment: ['&& denotes a mnemonic'] }, "&&Archive"),
		});

		if (confirmed) {
			await this.run(() => this.tasksService.archive([task.id]));
		}
	}

	private async loadIssues(): Promise<void> {
		const request = ++this.issuesRequest;
		const apps = this.workspaces.apps();

		this.issuesLoading = true;
		this.renderIssues();

		const results = await Promise.all(apps.map(async app => [app.key, await this.appIssues.list(app, CancellationToken.None)] as const));

		if (request !== this.issuesRequest) {
			return;
		}

		this.issuesByApp = new Map(results);
		this.issuesLoading = false;
		this.renderIssues();
	}

	private renderIssues(): void {
		const host = this.issuesHost;

		if (!host || this.tab !== 'issues') {
			return;
		}

		const store = new DisposableStore();
		const focused = getActiveElement();
		const focusKey = isHTMLElement(focused) && host.contains(focused) ? focused.dataset.issueKey : undefined;
		const scrollTop = host.scrollTop;
		const issueRows = new Map<string, HTMLElement>();

		this.issuesStore.value = store;
		clearNode(host);

		const toolbar = append(host, $('.ap-tl-issues-toolbar'));
		const refresh = append(toolbar, $(`button.ap-tl-icon-button${ThemeIcon.asCSSSelector(Codicon.refresh)}`)) as HTMLButtonElement;

		append(toolbar, $('span.ap-tl-muted')).textContent = this.issuesLoading ? localize('actionPlatform.issues.loading', "Loading issues...") : localize('actionPlatform.taskList.issuesHint', "Click an issue to start a task from it.");
		refresh.type = 'button';
		refresh.disabled = this.issuesLoading;
		refresh.setAttribute('aria-label', localize('actionPlatform.issues.refresh', "Refresh"));
		store.add(this.hoverService.setupDelayedHover(refresh, { content: localize('actionPlatform.issues.refresh', "Refresh") }));
		store.add(addDisposableListener(refresh, EventType.CLICK, () => this.appIssues.refresh()));

		const apps = this.workspaces.apps().filter(app => !this.filter.appKey || app.key === this.filter.appKey);
		const needle = this.filter.search.trim().toLowerCase();

		if (!apps.length) {
			append(host, $('.ap-tl-empty')).textContent = localize('actionPlatform.issues.noApps', "No cloned apps. Clone an app to list its open issues.");

			return;
		}

		let total = 0;

		for (const app of apps) {
			const result = this.issuesByApp.get(app.key);

			if (!result) {
				continue;
			}

			const issues = result.issues.filter(issue => !needle || `#${issue.number} ${issue.title} ${issue.labels.join(' ')}`.toLowerCase().includes(needle));

			total += issues.length;

			if (!issues.length && !result.error) {
				continue;
			}

			append(host, $('.ap-tl-group.ap-tl-static')).textContent = app.app.name;

			if (result.error) {
				append(host, $('.ap-tl-muted.ap-tl-error')).textContent = result.error;
			}

			for (const issue of issues) {
				const key = `${app.key}#${issue.number}`;
				const row = append(host, $('.ap-tl-row'));
				const text = append(row, $('.ap-tl-text'));
				const title = append(text, $('.ap-tl-title'));
				const createTask = () => this.commandService.executeCommand(ActionPlatformTaskCommands.NewTask, { appKey: app.key, description: issueTaskDescription(issue), issue: { number: issue.number, url: issue.url, title: issue.title } });

				row.tabIndex = 0;
				row.dataset.issueKey = key;
				issueRows.set(key, row);
				row.setAttribute('role', 'button');
				title.textContent = `#${issue.number} ${issue.title}`;
				append(text, $('.ap-tl-apps')).textContent = issue.labels.join(', ') || app.app.name;

				if (issue.updatedAt) {
					append(row, $('span.ap-tl-time')).textContent = ageLabel(relativeAge(Date.parse(issue.updatedAt), Date.now()));
				}

				const external = append(row, $(`button.ap-tl-icon-button.ap-tl-more${ThemeIcon.asCSSSelector(Codicon.linkExternal)}`)) as HTMLButtonElement;

				external.type = 'button';
				external.tabIndex = -1;
				external.setAttribute('aria-label', localize('actionPlatform.issues.open', "Open"));
				store.add(this.hoverService.setupDelayedHover(title, { content: `#${issue.number} ${issue.title}` }));
				store.add(addDisposableListener(external, EventType.CLICK, e => {
					e.stopPropagation();
					this.openerService.open(URI.parse(issue.url), { openExternal: true });
				}));
				store.add(addDisposableListener(row, EventType.CLICK, createTask));
				store.add(addDisposableListener(row, EventType.KEY_DOWN, e => {
					if (e.key === 'Enter') {
						e.preventDefault();
						createTask();
					}
				}));
			}
		}

		if (!total && !this.issuesLoading && ![...this.issuesByApp.values()].some(result => result.error)) {
			append(host, $('.ap-tl-empty')).textContent = localize('actionPlatform.issues.none', "No open issues in your cloned apps.");
		}

		host.scrollTop = scrollTop;

		if (focusKey) {
			issueRows.get(focusKey)?.focus();
		}
	}

	override dispose(): void {
		for (const row of this.rows.values()) {
			row.store.dispose();
		}

		for (const header of this.headers.values()) {
			header.store.dispose();
		}

		this.rows.clear();
		this.headers.clear();
		super.dispose();
	}
}

class ActionPlatformTasksViewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformTasks';

	constructor(
		@IActionPlatformTasksService tasks: IActionPlatformTasksService,
		@IActivityService activityService: IActivityService,
	) {
		super();

		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
			id: TASKS_VIEW_CONTAINER_ID,
			title: localize2('actionPlatform.tasksContainer', "Tasks"),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [TASKS_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
			icon: tasksIcon,
			order: 2
		}, ViewContainerLocation.Sidebar);
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

		viewsRegistry.registerViews([{
			id: TASKS_VIEW_ID,
			name: localize2('actionPlatform.tasksView', "Tasks"),
			ctorDescriptor: new SyncDescriptor(TasksPane),
			containerIcon: tasksIcon,
			canToggleVisibility: false,
			canMoveView: true,
			order: 0
		}], container);

		const explorerContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).get(VIEWLET_ID);

		if (explorerContainer) {
			viewsRegistry.registerViews([{
				id: TASKS_EXPLORER_VIEW_ID,
				name: localize2('actionPlatform.tasksExplorerView', "Tasks"),
				ctorDescriptor: new SyncDescriptor(TasksPane),
				containerIcon: tasksIcon,
				canToggleVisibility: true,
				canMoveView: true,
				when: ContextKeyExpr.equals('workbenchState', 'workspace'),
				order: 5
			}], explorerContainer);
		}

		const badge = this._register(new MutableDisposable());
		const updateBadge = () => {
			const waiting = tasks.tasks.filter(task => !task.archived).reduce((count, task) => count + task.apps.filter(lane => lane.status === 'waiting').length, 0);

			badge.value = waiting ? activityService.showViewContainerActivity(TASKS_VIEW_CONTAINER_ID, { badge: new NumberBadge(waiting, count => localize('actionPlatform.tasks.waitingBadge', "{0} lanes waiting for you", count)) }) : undefined;
		};

		this._register(tasks.onDidChangeTasks(updateBadge));
		tasks.ready.then(updateBadge);
	}
}

registerWorkbenchContribution2(ActionPlatformTasksViewContribution.ID, ActionPlatformTasksViewContribution, WorkbenchPhase.AfterRestored);

const category = localize2('actionPlatform.category', "Action Platform");

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.OpenTasks, title: localize2('actionPlatform.openTasks', "Open Tasks"), category, f1: true, icon: Codicon.tasklist });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const viewsService = accessor.get(IViewsService);
		const storage = accessor.get(IStorageService);
		const commandService = accessor.get(ICommandService);

		await viewsService.openView(TASKS_VIEW_ID, true);

		if (!isQuickSetupDone(storage)) {
			await commandService.executeCommand(ACTION_PLATFORM_QUICK_SETUP_COMMAND);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'actionPlatform.taskList.new',
			title: localize2('actionPlatform.taskList.newTaskTitle', "New Task"),
			icon: Codicon.add,
			f1: false,
			menu: { id: MenuId.ViewTitle, when: ContextKeyExpr.or(ContextKeyExpr.equals('view', TASKS_VIEW_ID), ContextKeyExpr.equals('view', TASKS_EXPLORER_VIEW_ID)), group: 'navigation', order: 0 }
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand(ActionPlatformTaskCommands.NewTask);
	}
});
