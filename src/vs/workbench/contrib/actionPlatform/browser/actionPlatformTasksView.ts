/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTaskList.css';
import './media/actionPlatformInitiatives.css';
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
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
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
import { IAppIssue, issueMatches, pageIssues } from '../common/actionPlatformAppIssues.js';
import { canRunAction, ITask, TaskAction, TaskState } from '../common/actionPlatformTasks.js';
import { appSummary, DEFAULT_TASK_LIST_FILTER, filterTaskList, groupByPeriod, groupTaskListByInitiative, IInitiativeListGroup, IRelativeAge, ITaskListFilter, relativeAge, TaskGrouping, TaskListSort, TaskPeriod } from '../common/actionPlatformTaskList.js';
import { IActionPlatformAppIssues, IAppIssuesResult } from './actionPlatformAppIssues.js';
import { ActionPlatformInitiativeInput } from './actionPlatformInitiativeEditor.js';
import { renderProgressBar } from './actionPlatformInitiativeParts.js';
import { IActionPlatformInitiativesService } from './actionPlatformInitiativesService.js';
import { ActionPlatformTaskInput } from './actionPlatformMissionControlEditor.js';
import { ActionPlatformNewTaskInput } from './actionPlatformNewTaskEditor.js';
import { ACTION_PLATFORM_QUICK_SETUP_COMMAND, isQuickSetupDone } from './actionPlatformQuickSetup.js';
import { ActionPlatformTaskCommands, stateLabel } from './actionPlatformTasksEditor.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

const TASKS_VIEW_CONTAINER_ID = 'workbench.view.actionPlatformTasks';
const TASKS_VIEW_ID = 'workbench.view.actionPlatformTasks.list';
const TASKS_EXPLORER_VIEW_ID = 'workbench.view.actionPlatformTasks.explorer';

const tasksIcon = registerIcon('action-platform-tasks-icon', Codicon.tasklist, localize('actionPlatform.tasksIcon', "Icon of the Action Platform Tasks view and editor."));

const STATE_OPTIONS: readonly TaskState[] = [TaskState.Draft, TaskState.Running, TaskState.Waiting, TaskState.ReadyForReview, TaskState.Blocked, TaskState.Failed, TaskState.Done, TaskState.Archived];

type TasksTab = 'tasks' | 'issues';

const ISSUE_PAGE_SIZE = 100;
const ISSUE_GROUPS_COLLAPSED_KEY = 'actionPlatform.issues.collapsedGroups';
const GROUPING_KEY = 'actionPlatform.taskList.grouping';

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

interface IInitiativeRow {
	readonly element: HTMLElement;
	readonly store: DisposableStore;
}

interface IIssueGroup {
	readonly app: IWorkspaceApp;
	readonly issues: readonly IAppIssue[];
	readonly error: string | undefined;
	readonly header: HTMLButtonElement;
	readonly chevron: HTMLElement;
	readonly body: HTMLElement;
	readonly rows: MutableDisposable<DisposableStore>;
	items: HTMLElement[];
}

interface IIssueRowActions {
	start(): void;
	menu(anchor: HTMLElement): void;
}

class TasksPane extends ViewPane {

	private root: HTMLElement | undefined;
	private listHost: HTMLElement | undefined;
	private emptyHost: HTMLElement | undefined;
	private issuesHost: HTMLElement | undefined;
	private tabButtons = new Map<TasksTab, HTMLButtonElement>();
	private stateSelect: HTMLSelectElement | undefined;
	private selectsHost: HTMLElement | undefined;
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
	private selectedInitiative: string | undefined;
	private grouping: TaskGrouping = 'date';
	private readonly collapsed = new Set<TaskPeriod>();
	private readonly collapsedInitiatives = new Set<string>();
	private initiativeNodes: IInitiativeRow[] = [];
	private readonly rows = new Map<string, ITaskRow>();
	private readonly headers = new Map<TaskPeriod, IGroupHeader>();
	private readonly emptyStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly issuesStore = this._register(new MutableDisposable<DisposableStore>());
	private issuesByApp = new Map<string, IAppIssuesResult>();
	private issuesLoading = false;
	private issuesRequest = 0;
	private selectedIssueUrl: string | undefined;
	private refreshButton: HTMLButtonElement | undefined;
	private collapsedIssueGroups = new Set<string>();
	private readonly issuesShown = new Map<string, number>();
	private readonly issueGroups = new Map<string, IIssueGroup>();
	private readonly issueActions = new WeakMap<HTMLElement, IIssueRowActions>();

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
		@IActionPlatformInitiativesService private readonly initiativesService: IActionPlatformInitiativesService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformAppIssues private readonly appIssues: IActionPlatformAppIssues,
		@IEditorService private readonly editorService: IEditorService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IStorageService private readonly storageService: IStorageService,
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
		this._register(addDisposableListener(this.issuesHost, EventType.KEY_DOWN, e => this.onIssuesKey(e)));
		this._register(addDisposableListener(this.issuesHost, EventType.FOCUS_IN, e => {
			const target = e.target;

			if (isHTMLElement(target) && target.dataset.nav) {
				this.setRoving(target);
			}
		}));
		this.collapsedIssueGroups = this.readCollapsedIssueGroups();
		this.grouping = this.storageService.get(GROUPING_KEY, StorageScope.WORKSPACE) === 'initiative' ? 'initiative' : 'date';
		this._register(this.tasksService.onDidChangeTasks(() => this.refresh()));
		this._register(this.initiativesService.onDidChange(() => this.refresh()));
		this.initiativesService.ready.then(() => this.refresh());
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

	private readCollapsedIssueGroups(): Set<string> {
		try {
			const stored: unknown = JSON.parse(this.storageService.get(ISSUE_GROUPS_COLLAPSED_KEY, StorageScope.WORKSPACE, '[]'));

			return new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string') : []);
		} catch {
			return new Set();
		}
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
		this.refreshButton = this.iconButton(searchBox, Codicon.refresh, localize('actionPlatform.issues.refresh', "Refresh"), () => this.appIssues.refresh());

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

		const selects = this.selectsHost = append(filters, $('.ap-tl-selects'));
		const state = this.stateSelect = append(selects, $('select.ap-tl-select.ap-tl-state')) as HTMLSelectElement;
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

		const group = append(selects, $('select.ap-tl-select.ap-tl-group-by')) as HTMLSelectElement;
		const groupings: [TaskGrouping, string][] = [
			['date', localize('actionPlatform.taskList.groupDate', "Group: Date")],
			['initiative', localize('actionPlatform.taskList.groupInitiative', "Group: Initiative")],
		];

		group.setAttribute('aria-label', localize('actionPlatform.taskList.groupBy', "Group Tasks By"));

		for (const [value, label] of groupings) {
			const option = append(group, $('option')) as HTMLOptionElement;

			option.value = value;
			option.textContent = label;
		}

		group.value = this.grouping;
		this._register(addDisposableListener(group, EventType.CHANGE, () => {
			this.grouping = group.value === 'initiative' ? 'initiative' : 'date';
			this.storageService.store(GROUPING_KEY, this.grouping, StorageScope.WORKSPACE, StorageTarget.USER);
			this.refresh();
		}));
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

		if (this.selectsHost) {
			this.selectsHost.hidden = this.tab !== 'tasks';
		}

		if (this.searchInput) {
			this.searchInput.placeholder = this.tab === 'issues' ? localize('actionPlatform.issues.search', "Search issues...") : localize('actionPlatform.taskList.search', "Search tasks...");
			this.searchInput.setAttribute('aria-label', this.searchInput.placeholder);
		}

		if (this.refreshButton) {
			this.refreshButton.hidden = this.tab !== 'issues';
			this.refreshButton.disabled = this.issuesLoading;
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

		if (active instanceof ActionPlatformInitiativeInput) {
			this.selectedTask = undefined;
			this.selectedInitiative = active.initiativeId;
			this.updateSelection();

			return;
		}

		this.selectedInitiative = undefined;

		if (active instanceof ActionPlatformTaskInput) {
			this.selectedTask = active.taskId;
			this.selectedIssueUrl = this.tasksService.get(active.taskId)?.issue?.url.trim().toLowerCase();
		} else if (active instanceof ActionPlatformNewTaskInput) {
			this.selectedTask = undefined;
			this.selectedIssueUrl = active.form?.issue?.url.trim().toLowerCase();
		} else {
			return;
		}

		this.updateSelection();
		this.updateIssueSelection();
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

		for (const node of this.initiativeNodes) {
			const selected = !!node.element.dataset.initiativeId && node.element.dataset.initiativeId === this.selectedInitiative;

			node.element.classList.toggle('selected', selected);
			node.element.setAttribute('aria-selected', String(selected));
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
		const order: HTMLElement[] = [];
		const seenRows = new Set<string>();
		const seenGroups = new Set<TaskPeriod>();

		for (const node of this.initiativeNodes) {
			node.element.remove();
			node.store.dispose();
		}

		this.initiativeNodes = [];

		if (this.grouping === 'initiative') {
			this.fillInitiativeOrder(tasks, now, order, seenRows);
		} else {
			this.fillDateOrder(tasks, now, order, seenRows, seenGroups);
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
		this.renderEmpty(empty, order.length);
	}

	private fillDateOrder(tasks: readonly ITask[], now: number, order: HTMLElement[], seenRows: Set<string>, seenGroups: Set<TaskPeriod>): void {
		const groups = groupByPeriod(tasks, now, this.filter.sort === 'created' ? task => task.createdAt : task => task.updatedAt);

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
				this.updateRow(row, now, false);
				order.push(row.element);
			}
		}
	}

	private fillInitiativeOrder(tasks: readonly ITask[], now: number, order: HTMLElement[], seenRows: Set<string>): void {
		const filtered = !!this.filter.search || !!this.filter.appKey || this.filter.state !== 'all';
		const grouped = groupTaskListByInitiative(tasks, this.tasksService.tasks, this.initiativesService.list(), !filtered);

		if (grouped.initiatives.length) {
			order.push(this.createSectionLabel(localize('actionPlatform.taskList.initiatives', "Initiatives"), grouped.initiatives.length));
		}

		for (const group of grouped.initiatives) {
			const collapsed = this.collapsedInitiatives.has(group.initiative.id);

			order.push(this.createInitiativeRow(group, collapsed));

			for (const task of group.tasks) {
				const row = this.rows.get(task.id) ?? this.createRow(task);

				seenRows.add(task.id);
				row.task = task;
				row.element.hidden = collapsed;
				this.updateRow(row, now, true);
				order.push(row.element);
			}
		}

		if (grouped.standalone.length) {
			order.push(this.createSectionLabel(localize('actionPlatform.taskList.noInitiative', "No Initiative"), grouped.standalone.length));
		}

		for (const task of grouped.standalone) {
			const row = this.rows.get(task.id) ?? this.createRow(task);

			seenRows.add(task.id);
			row.task = task;
			row.element.hidden = false;
			this.updateRow(row, now, false);
			order.push(row.element);
		}
	}

	private createSectionLabel(label: string, count: number): HTMLElement {
		const element = $('.ap-tl-group.ap-tl-static');
		const store = new DisposableStore();

		append(element, $('span.ap-tl-group-label')).textContent = label;
		append(element, $('span.ap-tl-group-count')).textContent = String(count);
		this.initiativeNodes.push({ element, store });

		return element;
	}

	private createInitiativeRow(group: IInitiativeListGroup, collapsed: boolean): HTMLElement {
		const id = group.initiative.id;
		const store = new DisposableStore();
		const element = $('.ap-tl-init.ap-tl-nav');
		const head = append(element, $('.ap-tl-init-head'));
		const chevron = append(head, $(`span.ap-tl-chevron${ThemeIcon.asCSSSelector(collapsed ? Codicon.chevronRight : Codicon.chevronDown)}`));

		append(head, $('span.ap-ini-diamond'));

		const name = append(head, $('span.ap-tl-init-name'));
		const progress = append(element, $('.ap-tl-init-progress'));
		const label = localize('actionPlatform.taskList.initiativeLabel', "{0}, {1} tasks, {2}% done", group.initiative.name, group.tasks.length, group.progress);

		element.tabIndex = -1;
		element.dataset.initiativeId = id;
		element.setAttribute('role', 'option');
		element.setAttribute('aria-expanded', String(!collapsed));
		element.setAttribute('aria-label', label);
		name.textContent = group.initiative.name;
		append(head, $('span.ap-tl-init-count')).textContent = group.tasks.length === 1 ? localize('actionPlatform.taskList.oneTask', "1 task") : localize('actionPlatform.taskList.manyTasks', "{0} tasks", group.tasks.length);
		renderProgressBar(progress, group.progress);
		append(progress, $('span.ap-tl-init-percent')).textContent = `${group.progress}%`;
		store.add(this.hoverService.setupDelayedHover(name, { content: group.initiative.name }));
		store.add(addDisposableListener(chevron, EventType.CLICK, e => {
			e.stopPropagation();
			this.toggleInitiative(id);
		}));
		store.add(addDisposableListener(element, EventType.CLICK, () => this.openInitiative(id)));
		this.initiativeNodes.push({ element, store });

		return element;
	}

	private toggleInitiative(id: string, collapse?: boolean): void {
		if (collapse ?? !this.collapsedInitiatives.has(id)) {
			this.collapsedInitiatives.add(id);
		} else {
			this.collapsedInitiatives.delete(id);
		}

		this.refresh();
		this.navigable().find(element => element.dataset.initiativeId === id)?.focus();
	}

	private async openInitiative(id: string): Promise<void> {
		this.selectedInitiative = id;
		this.selectedTask = undefined;
		this.updateSelection();
		await this.run(() => this.commandService.executeCommand(ActionPlatformTaskCommands.OpenInitiative, id));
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

	private updateRow(row: ITaskRow, now: number, nested: boolean): void {
		const task = row.task;
		const { icon, tone } = stateIcon(task.state);
		const time = this.filter.sort === 'created' ? task.createdAt : task.updatedAt;
		const apps = appSummary(task.apps.map(app => app.appName)) || localize('actionPlatform.taskList.noApps', "No apps");

		row.icon.className = `ap-tl-status ${tone} ${ThemeIcon.asClassName(icon)}`;
		row.icon.title = stateLabel(task.state);
		row.title.textContent = task.title;
		row.element.classList.toggle('ap-tl-nested', nested);
		clearNode(row.apps);

		if (nested) {
			for (const name of new Set(task.apps.map(app => app.appName))) {
				append(row.apps, $('span.ap-tl-chip')).textContent = name;
			}
		} else {
			row.apps.textContent = apps;
		}

		row.time.textContent = ageLabel(relativeAge(time, now));
		row.element.setAttribute('aria-label', localize('actionPlatform.taskList.rowLabel', "{0}, {1}, {2}", task.title, stateLabel(task.state), apps));
	}

	private navigable(): HTMLElement[] {
		return this.order.filter(element => !element.hidden && element.classList.contains('ap-tl-nav'));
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
		const initiativeId = current.dataset.initiativeId;
		let next: HTMLElement | undefined;

		if (initiativeId && (event.keyCode === KeyCode.Enter || event.keyCode === KeyCode.Space)) {
			event.preventDefault();
			this.openInitiative(initiativeId);

			return;
		}

		if (initiativeId && (event.keyCode === KeyCode.LeftArrow || event.keyCode === KeyCode.RightArrow)) {
			event.preventDefault();
			this.toggleInitiative(initiativeId, event.keyCode === KeyCode.LeftArrow);

			return;
		}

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
		this.updateFilterChrome();
		this.renderIssues();

		const results = await Promise.all(apps.map(async app => [app.key, await this.appIssues.list(app, CancellationToken.None)] as const));

		if (request !== this.issuesRequest) {
			return;
		}

		this.issuesByApp = new Map(results);
		this.issuesLoading = false;
		this.updateFilterChrome();
		this.renderIssues();
	}

	private renderIssues(): void {
		const host = this.issuesHost;

		if (!host || this.tab !== 'issues') {
			return;
		}

		const store = new DisposableStore();
		const focused = getActiveElement();
		const focusKey = isHTMLElement(focused) && host.contains(focused) ? focused.dataset.navKey : undefined;
		const scrollTop = host.scrollTop;

		this.issuesStore.value = store;
		this.issueGroups.clear();
		clearNode(host);
		host.setAttribute('role', 'tree');
		host.setAttribute('aria-label', localize('actionPlatform.issues.label', "Issues"));

		if (this.issuesLoading) {
			append(host, $('.ap-tl-muted.ap-tl-issues-status')).textContent = localize('actionPlatform.issues.loading', "Loading issues...");
		}

		const apps = this.workspaces.apps().filter(app => !this.filter.appKey || app.key === this.filter.appKey);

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

			const issues = result.issues.filter(issue => issueMatches(issue, this.filter.search));

			total += issues.length;

			if (!issues.length && !result.error) {
				continue;
			}

			this.renderIssueGroup(host, store, app, issues, result.error);
		}

		if (!total && !this.issuesLoading && ![...this.issuesByApp.values()].some(result => result.error)) {
			append(host, $('.ap-tl-empty')).textContent = localize('actionPlatform.issues.none', "No open issues in your cloned apps.");
		}

		host.scrollTop = scrollTop;
		this.updateIssueSelection();

		const target = this.navigableIssues().find(element => element.dataset.navKey === focusKey);

		if (target) {
			target.focus();
		} else {
			this.setRoving(this.navigableIssues()[0]);
		}
	}

	private renderIssueGroup(host: HTMLElement, store: DisposableStore, app: IWorkspaceApp, issues: readonly IAppIssue[], error: string | undefined): void {
		const header = append(host, $('button.ap-tl-group.ap-tl-issue-group')) as HTMLButtonElement;
		const chevron = append(header, $('span.ap-tl-chevron'));
		const body = append(host, $('.ap-tl-issue-body'));
		const group: IIssueGroup = { app, issues, error, header, chevron, body, rows: store.add(new MutableDisposable<DisposableStore>()), items: [] };

		header.type = 'button';
		header.tabIndex = -1;
		header.dataset.nav = 'group';
		header.dataset.navKey = `g:${app.key}`;
		header.dataset.groupKey = app.key;
		header.setAttribute('role', 'treeitem');
		header.setAttribute('aria-level', '1');
		body.setAttribute('role', 'group');
		append(header, $('span.ap-tl-group-label')).textContent = app.app.name;
		append(header, $('span.ap-tl-group-count')).textContent = localize('actionPlatform.issues.count', "({0})", issues.length);
		store.add(addDisposableListener(header, EventType.CLICK, () => this.toggleIssueGroup(group)));
		this.issueGroups.set(app.key, group);
		this.fillIssueGroup(group, false);
	}

	private toggleIssueGroup(group: IIssueGroup): void {
		const key = group.app.key;

		if (this.collapsedIssueGroups.has(key)) {
			this.collapsedIssueGroups.delete(key);
		} else {
			this.collapsedIssueGroups.add(key);
		}

		this.storageService.store(ISSUE_GROUPS_COLLAPSED_KEY, JSON.stringify([...this.collapsedIssueGroups]), StorageScope.WORKSPACE, StorageTarget.USER);
		this.fillIssueGroup(group, true);
	}

	private fillIssueGroup(group: IIssueGroup, animate: boolean): void {
		const { app, header, chevron, body } = group;
		const collapsed = this.collapsedIssueGroups.has(app.key);
		const rows = new DisposableStore();

		group.rows.value = rows;
		header.setAttribute('aria-expanded', String(!collapsed));
		chevron.className = `ap-tl-chevron ${ThemeIcon.asClassName(collapsed ? Codicon.chevronRight : Codicon.chevronDown)}`;
		clearNode(body);
		group.items = [];
		body.hidden = collapsed;

		if (collapsed) {
			return;
		}

		body.classList.toggle('ap-tl-reveal', animate);

		if (group.error) {
			append(body, $('.ap-tl-muted.ap-tl-error')).textContent = group.error;
		}

		const shown = this.issuesShown.get(app.key) ?? ISSUE_PAGE_SIZE;
		const { visible, hidden } = pageIssues(group.issues, shown);

		for (const issue of visible) {
			group.items.push(this.renderIssue(body, rows, app, issue));
		}

		if (hidden > 0) {
			const more = append(body, $('button.ap-tl-show-more')) as HTMLButtonElement;

			more.type = 'button';
			more.tabIndex = -1;
			more.dataset.nav = 'more';
			more.dataset.navKey = `m:${app.key}`;
			more.dataset.groupKey = app.key;
			more.setAttribute('role', 'treeitem');
			more.setAttribute('aria-level', '2');
			more.textContent = localize('actionPlatform.issues.showMore', "Show More ({0})", hidden);
			group.items.push(more);
			rows.add(addDisposableListener(more, EventType.CLICK, () => this.showMoreIssues(group)));
		}

		this.updateIssueSelection();
	}

	private showMoreIssues(group: IIssueGroup): void {
		const shown = this.issuesShown.get(group.app.key) ?? ISSUE_PAGE_SIZE;

		this.issuesShown.set(group.app.key, shown + ISSUE_PAGE_SIZE);
		this.fillIssueGroup(group, false);
		group.items[shown]?.focus();
	}

	private renderIssue(container: HTMLElement, store: DisposableStore, app: IWorkspaceApp, issue: IAppIssue): HTMLElement {
		const key = `${app.key}#${issue.number}`;
		const row = append(container, $('.ap-tl-row.ap-tl-issue'));
		const closed = issue.state === 'closed';
		const icon = append(row, $(`span.ap-tl-issue-icon.${closed ? 'closed' : 'open'}${ThemeIcon.asCSSSelector(closed ? Codicon.issueClosed : Codicon.issueOpened)}`));
		const text = append(row, $('.ap-tl-text'));
		const title = append(text, $('.ap-tl-issue-title'));
		const more = append(row, $(`button.ap-tl-icon-button.ap-tl-more${ThemeIcon.asCSSSelector(Codicon.ellipsis)}`)) as HTMLButtonElement;
		const fullTitle = `#${issue.number} ${issue.title}`;

		icon.setAttribute('aria-hidden', 'true');
		row.tabIndex = -1;
		row.dataset.nav = 'issue';
		row.dataset.navKey = key;
		row.dataset.groupKey = app.key;
		row.dataset.issueUrl = issue.url.trim().toLowerCase();
		row.setAttribute('role', 'treeitem');
		row.setAttribute('aria-level', '2');
		row.setAttribute('aria-label', localize('actionPlatform.issues.rowLabel', "{0}, {1}", fullTitle, closed ? localize('actionPlatform.issues.closed', "Closed") : localize('actionPlatform.issues.open', "Open")));
		append(title, $('span.ap-tl-issue-number')).textContent = `#${issue.number}`;
		append(title, $('strong')).textContent = ` ${issue.title}`;

		if (issue.labels.length) {
			append(text, $('.ap-tl-apps')).textContent = issue.labels.join(', ');
		}

		if (issue.updatedAt) {
			const updated = Date.parse(issue.updatedAt);

			if (!Number.isNaN(updated)) {
				append(row, $('span.ap-tl-time')).textContent = ageLabel(relativeAge(updated, Date.now()));
			}
		}

		more.type = 'button';
		more.tabIndex = -1;
		more.setAttribute('aria-label', localize('actionPlatform.issues.actions', "Issue Actions"));
		store.add(this.hoverService.setupDelayedHover(title, { content: fullTitle }));
		store.add(addDisposableListener(row, EventType.CLICK, () => this.startFromIssue(app, issue)));
		store.add(addDisposableListener(row, EventType.CONTEXT_MENU, e => {
			e.preventDefault();
			this.showIssueMenu(app, issue, { x: e.clientX, y: e.clientY });
		}));
		store.add(addDisposableListener(more, EventType.CLICK, e => {
			e.stopPropagation();
			this.showIssueMenu(app, issue, more);
		}));
		this.issueActions.set(row, {
			start: () => this.startFromIssue(app, issue),
			menu: anchor => this.showIssueMenu(app, issue, anchor),
		});

		return row;
	}

	private async startFromIssue(app: IWorkspaceApp, issue: IAppIssue): Promise<void> {
		this.selectedIssueUrl = issue.url.trim().toLowerCase();
		this.updateIssueSelection();
		await this.run(() => this.commandService.executeCommand(ActionPlatformTaskCommands.NewTask, { appKey: app.key, description: issue.body, issue: { number: issue.number, url: issue.url, title: issue.title } }));
		this.syncWithEditor();
	}

	private showIssueMenu(app: IWorkspaceApp, issue: IAppIssue, anchor: HTMLElement | { x: number; y: number }): void {
		const actions: IAction[] = [
			toAction({ id: 'actionPlatform.issues.openInBrowser', label: localize('actionPlatform.issues.openInBrowser', "Open Issue in Browser"), run: () => this.openerService.open(URI.parse(issue.url), { openExternal: true }) }),
			toAction({ id: 'actionPlatform.issues.copyUrl', label: localize('actionPlatform.issues.copyUrl', "Copy Issue URL"), run: () => this.clipboardService.writeText(issue.url) }),
			toAction({ id: 'actionPlatform.issues.startTask', label: localize('actionPlatform.issues.startTask', "Start Task"), run: () => this.startFromIssue(app, issue) }),
		];

		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
		});
	}

	private updateIssueSelection(): void {
		for (const row of this.navigableIssues()) {
			if (row.dataset.nav !== 'issue') {
				continue;
			}

			const selected = !!this.selectedIssueUrl && row.dataset.issueUrl === this.selectedIssueUrl;

			row.classList.toggle('selected', selected);
			row.setAttribute('aria-selected', String(selected));
		}
	}

	private navigableIssues(): HTMLElement[] {
		return [...this.issueGroups.values()].flatMap(group => [group.header, ...group.items]);
	}

	private setRoving(target: HTMLElement | undefined): void {
		for (const element of this.navigableIssues()) {
			element.tabIndex = element === target ? 0 : -1;
		}
	}

	private onIssuesKey(e: KeyboardEvent): void {
		const host = this.issuesHost;
		const active = getActiveElement();

		if (!host || !isHTMLElement(active) || !active.dataset.nav || active.matches('.ap-tl-more')) {
			return;
		}

		const event = new StandardKeyboardEvent(e);
		const items = this.navigableIssues();
		const index = items.indexOf(active);
		const group = active.dataset.groupKey ? this.issueGroups.get(active.dataset.groupKey) : undefined;
		const isGroup = active.dataset.nav === 'group';
		const collapsed = !!group && this.collapsedIssueGroups.has(group.app.key);
		let next: HTMLElement | undefined;

		switch (event.keyCode) {
			case KeyCode.DownArrow:
				next = items[Math.min(items.length - 1, index + 1)];
				break;
			case KeyCode.UpArrow:
				next = items[Math.max(0, index - 1)];
				break;
			case KeyCode.Home:
				next = items[0];
				break;
			case KeyCode.End:
				next = items[items.length - 1];
				break;
			case KeyCode.RightArrow:
				if (isGroup && group && collapsed) {
					this.toggleIssueGroup(group);
				} else if (isGroup) {
					next = items[index + 1]?.dataset.groupKey === group?.app.key ? items[index + 1] : undefined;
				}

				break;
			case KeyCode.LeftArrow:
				if (isGroup && group && !collapsed) {
					this.toggleIssueGroup(group);
				} else if (!isGroup) {
					next = group?.header;
				}

				break;
			case KeyCode.Enter:
			case KeyCode.Space:
				if (isGroup && group) {
					this.toggleIssueGroup(group);
				} else {
					active.click();
				}

				break;
			case KeyCode.ContextMenu:
				this.issueActions.get(active)?.menu(active);
				break;
			default:
				if (event.shiftKey && event.keyCode === KeyCode.F10) {
					this.issueActions.get(active)?.menu(active);
					break;
				}

				return;
		}

		event.preventDefault();

		if (next) {
			next.focus();
		}
	}

	override dispose(): void {
		for (const row of this.rows.values()) {
			row.store.dispose();
		}

		for (const header of this.headers.values()) {
			header.store.dispose();
		}

		for (const node of this.initiativeNodes) {
			node.store.dispose();
		}

		this.initiativeNodes = [];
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
