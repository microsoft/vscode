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
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { VIEWLET_ID } from '../../files/common/files.js';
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
import { IActivityService, NumberBadge } from '../../../services/activity/common/activity.js';
import { AGENT_CLIS, AgentCliId } from '../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import {
	ACTION_PLATFORM_NEW_TASK_COMMAND,
	canRunAction,
	draftLane,
	ITask,
	laneUsage,
	pageOf,
	QUICK_FILTERS,
	quickFilterStates,
	readyToSend,
	sortTasks,
	TASK_FILTERS,
	TaskAction,
	TaskQuickFilter,
	TaskState,
} from '../common/actionPlatformTasks.js';
import { issueTaskDescription } from '../common/actionPlatformAppIssues.js';
import { ACTION_PLATFORM_QUICK_SETUP_COMMAND, IActionPlatformAgentDetection, isQuickSetupDone } from './actionPlatformQuickSetup.js';
import { IActionPlatformAppIssues, IAppIssuesResult } from './actionPlatformAppIssues.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

export const enum ActionPlatformTaskCommands {
	OpenTasks = 'actionPlatform.openTasks',
	NewTask = ACTION_PLATFORM_NEW_TASK_COMMAND,
	Send = 'actionPlatform.tasks.send',
	Stop = 'actionPlatform.tasks.stop',
	Retry = 'actionPlatform.tasks.retry',
	Open = 'actionPlatform.tasks.open',
}

const TASKS_VIEW_CONTAINER_ID = 'workbench.view.actionPlatformTasks';
const TASKS_VIEW_ID = 'workbench.view.actionPlatformTasks.list';
const TASKS_EXPLORER_VIEW_ID = 'workbench.view.actionPlatformTasks.explorer';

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

export interface INewTaskOptions {
	readonly appKey?: string;
	readonly description?: string;
}

interface IDraftForm {
	editing?: string;
	description: string;
	title: string;
	showTitle: boolean;
	apps: Set<string>;
	appSearch: string;
	provider: AgentCliId;
	createIssue: boolean;
}

const PAGE_SIZE = 25;

type TasksSegment = 'tasks' | 'issues';

function quickFilterLabel(filter: TaskQuickFilter): string {
	switch (filter) {
		case 'all': return localize('actionPlatform.tasks.quickAll', "All");
		case 'running': return localize('actionPlatform.tasks.quickRunning', "Running");
		case 'needsYou': return localize('actionPlatform.tasks.quickNeedsYou', "Needs You");
		case 'done': return localize('actionPlatform.tasks.quickDone', "Done");
	}
}

export class ActionPlatformTasksEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformTasks';

	private root: HTMLElement | undefined;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private quickFilter: TaskQuickFilter = 'all';
	private stateFilter: TaskState | undefined;
	private search = '';
	private page = 0;
	private selectedTask: string | undefined;
	private form: IDraftForm | undefined;
	private signedIn = false;
	private segment: TasksSegment = 'tasks';
	private issuesByApp = new Map<string, IAppIssuesResult>();
	private issuesLoading = false;
	private issuesRequest = 0;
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
		@IOpenerService private readonly openerService: IOpenerService,
		@IActionPlatformAppIssues private readonly appIssues: IActionPlatformAppIssues,
	) {
		super(ActionPlatformTasksEditor.ID, group, telemetryService, themeService, storage);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks'));
		this._register(this.tasksService.onDidChangeTasks(() => this.render()));
		this._register(this.workspaces.onDidChange(() => this.render()));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this._register(this.appIssues.onDidChange(() => this.segment === 'issues' && this.loadIssues()));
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

	showNewTask(options: INewTaskOptions = {}): void {
		const cloned = this.workspaces.apps().filter(app => this.workspaces.isCloned(app));
		const preselected = options.appKey && cloned.some(app => app.key === options.appKey)
			? [options.appKey]
			: cloned.length === 1 ? [cloned[0].key] : this.currentApps().map(app => app.key);

		this.form = {
			description: options.description ?? '',
			title: '',
			showTitle: false,
			apps: new Set(preselected),
			appSearch: '',
			provider: this.detection.defaults().provider ?? 'claude',
			createIssue: this.detection.defaults().createIssue,
		};
		this.render();
		this.focusTargets.get('description')?.focus();
	}

	private async loadSession(): Promise<void> {
		this.signedIn = !!await this.platform.session();
		this.render();
	}

	private async loadIssues(): Promise<void> {
		const request = ++this.issuesRequest;
		const apps = this.workspaces.apps();

		this.issuesLoading = true;
		this.render();

		const results = await Promise.all(apps.map(async app => [app.key, await this.appIssues.list(app, CancellationToken.None)] as const));

		if (request !== this.issuesRequest) {
			return;
		}

		this.issuesByApp = new Map(results);
		this.issuesLoading = false;
		this.render();
	}

	private setSegment(segment: TasksSegment): void {
		this.segment = segment;

		if (segment === 'issues') {
			this.loadIssues();
		} else {
			this.render();
		}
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

		this.renderHeader(page, store);

		if (!this.tasksService.tasks.some(task => !task.archived) && !this.form && this.segment === 'tasks') {
			this.renderEmpty(page, store);
		} else {
			const split = append(page, $('.ap-t-split'));
			const left = append(split, $('.ap-t-left'));
			const right = append(split, $('.ap-t-right'));

			if (this.form) {
				this.renderComposer(left, store);
			}

			const tasks = this.visibleTasks();

			if (!this.selectedTask || !this.tasksService.get(this.selectedTask)) {
				this.selectedTask = tasks[0]?.id;
			}

			this.renderSegments(left, store);

			if (this.segment === 'issues') {
				this.renderIssues(left, store);
			} else {
				this.renderFilters(left, store);
				this.renderList(left, tasks, store);
			}

			this.renderPreview(right, store);
		}

		if (focusId) {
			this.focusTargets.get(focusId)?.focus();
		}
	}

	private button(container: HTMLElement, classes: string, label: string, store: DisposableStore, run: () => unknown, focusId?: string): HTMLButtonElement {
		const button = append(container, $(`button${classes}`)) as HTMLButtonElement;

		button.type = 'button';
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

	private renderHeader(page: HTMLElement, store: DisposableStore): void {
		const header = append(page, $('.ap-t-header'));
		const tasks = this.tasksService.tasks;
		const running = tasks.filter(task => task.state === TaskState.Running).length;
		const waiting = tasks.filter(task => task.state === TaskState.Waiting).length;

		append(header, $('h1')).textContent = localize('actionPlatform.tasks.title', "Tasks");
		append(header, $('span.ap-t-muted')).textContent = localize('actionPlatform.tasks.summaryShort', "{0} running, {1} waiting for you", running, waiting);

		const actions = append(header, $('.ap-t-actions.ap-t-end'));

		if (!isQuickSetupDone(this.storage)) {
			this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.quickSetup', "Quick Setup"), store, () => this.commandService.executeCommand(ACTION_PLATFORM_QUICK_SETUP_COMMAND));
		}

		this.button(actions, '.ap-t-btn.primary', localize('actionPlatform.tasks.new', "New Task"), store, () => this.showNewTask(), 'new');
	}

	private renderEmpty(page: HTMLElement, store: DisposableStore): void {
		const empty = append(page, $('.ap-t-empty'));

		append(empty, $('div')).textContent = localize('actionPlatform.tasks.emptyLine', "Describe an outcome once; agents work in parallel worktrees and open one pull request per app.");

		const actions = append(empty, $('.ap-t-actions.ap-t-gap'));

		this.button(actions, '.ap-t-btn.primary', localize('actionPlatform.tasks.new', "New Task"), store, () => this.showNewTask());
		this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.showIssues', "Show Issues"), store, () => this.setSegment('issues'));
	}

	private renderSegments(container: HTMLElement, store: DisposableStore): void {
		const bar = append(container, $('.ap-t-chips'));

		bar.setAttribute('role', 'toolbar');
		bar.setAttribute('aria-label', localize('actionPlatform.tasks.segments', "Tasks or issues"));

		const segments: [TasksSegment, string][] = [
			['tasks', localize('actionPlatform.tasks.segmentTasks', "Tasks")],
			['issues', localize('actionPlatform.tasks.segmentIssues', "Issues")],
		];

		for (const [segment, label] of segments) {
			this.button(bar, '.ap-t-chip', label, store, () => this.setSegment(segment), `segment:${segment}`).setAttribute('aria-pressed', String(this.segment === segment));
		}

		if (this.segment === 'issues') {
			this.button(bar, '.ap-t-btn.small', localize('actionPlatform.issues.refresh', "Refresh"), store, () => this.appIssues.refresh(), 'issues:refresh').disabled = this.issuesLoading;
		}
	}

	private renderIssues(container: HTMLElement, store: DisposableStore): void {
		const apps = this.workspaces.apps();

		if (!apps.length) {
			append(container, $('.ap-t-empty')).textContent = localize('actionPlatform.issues.noApps', "No cloned apps. Clone an app to list its open issues.");

			return;
		}

		if (this.issuesLoading && !this.issuesByApp.size) {
			append(container, $('.ap-t-empty')).textContent = localize('actionPlatform.issues.loading', "Loading issues...");

			return;
		}

		let total = 0;

		for (const app of apps) {
			const result = this.issuesByApp.get(app.key);

			if (!result) {
				continue;
			}

			total += result.issues.length;

			if (!result.issues.length && !result.error) {
				continue;
			}

			const group = append(container, $('.ap-t-issue-group'));

			append(group, $('strong')).textContent = app.app.name;

			if (result.error) {
				append(group, $('.ap-t-muted')).textContent = result.error;
			}

			if (!result.issues.length) {
				continue;
			}

			const list = append(group, $('.ap-t-list'));

			for (const issue of result.issues) {
				const item = append(list, $('.ap-t-item'));
				const text = append(item, $('.ap-t-item-text'));

				append(text, $('.ap-t-title')).textContent = `#${issue.number} ${issue.title}`;
				append(text, $('.ap-t-muted')).textContent = issue.labels.join(', ');

				if (issue.updatedAt) {
					append(item, $('span.ap-t-muted.ap-t-age')).textContent = fromNow(Date.parse(issue.updatedAt), true);
				}

				this.button(item, '.ap-t-btn.small', localize('actionPlatform.issues.open', "Open"), store, () => this.openerService.open(URI.parse(issue.url), { openExternal: true }));
				this.button(item, '.ap-t-btn.small', localize('actionPlatform.issues.newTask', "New Task"), store, () => this.commandService.executeCommand(ACTION_PLATFORM_NEW_TASK_COMMAND, { appKey: app.key, description: issueTaskDescription(issue) }));
			}
		}

		if (!total && ![...this.issuesByApp.values()].some(result => result.error)) {
			append(container, $('.ap-t-empty')).textContent = localize('actionPlatform.issues.none', "No open issues in your cloned apps.");
		}
	}

	private renderComposer(container: HTMLElement, store: DisposableStore): void {
		const form = this.form!;
		const card = append(container, $('.ap-t-card.ap-t-composer'));
		const description = append(card, $('textarea')) as HTMLTextAreaElement;

		card.setAttribute('role', 'form');
		card.setAttribute('aria-label', form.editing ? localize('actionPlatform.tasks.editDraft', "Edit {0}", form.editing) : localize('actionPlatform.tasks.newTitle', "New task"));
		description.placeholder = localize('actionPlatform.tasks.describe', "Describe the outcome. Ctrl+Enter creates the draft, Escape cancels.");
		description.setAttribute('aria-label', localize('actionPlatform.tasks.description', "Description"));
		description.value = form.description;
		description.dataset.focus = 'description';
		this.focusTargets.set('description', description);
		store.add(addDisposableListener(description, EventType.INPUT, () => form.description = description.value));
		store.add(addDisposableListener(card, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				e.preventDefault();
				this.form = undefined;
				this.render();
			} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				this.saveForm(false);
			}
		}));

		if (form.showTitle) {
			const title = append(card, $('input.ap-t-input.ap-t-wide')) as HTMLInputElement;

			title.placeholder = localize('actionPlatform.tasks.titlePlaceholder', "Title (generated when empty)");
			title.setAttribute('aria-label', title.placeholder);
			title.value = form.title;
			title.dataset.focus = 'title';
			this.focusTargets.set('title', title);
			store.add(addDisposableListener(title, EventType.INPUT, () => form.title = title.value));
		} else {
			this.button(card, '.ap-t-link', localize('actionPlatform.tasks.addTitle', "Add title"), store, () => {
				form.showTitle = true;
				this.render();
				this.focusTargets.get('title')?.focus();
			});
		}

		this.renderAppPicker(card, form, store);

		const row = append(card, $('.ap-t-actions.ap-t-gap'));
		const agent = append(row, $('select')) as HTMLSelectElement;
		const detected = this.detection.defaults().provider;

		agent.setAttribute('aria-label', localize('actionPlatform.tasks.agent', "Agent"));

		for (const id of AGENT_CLIS) {
			const option = append(agent, $('option')) as HTMLOptionElement;

			option.value = id;
			option.textContent = id === detected ? localize('actionPlatform.tasks.agentDetected', "{0} (default)", id) : id;
			option.selected = id === form.provider;
		}

		store.add(addDisposableListener(agent, EventType.CHANGE, () => form.provider = agent.value as AgentCliId));

		const issue = this.button(row, '.ap-t-chip', localize('actionPlatform.tasks.createIssueToggle', "Create Platform Issue"), store, () => {
			form.createIssue = !form.createIssue;
			this.render();
		}, 'createIssue');

		issue.setAttribute('aria-pressed', String(form.createIssue));

		const end = append(row, $('.ap-t-actions.ap-t-end'));

		if (!form.createIssue) {
			append(card, $('div.ap-t-muted.ap-t-gap')).textContent = localize('actionPlatform.tasks.noIssueWarning', "The platform git-flow check expects an issue number in the branch name.");
		}

		this.button(end, '.ap-t-btn', localize('actionPlatform.tasks.cancel', "Cancel"), store, () => {
			this.form = undefined;
			this.render();
		});
		this.button(end, '.ap-t-btn', form.editing ? localize('actionPlatform.tasks.save', "Save Draft") : localize('actionPlatform.tasks.createDraft', "Create as Draft"), store, () => this.saveForm(false));

		const send = this.button(end, '.ap-t-btn.primary', localize('actionPlatform.tasks.send', "Approve and Send"), store, () => this.saveForm(true));

		send.disabled = !this.signedIn;
		send.title = this.signedIn ? '' : localize('actionPlatform.tasks.signInToSend', "Sign in to send tasks.");
	}

	private renderAppPicker(card: HTMLElement, form: IDraftForm, store: DisposableStore): void {
		const cloned = this.workspaces.apps().filter(app => this.workspaces.isCloned(app));

		if (!cloned.length) {
			append(card, $('div.ap-t-muted')).textContent = localize('actionPlatform.tasks.noApps', "Clone an app from the Workspaces page first.");

			return;
		}

		if (cloned.length > 6) {
			const search = append(card, $('input.ap-t-input.ap-t-wide')) as HTMLInputElement;

			search.placeholder = localize('actionPlatform.tasks.searchApps', "Filter apps");
			search.setAttribute('aria-label', search.placeholder);
			search.value = form.appSearch;
			search.dataset.focus = 'appSearch';
			this.focusTargets.set('appSearch', search);
			store.add(addDisposableListener(search, EventType.INPUT, () => {
				form.appSearch = search.value;
				this.render();
			}));
		}

		const needle = form.appSearch.trim().toLowerCase();
		const projects = new Map<string, IWorkspaceApp[]>();

		for (const app of cloned) {
			if (!needle || form.apps.has(app.key) || `${app.project.name} ${app.app.name}`.toLowerCase().includes(needle)) {
				projects.set(app.project.name, [...(projects.get(app.project.name) ?? []), app]);
			}
		}

		for (const [project, apps] of projects) {
			const group = append(card, $('.ap-t-app-group'));

			group.setAttribute('role', 'group');
			group.setAttribute('aria-label', project);
			append(group, $('span.ap-t-muted')).textContent = project;

			for (const app of apps) {
				const chip = this.button(group, '.ap-t-chip', app.app.name, store, () => {
					if (form.apps.has(app.key)) {
						form.apps.delete(app.key);
					} else {
						form.apps.add(app.key);
					}

					this.render();
				}, `app:${app.key}`);

				chip.setAttribute('aria-pressed', String(form.apps.has(app.key)));
				chip.setAttribute('aria-label', localize('actionPlatform.tasks.appChip', "{0} in {1}", app.app.name, project));
			}
		}
	}

	private async saveForm(send: boolean): Promise<void> {
		const form = this.form;

		if (!form || !form.description.trim()) {
			this.notificationService.info(localize('actionPlatform.tasks.descriptionRequired', "Describe the outcome first."));

			return;
		}

		const apps = this.workspaces.apps().filter(app => form.apps.has(app.key));
		const defaults = this.detection.defaults();
		const lanes = apps.map(app => draftLane({ appId: app.app.id, appName: app.app.name, appKey: app.key }, form.provider, defaults.models[form.provider]));

		if (send && !lanes.length) {
			this.notificationService.info(localize('actionPlatform.tasks.pickApp', "Pick at least one app."));

			return;
		}

		try {
			let id = form.editing;

			if (form.editing) {
				await this.tasksService.update(form.editing, task => ({ ...task, description: form.description.trim(), title: form.title.trim() || task.title, apps: lanes, createIssue: task.issue ? task.createIssue : form.createIssue }));
			} else {
				const session = await this.platform.session();
				const task = await this.tasksService.create({
					description: form.description,
					title: form.title,
					organizationId: apps[0]?.organization.id ?? '',
					projectId: apps[0]?.project.id ?? '',
					apps: lanes,
					createdBy: session?.account.label ?? 'local',
					defaults,
					createIssue: form.createIssue,
				});

				id = task.id;
			}

			this.form = undefined;
			this.selectedTask = id;
			this.render();

			if (send && id) {
				await this.commandService.executeCommand(ActionPlatformTaskCommands.Send, [id]);
			}
		} catch (err) {
			this.notificationService.error(toErrorMessage(err));
		}
	}

	private visibleTasks(): ITask[] {
		const states = this.stateFilter ? [this.stateFilter] : quickFilterStates(this.quickFilter);

		return sortTasks(this.tasksService.list({ filter: 'all', search: this.search }), 'updated').filter(task => !states || states.includes(task.state));
	}

	private renderFilters(container: HTMLElement, store: DisposableStore): void {
		const bar = append(container, $('.ap-t-chips'));

		bar.setAttribute('role', 'toolbar');
		bar.setAttribute('aria-label', localize('actionPlatform.tasks.filters', "Filters"));

		for (const filter of QUICK_FILTERS) {
			const chip = this.button(bar, '.ap-t-chip', quickFilterLabel(filter), store, () => {
				this.quickFilter = filter;
				this.stateFilter = undefined;
				this.page = 0;
				this.render();
			}, `chip:${filter}`);

			chip.setAttribute('aria-pressed', String(!this.stateFilter && this.quickFilter === filter));
		}

		const more = append(bar, $('select')) as HTMLSelectElement;
		const none = append(more, $('option')) as HTMLOptionElement;

		more.setAttribute('aria-label', localize('actionPlatform.tasks.more', "More"));
		more.dataset.focus = 'more';
		this.focusTargets.set('more', more);
		none.value = '';
		none.textContent = localize('actionPlatform.tasks.more', "More");

		for (const state of TASK_FILTERS) {
			if (state === 'all') {
				continue;
			}

			const option = append(more, $('option')) as HTMLOptionElement;

			option.value = state;
			option.textContent = stateLabel(state);
			option.selected = state === this.stateFilter;
		}

		store.add(addDisposableListener(more, EventType.CHANGE, () => {
			this.stateFilter = (more.value || undefined) as TaskState | undefined;
			this.page = 0;
			this.render();
		}));

		const search = append(container, $('input.ap-t-input.ap-t-wide')) as HTMLInputElement;

		search.placeholder = localize('actionPlatform.tasks.search', "Search tasks");
		search.setAttribute('aria-label', search.placeholder);
		search.value = this.search;
		search.dataset.focus = 'search';
		this.focusTargets.set('search', search);
		store.add(addDisposableListener(search, EventType.INPUT, () => {
			this.search = search.value;
			this.page = 0;
			this.render();
		}));
	}

	private renderList(container: HTMLElement, tasks: readonly ITask[], store: DisposableStore): void {
		if (!tasks.length) {
			append(container, $('.ap-t-empty')).textContent = localize('actionPlatform.tasks.emptyFilter', "No tasks match these filters. Try another status or clear the search.");

			return;
		}

		const view = pageOf(tasks, this.page, PAGE_SIZE);
		const list = append(container, $('.ap-t-list'));
		const items: HTMLElement[] = [];

		this.page = view.page;
		list.setAttribute('role', 'listbox');
		list.setAttribute('aria-label', localize('actionPlatform.tasks.tableLabel', "Tasks"));

		for (const task of view.items) {
			const selected = task.id === this.selectedTask;
			const item = append(list, $(`.ap-t-item${selected ? '.selected' : ''}`));
			const primary = canRunAction(TaskAction.Retry, task.state, this.tasksService.isReadOnly(task.id)) ? TaskAction.Retry : TaskAction.Open;

			items.push(item);
			item.tabIndex = selected ? 0 : -1;
			item.dataset.focus = `task:${task.id}`;
			this.focusTargets.set(`task:${task.id}`, item);
			item.setAttribute('role', 'option');
			item.setAttribute('aria-selected', String(selected));
			item.setAttribute('aria-label', `${task.title}, ${stateLabel(task.state)}`);
			append(item, $(`span.ap-t-dot.${stateClass(task.state)}`)).title = stateLabel(task.state);

			const text = append(item, $('.ap-t-item-text'));

			append(text, $('.ap-t-title')).textContent = task.title;
			append(text, $('.ap-t-muted')).textContent = task.apps.map(app => app.appName).join(', ') || localize('actionPlatform.tasks.noAppsYet', "No apps");
			append(item, $('span.ap-t-muted.ap-t-age')).textContent = fromNow(task.updatedAt, true);
			this.button(item, '.ap-t-btn.small.ap-t-hover', primary === TaskAction.Retry ? localize('actionPlatform.tasks.retry', "Retry") : localize('actionPlatform.tasks.open', "Open"), store, () => this.runAction(primary, [task.id]));
			store.add(addDisposableListener(item, EventType.CLICK, () => this.select(task.id)));
			store.add(addDisposableListener(item, EventType.DBLCLICK, () => this.runAction(TaskAction.Open, [task.id])));
		}

		store.add(addDisposableListener(list, EventType.KEY_DOWN, e => {
			const index = items.findIndex(item => item === getActiveElement());

			if (index < 0) {
				return;
			}

			if (e.key === 'Enter') {
				e.preventDefault();
				this.runAction(TaskAction.Open, [view.items[index].id]);
			} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();

				const next = view.items[Math.min(view.items.length - 1, Math.max(0, index + (e.key === 'ArrowDown' ? 1 : -1)))];

				this.select(next.id);
				this.focusTargets.get(`task:${next.id}`)?.focus();
			}
		}));

		if (view.pages > 1) {
			const pager = append(container, $('.ap-t-actions.ap-t-gap'));

			this.button(pager, '.ap-t-btn.small', localize('actionPlatform.tasks.previousPage', "Previous"), store, () => {
				this.page--;
				this.render();
			}, 'prev').disabled = view.page <= 0;
			append(pager, $('span.ap-t-muted')).textContent = localize('actionPlatform.tasks.pageOf', "Page {0} of {1}", view.page + 1, view.pages);
			this.button(pager, '.ap-t-btn.small', localize('actionPlatform.tasks.nextPage', "Next"), store, () => {
				this.page++;
				this.render();
			}, 'next').disabled = view.page >= view.pages - 1;
		}
	}

	private select(id: string): void {
		if (this.selectedTask !== id) {
			this.selectedTask = id;
			this.render();
		}
	}

	private renderPreview(container: HTMLElement, store: DisposableStore): void {
		const task = this.selectedTask ? this.tasksService.get(this.selectedTask) : undefined;

		if (!task) {
			append(container, $('.ap-t-empty')).textContent = localize('actionPlatform.tasks.noSelection', "Select a task to see its apps, agents and pull requests.");

			return;
		}

		const readOnly = this.tasksService.isReadOnly(task.id);
		const card = append(container, $('.ap-t-card'));
		const head = append(card, $('.ap-t-header'));

		append(head, $('h2')).textContent = task.title;
		append(head, $(`span.ap-t-status.${stateClass(task.state)}`)).textContent = stateLabel(task.state);
		append(card, $('.ap-t-muted.ap-t-mono')).textContent = [task.id, task.issue ? `#${task.issue.number}` : task.createIssue === false ? localize('actionPlatform.tasks.noIssue', "No issue") : undefined, readOnly ? localize('actionPlatform.tasks.readOnlyNote', "read-only") : undefined, fromNow(task.createdAt, true)].filter(Boolean).join(' \u00b7 ');
		append(card, $('p.ap-t-description')).textContent = task.description;

		if (task.state === TaskState.Draft && task.apps.length) {
			const summary = readyToSend(task);

			append(card, $('.ap-t-muted')).textContent = localize('actionPlatform.tasks.creates', "Creates {0} issue, {1} worktrees, {2} branches, {3} agents. Nothing is pushed until the tests pass.", summary.issues, summary.worktrees, summary.branches, summary.agents);
		}

		const lanes = append(card, $('.ap-t-lanes'));

		for (const lane of task.apps) {
			const row = append(lanes, $('.ap-t-lane'));

			append(row, $('strong')).textContent = lane.appName;
			append(row, $('span.ap-t-muted')).textContent = [
				lane.model ? `${lane.provider} ${lane.model}` : lane.provider,
				lane.stage,
				lane.status,
				lane.pullRequest ? `PR #${lane.pullRequest.number}` : undefined,
				lane.ci ? `CI ${lane.ci.status}` : undefined,
			].filter(Boolean).join(' \u00b7 ');

			if (lane.blockedReason) {
				append(row, $('.ap-t-muted')).textContent = lane.blockedReason;
			}
		}

		const usage = laneUsage(task);

		if (usage.inputTokens || usage.outputTokens) {
			append(card, $('.ap-t-muted')).textContent = localize('actionPlatform.tasks.usageLine', "Usage: ~{0}k tokens", Math.round((usage.inputTokens + usage.outputTokens) / 1000));
		}

		const actions = append(card, $('.ap-t-actions.ap-t-gap'));

		this.button(actions, '.ap-t-btn.primary', localize('actionPlatform.tasks.openPage', "Open Task Page"), store, () => this.runAction(TaskAction.Open, [task.id]), 'preview:open');

		if (canRunAction(TaskAction.Send, task.state, readOnly)) {
			const send = this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.rowSend', "Approve and Send"), store, () => this.runAction(TaskAction.Send, [task.id]));

			send.disabled = !this.signedIn || !task.apps.length;
			this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.edit', "Edit"), store, () => {
				this.form = { editing: task.id, description: task.description, title: task.title, showTitle: true, apps: new Set(task.apps.map(app => app.appKey ?? '')), appSearch: '', provider: task.apps[0]?.provider ?? this.detection.defaults().provider ?? 'claude', createIssue: task.createIssue !== false };
				this.render();
				this.focusTargets.get('description')?.focus();
			});
		}

		if (canRunAction(TaskAction.Retry, task.state, readOnly)) {
			this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.retry', "Retry"), store, () => this.runAction(TaskAction.Retry, [task.id]));
		}

		if (canRunAction(TaskAction.Stop, task.state, readOnly)) {
			this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.stop', "Stop"), store, () => this.confirmed(localize('actionPlatform.tasks.confirmStopOne', "Stop {0}? Worktrees and branches are kept.", task.id), TaskAction.Stop, task.id));
		}

		if (canRunAction(TaskAction.Archive, task.state, readOnly)) {
			this.button(actions, '.ap-t-btn', localize('actionPlatform.tasks.archive', "Archive"), store, () => this.confirmed(localize('actionPlatform.tasks.confirmArchiveOne', "Archive {0}?", task.id), TaskAction.Archive, task.id));
		}
	}

	private async confirmed(message: string, action: TaskAction, id: string): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({ message });

		if (confirmed) {
			await this.runAction(action, [id]);
		}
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
			description: `${task.id} \u00b7 ${stateLabel(task.state)}`,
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
		const treeView = this._register(instantiationService.createInstance(TreeView, TASKS_VIEW_ID, localize('actionPlatform.tasksView', "Tasks")));

		const explorerTreeView = this._register(instantiationService.createInstance(TreeView, TASKS_EXPLORER_VIEW_ID, localize('actionPlatform.tasksExplorerView', "Tasks")));

		treeView.dataProvider = new TasksDataProvider(tasks);
		explorerTreeView.dataProvider = new TasksDataProvider(tasks);
		this._register(tasks.onDidChangeTasks(() => {
			treeView.refresh();
			explorerTreeView.refresh();
		}));

		const badge = this._register(new MutableDisposable());
		const updateBadge = () => {
			const waiting = tasks.tasks.filter(task => !task.archived).reduce((count, task) => count + task.apps.filter(lane => lane.status === 'waiting').length, 0);

			badge.value = waiting ? activityService.showViewContainerActivity(TASKS_VIEW_CONTAINER_ID, { badge: new NumberBadge(waiting, count => localize('actionPlatform.tasks.waitingBadge', "{0} lanes waiting for you", count)) }) : undefined;
		};

		this._register(tasks.onDidChangeTasks(updateBadge));
		tasks.ready.then(updateBadge);

		// eslint-disable-next-line local/code-no-dangerous-type-assertions
		Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([<ITreeViewDescriptor>{
			id: TASKS_VIEW_ID,
			name: localize2('actionPlatform.activeTasksView', "Running and Waiting"),
			ctorDescriptor: new SyncDescriptor(TreeViewPane),
			containerIcon: tasksIcon,
			canToggleVisibility: false,
			canMoveView: true,
			treeView,
			order: 0
		}], container);

		const explorerContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).get(VIEWLET_ID);

		if (explorerContainer) {
			// eslint-disable-next-line local/code-no-dangerous-type-assertions
			Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([<ITreeViewDescriptor>{
				id: TASKS_EXPLORER_VIEW_ID,
				name: localize2('actionPlatform.tasksExplorerView', "Tasks"),
				ctorDescriptor: new SyncDescriptor(TreeViewPane),
				containerIcon: tasksIcon,
				canToggleVisibility: true,
				canMoveView: true,
				when: ContextKeyExpr.equals('workbenchState', 'workspace'),
				treeView: explorerTreeView,
				order: 5
			}], explorerContainer);
		}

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

	async run(accessor: ServicesAccessor, options?: INewTaskOptions): Promise<void> {
		const pane = await openTasksEditor(accessor.get(IEditorService));
		const value = options && typeof options === 'object' ? options : {};

		pane?.showNewTask({ appKey: typeof value.appKey === 'string' ? value.appKey : undefined, description: typeof value.description === 'string' ? value.description : undefined });
	}
});
