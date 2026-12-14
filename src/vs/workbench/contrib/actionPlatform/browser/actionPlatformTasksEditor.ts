/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTasks.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { TreeView, TreeViewPane } from '../../../browser/parts/views/treeView.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import {
	Extensions as ViewExtensions,
	ITreeItem,
	ITreeViewDataProvider,
	ITreeViewDescriptor,
	IViewContainersRegistry,
	IViewsRegistry,
	TreeItemCollapsibleState,
	ViewContainerLocation,
} from '../../../common/views.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import {
	bulkTargets,
	canRunAction,
	draftLane,
	filterCounts,
	groupTasks,
	ITask,
	laneUsage,
	readyToSend,
	sortTasks,
	TASK_FILTERS,
	TaskAction,
	TaskFilter,
	TaskGroupBy,
	TaskSort,
	TaskState,
} from '../common/actionPlatformTasks.js';
import { IActionPlatformDocuments } from './actionPlatformDocuments.js';
import { ACTION_PLATFORM_QUICK_SETUP_COMMAND, IActionPlatformAgentDetection, isQuickSetupDone } from './actionPlatformQuickSetup.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

export const enum ActionPlatformTaskCommands {
	OpenTasks = 'actionPlatform.openTasks',
	NewTask = 'actionPlatform.newTask',
	Send = 'actionPlatform.tasks.send',
	Stop = 'actionPlatform.tasks.stop',
	Retry = 'actionPlatform.tasks.retry',
	Open = 'actionPlatform.tasks.open',
}

const TASKS_VIEW_CONTAINER_ID = 'workbench.view.actionPlatformTasks';
const TASKS_VIEW_ID = 'workbench.view.actionPlatformTasks.list';

const tasksIcon = registerIcon('action-platform-tasks-icon', Codicon.tasklist, localize('actionPlatform.tasksIcon', "Icon of the Action Platform Tasks view and editor."));

export function stateLabel(state: TaskState | 'all'): string {
	switch (state) {
		case 'all': return localize('actionPlatform.tasks.all', "All tasks");
		case TaskState.Draft: return localize('actionPlatform.tasks.draft', "Draft");
		case TaskState.Running: return localize('actionPlatform.tasks.running', "Running");
		case TaskState.Waiting: return localize('actionPlatform.tasks.waiting', "Waiting for you");
		case TaskState.ReadyForReview: return localize('actionPlatform.tasks.ready', "Ready for review");
		case TaskState.Blocked: return localize('actionPlatform.tasks.blocked', "Blocked");
		case TaskState.Failed: return localize('actionPlatform.tasks.failed', "Failed");
		case TaskState.Done: return localize('actionPlatform.tasks.done', "Done");
		case TaskState.Archived: return localize('actionPlatform.tasks.archived', "Archived");
	}
}

function stateClass(state: TaskState): string {
	switch (state) {
		case TaskState.Running: return 'running';
		case TaskState.Waiting: return 'waiting';
		case TaskState.ReadyForReview:
		case TaskState.Done: return 'review';
		case TaskState.Blocked: return 'blocked';
		case TaskState.Failed: return 'failed';
		default: return 'idle';
	}
}

export class ActionPlatformTasksInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformTasks';

	readonly resource = undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformTasksInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof ActionPlatformTasksInput;
	}

	override getName(): string {
		return localize('actionPlatform.tasksEditorName', "Tasks");
	}

	override getIcon(): ThemeIcon {
		return tasksIcon;
	}
}

interface IDraftForm {
	editing?: string;
	description: string;
	title: string;
	apps: Set<string>;
}

export class ActionPlatformTasksEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformTasks';

	private root: HTMLElement | undefined;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private filter: TaskFilter = 'all';
	private search = '';
	private sort: TaskSort = 'updated';
	private groupBy: TaskGroupBy = 'none';
	private readonly selected = new Set<string>();
	private form: IDraftForm | undefined;
	private signedIn = false;
	private readonly focusTargets = new Map<string, HTMLElement>();

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super(ActionPlatformTasksEditor.ID, group, telemetryService, themeService, storage);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks'));
		this._register(this.tasksService.onDidChangeTasks(() => this.render()));
		this._register(this.workspaces.onDidChange(() => this.render()));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this.tasksService.ready.then(() => this.render());
		this.detection.detect();
		this.loadSession();
	}

	override async setInput(input: ActionPlatformTasksInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.render();
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
		}
	}

	override focus(): void {
		super.focus();
		(this.focusTargets.get('description') ?? this.focusTargets.get('search'))?.focus();
	}

	showNewTask(): void {
		this.form = { description: '', title: '', apps: new Set(this.currentApps().map(app => app.key)) };
		this.render();
		this.focusTargets.get('description')?.focus();
	}

	private async loadSession(): Promise<void> {
		this.signedIn = !!await this.platform.session();
		this.render();
	}

	private currentApps(): IWorkspaceApp[] {
		const apps: IWorkspaceApp[] = [];

		for (const folder of this.contextService.getWorkspace().folders) {
			const app = this.workspaces.findByFolder(folder.uri);

			if (app) {
				apps.push(app);
			}
		}

		return apps;
	}

	private render(): void {
		if (!this.root) {
			return;
		}

		const focused = getActiveElement();
		const focusId = isHTMLElement(focused) && this.root.contains(focused) ? focused.dataset.focus : undefined;
		const store = new DisposableStore();

		this.renderStore.value = store;
		this.focusTargets.clear();
		clearNode(this.root);

		const page = append(this.root, $('.ap-t-page'));
		const tasks = this.tasksService.tasks;

		this.renderHeader(page, tasks, store);

		if (this.form) {
			this.renderForm(page, store);
		}

		this.renderReadyCards(page, tasks, store);
		this.renderChips(page, tasks, store);
		this.renderToolbar(page, store);
		this.renderBulk(page, store);
		this.renderTable(page, store);

		if (focusId) {
			this.focusTargets.get(focusId)?.focus();
		}
	}

	private button(container: HTMLElement, classes: string, label: string, store: DisposableStore, run: () => unknown, focusId?: string): HTMLButtonElement {
		const button = append(container, $(`button${classes}`)) as HTMLButtonElement;

		button.textContent = label;
		store.add(addDisposableListener(button, EventType.CLICK, e => {
			e.stopPropagation();
			run();
		}));

		if (focusId) {
			button.dataset.focus = focusId;
			this.focusTargets.set(focusId, button);
		}

		return button;
	}

	private renderHeader(page: HTMLElement, tasks: readonly ITask[], store: DisposableStore): void {
		const header = append(page, $('.ap-t-header'));
		const active = tasks.filter(task => task.state === TaskState.Running || task.state === TaskState.Waiting).length;
		const waiting = tasks.filter(task => task.state === TaskState.Waiting).length;

		append(header, $('h1')).textContent = localize('actionPlatform.tasks.title', "Tasks");
		append(header, $('span.ap-t-muted')).textContent = localize('actionPlatform.tasks.summary', "{0} tasks · {1} running · {2} waiting for you", tasks.filter(task => !task.archived).length, active, waiting);

		const search = append(header, $('input.ap-t-input.ap-t-end')) as HTMLInputElement;

		search.placeholder = localize('actionPlatform.tasks.search', "Search tasks");
		search.setAttribute('aria-label', search.placeholder);
		search.value = this.search;
		search.dataset.focus = 'search';
		this.focusTargets.set('search', search);
		store.add(addDisposableListener(search, EventType.INPUT, () => {
			this.search = search.value;
			this.render();
		}));
		this.button(header, '.ap-t-btn.primary', localize('actionPlatform.tasks.new', "New Task"), store, () => this.showNewTask(), 'new');
	}

	private renderForm(page: HTMLElement, store: DisposableStore): void {
		const form = this.form!;
		const card = append(page, $('.ap-t-card'));

		append(card, $('h2')).textContent = form.editing ? localize('actionPlatform.tasks.editDraft', "Edit {0}", form.editing) : localize('actionPlatform.tasks.newTitle', "New task");
		append(card, $('div.ap-t-muted')).textContent = localize('actionPlatform.tasks.formHint', "Describe the outcome. Nothing is created until you approve the draft.");

		const descriptionRow = append(card, $('.ap-t-form-row'));
		const descriptionLabel = append(descriptionRow, $('label')) as HTMLLabelElement;
		const description = append(descriptionRow, $('textarea')) as HTMLTextAreaElement;

		descriptionLabel.textContent = localize('actionPlatform.tasks.description', "Description");
		description.id = 'ap-task-description';
		descriptionLabel.htmlFor = description.id;
		description.required = true;
		description.value = form.description;
		description.dataset.focus = 'description';
		this.focusTargets.set('description', description);
		store.add(addDisposableListener(description, EventType.INPUT, () => form.description = description.value));

		const titleRow = append(card, $('.ap-t-form-row'));
		const titleLabel = append(titleRow, $('label')) as HTMLLabelElement;
		const title = append(titleRow, $('input.ap-t-input')) as HTMLInputElement;

		titleLabel.textContent = localize('actionPlatform.tasks.titleOptional', "Title (optional, generated when empty)");
		title.id = 'ap-task-title';
		titleLabel.htmlFor = title.id;
		title.style.width = '100%';
		title.value = form.title;
		store.add(addDisposableListener(title, EventType.INPUT, () => form.title = title.value));

		const appsRow = append(card, $('.ap-t-form-row'));

		append(appsRow, $('label')).textContent = localize('actionPlatform.tasks.apps', "Apps");

		const cloned = this.workspaces.apps().filter(app => this.workspaces.isCloned(app));

		if (!cloned.length) {
			append(appsRow, $('div.ap-t-muted')).textContent = localize('actionPlatform.tasks.noApps', "Clone an app from the Workspaces page first.");
		}

		for (const app of cloned) {
			const line = append(appsRow, $('div'));
			const box = append(line, $('input')) as HTMLInputElement;

			box.type = 'checkbox';
			box.id = `ap-task-app-${app.key}`;
			box.checked = form.apps.has(app.key);
			store.add(addDisposableListener(box, EventType.CHANGE, () => box.checked ? form.apps.add(app.key) : form.apps.delete(app.key)));

			const label = append(line, $('label')) as HTMLLabelElement;

			label.htmlFor = box.id;
			label.style.display = 'inline';
			label.textContent = ` ${app.project.name} / ${app.app.name}`;
		}

		const provider = this.detection.defaults().provider;

		append(card, $('div.ap-t-muted')).textContent = provider
			? localize('actionPlatform.tasks.agentDefault', "Agent: {0}. Change it in Quick Setup defaults.", provider)
			: localize('actionPlatform.tasks.noAgent', "No agent CLI detected yet. Run Quick Setup.");

		const actions = append(card, $('.ap-t-actions'));

		actions.style.marginTop = '10px';
		this.button(actions, '.ap-t-btn.primary', form.editing ? localize('actionPlatform.tasks.save', "Save Draft") : localize('actionPlatform.tasks.createDraft', "Create as Draft"), store, () => this.saveForm());
		this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.cancel', "Cancel"), store, () => {
			this.form = undefined;
			this.render();
		});
	}

	private async saveForm(): Promise<void> {
		const form = this.form;

		if (!form || !form.description.trim()) {
			this.notificationService.info(localize('actionPlatform.tasks.descriptionRequired', "Describe the outcome first."));

			return;
		}

		const apps = this.workspaces.apps().filter(app => form.apps.has(app.key));
		const defaults = this.detection.defaults();
		const provider = defaults.provider ?? 'claude';
		const lanes = apps.map(app => draftLane({ appId: app.app.id, appName: app.app.name, appKey: app.key }, provider, defaults.models[provider]));

		try {
			if (form.editing) {
				await this.tasksService.update(form.editing, task => ({ ...task, description: form.description.trim(), title: form.title.trim() || task.title, apps: lanes }));
			} else {
				const session = await this.platform.session();

				await this.tasksService.create({
					description: form.description,
					title: form.title,
					organizationId: apps[0]?.organization.id ?? '',
					projectId: apps[0]?.project.id ?? '',
					apps: lanes,
					createdBy: session?.account.label ?? 'local',
					defaults
				});
			}

			this.form = undefined;
			this.render();
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private renderReadyCards(page: HTMLElement, tasks: readonly ITask[], store: DisposableStore): void {
		for (const task of tasks.filter(entry => entry.state === TaskState.Draft && !entry.archived && entry.apps.length).slice(0, 3)) {
			const card = append(page, $('.ap-t-card.info'));
			const summary = readyToSend(task);

			append(card, $('h2')).textContent = localize('actionPlatform.tasks.readyToSend', "Ready to send: {0}", task.title);
			append(card, $('div')).textContent = localize('actionPlatform.tasks.creates', "Creates {0} issue, {1} worktrees, {2} branches, {3} agents. Nothing is pushed until the tests pass.", summary.issues, summary.worktrees, summary.branches, summary.agents);

			const actions = append(card, $('.ap-t-actions'));

			actions.style.marginTop = '8px';

			const send = this.button(actions, '.ap-t-btn.primary', localize('actionPlatform.tasks.send', "Approve and Send"), store, () => this.commandService.executeCommand(ActionPlatformTaskCommands.Send, [task.id]));

			send.disabled = !this.signedIn;
			send.title = this.signedIn ? '' : localize('actionPlatform.tasks.signInToSend', "Sign in to send tasks.");
			this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.edit', "Edit"), store, () => {
				this.form = { editing: task.id, description: task.description, title: task.title, apps: new Set(task.apps.map(app => app.appKey ?? '')) };
				this.render();
			});
		}
	}

	private renderChips(page: HTMLElement, tasks: readonly ITask[], store: DisposableStore): void {
		const chips = append(page, $('.ap-t-chips'));
		const counts = filterCounts(tasks, this.search);

		chips.setAttribute('role', 'toolbar');
		chips.setAttribute('aria-label', localize('actionPlatform.tasks.filters', "Filters"));

		for (const filter of TASK_FILTERS) {
			const chip = this.button(chips, '.ap-t-chip', `${stateLabel(filter)} ${counts[filter]}`, store, () => {
				this.filter = filter;
				this.render();
			}, `chip:${filter}`);

			chip.setAttribute('aria-pressed', String(this.filter === filter));
		}
	}

	private renderToolbar(page: HTMLElement, store: DisposableStore): void {
		const toolbar = append(page, $('.ap-t-toolbar'));
		const select = <T extends string>(label: string, value: T, options: readonly [T, string][], change: (value: T) => void) => {
			append(toolbar, $('span.ap-t-muted')).textContent = label;

			const element = append(toolbar, $('select')) as HTMLSelectElement;

			element.setAttribute('aria-label', label);

			for (const [key, text] of options) {
				const option = append(element, $('option')) as HTMLOptionElement;

				option.value = key;
				option.textContent = text;
				option.selected = key === value;
			}

			store.add(addDisposableListener(element, EventType.CHANGE, () => change(element.value as T)));
		};

		select<TaskSort>(localize('actionPlatform.tasks.sort', "Sort"), this.sort, [
			['updated', localize('actionPlatform.tasks.sortUpdated', "Recently updated")],
			['created', localize('actionPlatform.tasks.sortCreated', "Created")],
			['status', localize('actionPlatform.tasks.sortStatus', "Status")],
		], value => {
			this.sort = value;
			this.render();
		});
		select<TaskGroupBy>(localize('actionPlatform.tasks.groupBy', "Group by"), this.groupBy, [
			['none', localize('actionPlatform.tasks.groupNone', "None")],
			['status', localize('actionPlatform.tasks.groupStatus', "Status")],
			['app', localize('actionPlatform.tasks.groupApp', "App")],
			['agent', localize('actionPlatform.tasks.groupAgent', "Agent")],
		], value => {
			this.groupBy = value;
			this.render();
		});

		if (!isQuickSetupDone(this.storage)) {
			this.button(toolbar, '.ap-t-btn.ap-t-end', localize('actionPlatform.tasks.quickSetup', "Quick Setup"), store, () => this.commandService.executeCommand(ACTION_PLATFORM_QUICK_SETUP_COMMAND));
		}
	}

	private visibleTasks(): ITask[] {
		return sortTasks(this.tasksService.list({ filter: this.filter, search: this.search }), this.sort);
	}

	private renderBulk(page: HTMLElement, store: DisposableStore): void {
		const selected = this.tasksService.tasks.filter(task => this.selected.has(task.id));

		if (!selected.length) {
			return;
		}

		const bar = append(page, $('.ap-t-bulk'));

		bar.setAttribute('role', 'status');
		bar.setAttribute('aria-live', 'polite');
		append(bar, $('span')).textContent = localize('actionPlatform.tasks.selected', "{0} selected", selected.length);

		const send = this.button(bar, '.ap-t-btn.primary', localize('actionPlatform.tasks.bulkSend', "Approve and Send"), store, () => this.bulk(TaskAction.Send, selected));

		send.disabled = !this.signedIn || !bulkTargets(selected, TaskAction.Send).length;
		this.button(bar, '.ap-t-btn', localize('actionPlatform.tasks.bulkStop', "Stop"), store, () => this.bulk(TaskAction.Stop, selected)).disabled = !bulkTargets(selected, TaskAction.Stop).length;
		this.button(bar, '.ap-t-btn', localize('actionPlatform.tasks.bulkArchive', "Archive"), store, () => this.bulk(TaskAction.Archive, selected)).disabled = !bulkTargets(selected, TaskAction.Archive).length;
		this.button(bar, '.ap-t-btn.ap-t-end', localize('actionPlatform.tasks.clearSelection', "Clear Selection"), store, () => {
			this.selected.clear();
			this.render();
		});
	}

	private async bulk(action: TaskAction, selected: readonly ITask[]): Promise<void> {
		const targets = bulkTargets(selected, action);

		if (!targets.length) {
			return;
		}

		const messages: Partial<Record<TaskAction, string>> = {
			[TaskAction.Send]: localize('actionPlatform.tasks.confirmSend', "Approve and send {0} tasks? Each creates an issue, branches, worktrees and agents.", targets.length),
			[TaskAction.Stop]: localize('actionPlatform.tasks.confirmStop', "Stop {0} tasks? Agents are stopped; worktrees and branches are kept.", targets.length),
			[TaskAction.Archive]: localize('actionPlatform.tasks.confirmArchive', "Archive {0} tasks? Worktrees and branches are kept.", targets.length),
		};
		const { confirmed } = await this.dialogService.confirm({ message: messages[action] ?? '', primaryButton: localize('actionPlatform.tasks.confirm', "Continue") });

		if (!confirmed) {
			return;
		}

		await this.runAction(action, targets.map(task => task.id));
		this.selected.clear();
		this.render();
	}

	private async runAction(action: TaskAction, ids: string[]): Promise<void> {
		try {
			switch (action) {
				case TaskAction.Open:
					await this.commandService.executeCommand(ActionPlatformTaskCommands.Open, ids[0]);
					break;
				case TaskAction.Send:
					await this.commandService.executeCommand(ActionPlatformTaskCommands.Send, ids);
					break;
				case TaskAction.Stop:
					await this.commandService.executeCommand(ActionPlatformTaskCommands.Stop, ids);
					break;
				case TaskAction.Retry:
					await this.commandService.executeCommand(ActionPlatformTaskCommands.Retry, ids);
					break;
				case TaskAction.Archive:
					await this.tasksService.archive(ids);
					break;
			}
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private renderTable(page: HTMLElement, store: DisposableStore): void {
		const tasks = this.visibleTasks();

		if (!tasks.length) {
			const empty = append(page, $('.ap-t-empty'));

			append(empty, $('div')).textContent = this.tasksService.tasks.length
				? localize('actionPlatform.tasks.emptyFilter', "No tasks match these filters. Try another status or clear the search.")
				: localize('actionPlatform.tasks.empty', "No tasks yet. Describe an outcome with New Task.");

			if (this.tasksService.tasks.length) {
				this.button(append(empty, $('div')), '.ap-t-btn', localize('actionPlatform.tasks.clearFilters', "Clear Filters"), store, () => {
					this.filter = 'all';
					this.search = '';
					this.render();
				});
			}

			return;
		}

		const table = append(page, $('table'));

		table.setAttribute('role', 'grid');
		table.setAttribute('aria-label', localize('actionPlatform.tasks.tableLabel', "Tasks"));

		const head = append(append(table, $('thead')), $('tr'));
		const headers = ['', localize('actionPlatform.tasks.colStatus', "Status"), localize('actionPlatform.tasks.colTask', "Task"), localize('actionPlatform.tasks.colApps', "Apps"), localize('actionPlatform.tasks.colAgent', "Agent"), localize('actionPlatform.tasks.colStage', "Stage"), localize('actionPlatform.tasks.colIssue', "Issue"), localize('actionPlatform.tasks.colPr', "Pull request"), localize('actionPlatform.tasks.colCi', "CI"), localize('actionPlatform.tasks.colUsage', "Usage"), localize('actionPlatform.tasks.colCreated', "Created"), localize('actionPlatform.tasks.colActions', "Actions")];

		for (const text of headers) {
			append(head, $('th')).textContent = text;
		}

		const body = append(table, $('tbody'));

		for (const group of groupTasks(tasks, this.groupBy)) {
			if (this.groupBy !== 'none') {
				const row = append(body, $('tr.ap-t-group'));
				const cell = append(row, $('td')) as HTMLTableCellElement;

				cell.colSpan = headers.length;
				cell.textContent = `${this.groupBy === 'status' ? stateLabel(group.key as TaskState) : group.key || localize('actionPlatform.tasks.noGroup', "None")} · ${group.tasks.length}`;
			}

			for (const task of group.tasks) {
				this.renderRow(body, task, store);
			}
		}
	}

	private renderRow(body: HTMLElement, task: ITask, store: DisposableStore): void {
		const row = append(body, $(`tr${this.selected.has(task.id) ? '.selected' : ''}`));
		const readOnly = this.tasksService.isReadOnly(task.id);
		const selectCell = append(row, $('td'));
		const box = append(selectCell, $('input')) as HTMLInputElement;

		box.type = 'checkbox';
		box.checked = this.selected.has(task.id);
		box.setAttribute('aria-label', localize('actionPlatform.tasks.select', "Select {0}", task.id));
		store.add(addDisposableListener(box, EventType.CHANGE, () => {
			if (box.checked) {
				this.selected.add(task.id);
			} else {
				this.selected.delete(task.id);
			}

			this.render();
		}));

		append(append(row, $('td')), $(`span.ap-t-status.${stateClass(task.state)}`)).textContent = stateLabel(task.state);

		const taskCell = append(row, $('td'));
		const blocked = task.apps.find(app => app.blockedReason)?.blockedReason;

		append(taskCell, $('div.ap-t-title')).textContent = task.title;
		append(taskCell, $('div.ap-t-muted.ap-t-mono')).textContent = readOnly ? `${task.id} · ${localize('actionPlatform.tasks.readOnlyNote', "read-only")}` : task.id;

		if (blocked) {
			append(taskCell, $('div.ap-t-muted')).textContent = blocked;
		}

		append(row, $('td')).textContent = task.apps.map(app => app.appName).join(', ') || '—';
		append(row, $('td')).textContent = [...new Set(task.apps.map(app => app.model ? `${app.provider} · ${app.model}` : app.provider))].join(', ') || '—';
		append(row, $('td')).textContent = [...new Set(task.apps.map(app => app.stage))].join(', ');
		append(row, $('td')).textContent = task.issue ? `#${task.issue.number}` : localize('actionPlatform.tasks.notCreated', "Not created");
		append(row, $('td')).textContent = task.apps.filter(app => app.pullRequest).map(app => `#${app.pullRequest!.number}${app.pullRequest!.draft ? ' draft' : ''}`).join(', ') || localize('actionPlatform.tasks.noneYet', "None yet");
		append(row, $('td')).textContent = task.apps.filter(app => app.ci).map(app => `${app.ci!.status} #${app.ci!.runNumber}`).join(', ') || '—';

		const usage = laneUsage(task);

		append(row, $('td.ap-t-mono')).textContent = usage.inputTokens || usage.outputTokens ? `~${Math.round((usage.inputTokens + usage.outputTokens) / 1000)}k` : '—';
		append(row, $('td.ap-t-muted')).textContent = fromNow(task.createdAt, true);

		const actions = append(append(row, $('td')), $('.ap-t-actions'));
		const labels: Record<TaskAction, string> = {
			[TaskAction.Open]: localize('actionPlatform.tasks.open', "Open"),
			[TaskAction.Send]: localize('actionPlatform.tasks.rowSend', "Approve and Send"),
			[TaskAction.Stop]: localize('actionPlatform.tasks.stop', "Stop"),
			[TaskAction.Retry]: localize('actionPlatform.tasks.retry', "Retry"),
			[TaskAction.Archive]: localize('actionPlatform.tasks.archive', "Archive"),
		};

		for (const action of [TaskAction.Open, TaskAction.Send, TaskAction.Stop, TaskAction.Retry, TaskAction.Archive]) {
			if (!canRunAction(action, task.state, readOnly)) {
				continue;
			}

			const button = this.button(actions, '.ap-t-btn.small', labels[action], store, async () => {
				if (action === TaskAction.Stop || action === TaskAction.Archive) {
					const { confirmed } = await this.dialogService.confirm({ message: action === TaskAction.Stop ? localize('actionPlatform.tasks.confirmStopOne', "Stop {0}? Worktrees and branches are kept.", task.id) : localize('actionPlatform.tasks.confirmArchiveOne', "Archive {0}?", task.id) });

					if (!confirmed) {
						return;
					}
				}

				await this.runAction(action, [task.id]);
			}, `${task.id}:${action}`);

			if (action === TaskAction.Send && !this.signedIn) {
				button.disabled = true;
			}
		}
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformTasksEditor, ActionPlatformTasksEditor.ID, localize('actionPlatform.tasksEditor', "Action Platform Tasks")),
	[new SyncDescriptor(ActionPlatformTasksInput)]
);

class ActionPlatformTasksInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(): ActionPlatformTasksInput {
		return new ActionPlatformTasksInput();
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformTasksInput.ID, ActionPlatformTasksInputSerializer);

async function openTasksEditor(editorService: IEditorService, preserveFocus = false): Promise<ActionPlatformTasksEditor | undefined> {
	const pane = await editorService.openEditor(new ActionPlatformTasksInput(), { pinned: true, preserveFocus });

	return pane instanceof ActionPlatformTasksEditor ? pane : undefined;
}

class TasksDataProvider implements ITreeViewDataProvider {

	constructor(private readonly tasks: IActionPlatformTasksService) { }

	async getChildren(element?: ITreeItem): Promise<ITreeItem[]> {
		if (element) {
			return [];
		}

		await this.tasks.ready;

		return sortTasks(this.tasks.list({ filter: 'all', search: '' }), 'updated').map(task => ({
			handle: task.id,
			label: { label: task.title },
			description: `${task.id} · ${stateLabel(task.state)}`,
			themeIcon: task.state === TaskState.Running ? Codicon.loading : task.state === TaskState.Waiting ? Codicon.bell : task.state === TaskState.ReadyForReview ? Codicon.gitPullRequestDraft : Codicon.circleOutline,
			collapsibleState: TreeItemCollapsibleState.None,
			command: { id: ActionPlatformTaskCommands.Open, title: '', arguments: [task.id] }
		}));
	}
}

class ActionPlatformTasksContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformTasks';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IActionPlatformTasksService tasks: IActionPlatformTasksService,
		@IEditorService editorService: IEditorService,
		@IViewsService viewsService: IViewsService,
	) {
		super();

		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
			id: TASKS_VIEW_CONTAINER_ID,
			title: localize2('actionPlatform.tasksContainer', "Tasks"),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [TASKS_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
			icon: tasksIcon,
			order: 2
		}, ViewContainerLocation.Sidebar);
		const treeView = this._register(instantiationService.createInstance(TreeView, TASKS_VIEW_ID, localize('actionPlatform.tasksView', "Tasks")));

		treeView.dataProvider = new TasksDataProvider(tasks);
		this._register(tasks.onDidChangeTasks(() => treeView.refresh()));

		// eslint-disable-next-line local/code-no-dangerous-type-assertions
		Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([<ITreeViewDescriptor>{
			id: TASKS_VIEW_ID,
			name: localize2('actionPlatform.tasksView', "Tasks"),
			ctorDescriptor: new SyncDescriptor(TreeViewPane),
			containerIcon: tasksIcon,
			canToggleVisibility: false,
			canMoveView: true,
			treeView,
			order: 0
		}], container);

		this._register(viewsService.onDidChangeViewContainerVisibility(e => {
			if (e.id === TASKS_VIEW_CONTAINER_ID && e.visible) {
				openTasksEditor(editorService, true);
			}
		}));
	}
}

registerWorkbenchContribution2(ActionPlatformTasksContribution.ID, ActionPlatformTasksContribution, WorkbenchPhase.AfterRestored);

const category = localize2('actionPlatform.category', "Action Platform");

async function openTasksWithSetup(accessor: ServicesAccessor): Promise<ActionPlatformTasksEditor | undefined> {
	const editorService = accessor.get(IEditorService);
	const storage = accessor.get(IStorageService);
	const commandService = accessor.get(ICommandService);
	const pane = await openTasksEditor(editorService);

	if (!isQuickSetupDone(storage)) {
		await commandService.executeCommand(ACTION_PLATFORM_QUICK_SETUP_COMMAND);
	}

	return pane;
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.OpenTasks, title: localize2('actionPlatform.openTasks', "Open Tasks"), category, f1: true, icon: Codicon.tasklist });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await openTasksWithSetup(accessor);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.NewTask, title: localize2('actionPlatform.newTask', "New Task"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const pane = await openTasksEditor(accessor.get(IEditorService));

		pane?.showNewTask();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.Open, title: localize2('actionPlatform.openTask', "Open Task"), category, f1: false });
	}

	async run(accessor: ServicesAccessor, id: string): Promise<void> {
		const tasks = accessor.get(IActionPlatformTasksService);
		const documents = accessor.get(IActionPlatformDocuments);
		const task = tasks.get(id);

		if (!task) {
			return;
		}

		const events = await tasks.readEvents(id);

		await documents.open(`tasks/${task.id}.md`, taskDocument(task, events.slice(-200).map(event => `${new Date(event.at).toISOString()} ${event.appId ?? ''} ${event.kind}: ${event.text}`)), 'markdown');
	}
});

function taskDocument(task: ITask, events: readonly string[]): string {
	const lines = [`# ${task.title}`, '', `${task.id} · ${stateLabel(task.state)}${task.issue ? ` · [#${task.issue.number}](${task.issue.url})` : ''}`, '', task.description, ''];

	for (const app of task.apps) {
		lines.push(`## ${app.appName}`, '', `- Agent: ${app.provider}${app.model ? ` (${app.model})` : ''}`, `- Stage: ${app.stage} (${app.status}), attempt ${app.attempt}`);

		if (app.branch) {
			lines.push(`- Branch: \`${app.branch}\``);
		}

		if (app.worktreePath) {
			lines.push(`- Worktree: \`${app.worktreePath}\``);
		}

		if (app.pullRequest) {
			lines.push(`- Pull request: [#${app.pullRequest.number}](${app.pullRequest.url})${app.pullRequest.draft ? ' (draft)' : ''}`);
		}

		if (app.blockedReason) {
			lines.push(`- ${app.blockedReason}`);
		}

		for (const stage of app.stages ?? []) {
			lines.push(`- ${stage.stage}: ${stage.status}${stage.error ? ` (${stage.error.kind}: ${stage.error.message})` : ''}`);
		}

		lines.push('');
	}

	if (events.length) {
		lines.push('## Events', '', '```', ...events, '```');
	}

	return lines.join('\n');
}
