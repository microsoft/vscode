/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTasks.css';
import './media/actionPlatformTaskList.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { AGENT_CLIS, AgentCliId } from '../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { draftLane, findTaskForIssue } from '../common/actionPlatformTasks.js';
import { groupAppsByProject, selectionState } from '../common/actionPlatformTaskList.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { ActionPlatformTaskCommands, INewTaskOptions } from './actionPlatformTasksEditor.js';
import { issueTaskDescription } from '../common/actionPlatformAppIssues.js';
import { IActionPlatformAppIssues } from './actionPlatformAppIssues.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

const newTaskIcon = registerIcon('action-platform-new-task-icon', Codicon.add, localize('actionPlatform.newTaskIcon', "Icon of the Action Platform New Task page."));

interface INewTaskForm {
	editing?: string;
	title: string;
	description: string;
	apps: Set<string>;
	appSearch: string;
	provider: AgentCliId;
	model: string;
	createIssue: boolean;
	issue?: { number: number; url: string; title: string; appKey: string };
	advanced: boolean;
	collapsed: Set<string>;
	scrollTop: number;
}

/**
 * Input of the New Task page; it keeps the form while the page is open, also when another tab is active.
 */
export class ActionPlatformNewTaskInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformNewTask';

	readonly resource = undefined;

	form: INewTaskForm | undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformNewTaskInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof ActionPlatformNewTaskInput;
	}

	override getName(): string {
		return localize('actionPlatform.newTaskEditorName', "New Task");
	}

	override getIcon(): ThemeIcon {
		return newTaskIcon;
	}
}

let sharedInput: ActionPlatformNewTaskInput | undefined;

function newTaskInput(): ActionPlatformNewTaskInput {
	if (!sharedInput || sharedInput.isDisposed()) {
		sharedInput = new ActionPlatformNewTaskInput();
	}

	return sharedInput;
}

export class ActionPlatformNewTaskEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformNewTask';

	private root: HTMLElement | undefined;
	private appsHost: HTMLElement | undefined;
	private issueHost: HTMLElement | undefined;
	private issueRequest = 0;
	private readonly issueStore = this._register(new MutableDisposable<DisposableStore>());
	private countLabel: HTMLElement | undefined;
	private errorLine: HTMLElement | undefined;
	private description: HTMLTextAreaElement | undefined;
	private footerButtons: { cancel: HTMLButtonElement; draft: HTMLButtonElement; send: HTMLButtonElement } | undefined;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly appsStore = this._register(new MutableDisposable<DisposableStore>());
	private busy = false;
	private signedIn = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storage: IStorageService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformAppIssues private readonly appIssues: IActionPlatformAppIssues,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super(ActionPlatformNewTaskEditor.ID, group, telemetryService, themeService, storage);
	}

	private get form(): INewTaskForm | undefined {
		return this.input instanceof ActionPlatformNewTaskInput ? this.input.form : undefined;
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks.ap-nt'));
		this._register(this.workspaces.onDidChange(() => this.renderApps()));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this.detection.detect();
		this.loadSession();
	}

	override async setInput(input: ActionPlatformNewTaskInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);

		if (!input.form) {
			input.form = this.freshForm({});
		}

		this.render();
	}

	override clearInput(): void {
		this.renderStore.clear();
		this.appsStore.clear();
		this.issueStore.clear();
		super.clearInput();
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
		}
	}

	override focus(): void {
		super.focus();
		this.description?.focus();
	}

	/**
	 * Applies options to the open form: a description or a draft replaces the form, an app is added to the selection.
	 */
	async showNewTask(options: INewTaskOptions = {}): Promise<void> {
		const input = this.input;

		if (!(input instanceof ActionPlatformNewTaskInput)) {
			return;
		}

		const replaces = !!(options.description || options.editTaskId || options.issue);

		if (!input.form) {
			input.form = this.freshForm(options);
		} else if (replaces && !(options.editTaskId && input.form.editing === options.editTaskId)) {
			if (this.isDirty(input.form) && !input.form.issue && !await this.confirmDiscard()) {
				this.focus();

				return;
			}

			input.form = this.freshForm(options);
		} else if (options.appKey && this.clonedApps().some(app => app.key === options.appKey)) {
			input.form.apps.add(options.appKey);
		}

		this.render();
		this.focus();
	}

	private async loadSession(): Promise<void> {
		this.signedIn = !!await this.platform.session();
		this.updateFooter();
	}

	private clonedApps(): IWorkspaceApp[] {
		return this.workspaces.apps().filter(app => this.workspaces.isCloned(app));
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

	private freshForm(options: INewTaskOptions): INewTaskForm {
		const defaults = this.detection.defaults();
		const task = options.editTaskId ? this.tasksService.get(options.editTaskId) : undefined;

		if (task) {
			return {
				editing: task.id,
				title: task.title,
				description: task.description,
				apps: new Set(task.apps.map(app => app.appKey ?? '').filter(Boolean)),
				appSearch: '',
				provider: task.apps[0]?.provider ?? defaults.provider ?? 'claude',
				model: task.apps[0]?.model ?? '',
				createIssue: task.createIssue !== false,
				advanced: false,
				collapsed: new Set(),
				scrollTop: 0,
			};
		}

		const cloned = this.clonedApps();
		const preselected = options.appKey && cloned.some(app => app.key === options.appKey)
			? [options.appKey]
			: cloned.length === 1 ? [cloned[0].key] : this.currentApps().map(app => app.key);

		return {
			title: options.issue?.title ?? '',
			issue: options.issue && options.appKey ? { ...options.issue, appKey: options.appKey } : undefined,
			description: options.description ?? '',
			apps: new Set(preselected),
			appSearch: '',
			provider: defaults.provider ?? 'claude',
			model: '',
			createIssue: defaults.createIssue,
			advanced: false,
			collapsed: new Set(),
			scrollTop: 0,
		};
	}

	private isDirty(form: INewTaskForm): boolean {
		const task = form.editing ? this.tasksService.get(form.editing) : undefined;

		if (task) {
			return form.title.trim() !== task.title || form.description.trim() !== task.description.trim();
		}

		return !!(form.title.trim() || form.description.trim());
	}

	private async confirmDuplicateIssue(taskId: string, issue: number): Promise<boolean> {
		const { confirmed } = await this.dialogService.confirm({
			message: localize('actionPlatform.newTask.confirmDuplicateIssue', "{0} already works on issue #{1}. Start another task on it?", taskId, issue),
			detail: localize('actionPlatform.newTask.confirmDuplicateIssueDetail', "Two tasks on the same issue share the same branch and worktree and can overwrite each other."),
			primaryButton: localize({ key: 'actionPlatform.newTask.startAnyway', comment: ['&& denotes a mnemonic'] }, "&&Start Anyway"),
		});

		return confirmed;
	}

	private async confirmDiscard(): Promise<boolean> {
		const { confirmed } = await this.dialogService.confirm({
			message: localize('actionPlatform.newTask.confirmDiscard', "Discard this task? The title, description and selections are lost."),
			primaryButton: localize({ key: 'actionPlatform.newTask.discard', comment: ['&& denotes a mnemonic'] }, "&&Discard"),
		});

		return confirmed;
	}

	private button(container: HTMLElement, classes: string, label: string, store: DisposableStore, run: () => unknown): HTMLButtonElement {
		const button = append(container, $(`button${classes}`)) as HTMLButtonElement;

		button.type = 'button';
		button.textContent = label;
		store.add(addDisposableListener(button, EventType.CLICK, e => {
			e.preventDefault();
			run();
		}));

		return button;
	}

	private render(): void {
		const form = this.form;

		if (!this.root || !form) {
			return;
		}

		const store = new DisposableStore();

		this.renderStore.value = store;
		clearNode(this.root);

		const scroll = append(this.root, $('.ap-nt-scroll'));
		const content = append(scroll, $('.ap-nt-content'));

		content.setAttribute('role', 'form');
		append(content, $('h1')).textContent = form.editing
			? localize('actionPlatform.newTask.editHeading', "Edit {0}", form.editing)
			: localize('actionPlatform.newTask.heading', "New task");
		content.setAttribute('aria-label', form.editing ? localize('actionPlatform.newTask.editHeading', "Edit {0}", form.editing) : localize('actionPlatform.newTask.heading', "New task"));

		const titleField = append(content, $('.ap-nt-field'));
		const titleLabel = append(titleField, $('label.ap-nt-label'));
		const title = append(titleField, $('input.ap-nt-input')) as HTMLInputElement;

		titleLabel.textContent = localize('actionPlatform.newTask.title', "Title (optional)");
		title.id = 'ap-nt-title';
		titleLabel.setAttribute('for', title.id);
		title.placeholder = localize('actionPlatform.newTask.titlePlaceholder', "Add title...");
		title.value = form.title;
		store.add(addDisposableListener(title, EventType.INPUT, () => form.title = title.value));

		this.issueHost = append(content, $('.ap-nt-field'));
		this.renderIssuePicker();

		if (form.issue) {
			const chip = append(content, $('.ap-nt-field.ap-nt-issue'));
			const text = append(chip, $('span.ap-nt-hint'));
			const clear = append(chip, $('button.ap-nt-link')) as HTMLButtonElement;

			text.textContent = localize('actionPlatform.newTask.existingIssue', "Working on existing issue #{0}. No new issue is created and the branch uses its number.", form.issue.number);
			clear.type = 'button';
			clear.textContent = localize('actionPlatform.newTask.detachIssue', "Detach");
			store.add(addDisposableListener(clear, EventType.CLICK, () => {
				form.issue = undefined;
				this.render();
			}));
		}

		const descriptionField = append(content, $('.ap-nt-field'));
		const descriptionLabel = append(descriptionField, $('label.ap-nt-label'));
		const description = this.description = append(descriptionField, $('textarea.ap-nt-textarea')) as HTMLTextAreaElement;

		descriptionLabel.textContent = localize('actionPlatform.newTask.description', "Description");
		description.id = 'ap-nt-description';
		descriptionLabel.setAttribute('for', description.id);
		description.placeholder = localize('actionPlatform.newTask.descriptionPlaceholder', "Describe the outcome you want to achieve...");
		description.value = form.description;
		store.add(addDisposableListener(description, EventType.INPUT, () => {
			form.description = description.value;
			this.showError(undefined);
		}));
		append(descriptionField, $('.ap-nt-hint')).textContent = isMacintosh
			? localize('actionPlatform.newTask.hintMac', "Cmd+Enter creates a draft \u00b7 Escape cancels")
			: localize('actionPlatform.newTask.hint', "Ctrl+Enter creates a draft \u00b7 Escape cancels");

		this.renderApplicationsSection(content, form, store);
		append(content, $('.ap-nt-divider'));
		this.renderAgentRow(content, form, store);
		this.renderFooter(this.root, store);

		store.add(addDisposableListener(this.root, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				e.preventDefault();
				this.cancel();
			} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				this.save(false);
			}
		}));
		store.add(addDisposableListener(scroll, EventType.SCROLL, () => form.scrollTop = scroll.scrollTop));
		scroll.scrollTop = form.scrollTop;
	}

	private renderApplicationsSection(content: HTMLElement, form: INewTaskForm, store: DisposableStore): void {
		const section = append(content, $('.ap-nt-section'));
		const header = append(section, $('.ap-nt-section-head'));

		this.countLabel = append(header, $('span.ap-nt-label'));
		append(header, $('span.ap-nt-spacer'));
		this.button(header, '.ap-nt-link', localize('actionPlatform.newTask.selectAll', "Select All"), store, () => {
			const visible = groupAppsByProject(this.appRows(), form.appSearch, form.apps).flatMap(group => group.apps.map(app => app.key));

			for (const key of visible) {
				form.apps.add(key);
			}

			this.renderApps();
		});
		this.button(header, '.ap-nt-link', localize('actionPlatform.newTask.clear', "Clear"), store, () => {
			form.apps.clear();
			this.renderApps();
		});

		const filter = append(section, $('input.ap-nt-input.ap-nt-filter')) as HTMLInputElement;

		filter.placeholder = localize('actionPlatform.newTask.filterApps', "Filter applications...");
		filter.setAttribute('aria-label', filter.placeholder);
		filter.value = form.appSearch;
		store.add(addDisposableListener(filter, EventType.INPUT, () => {
			form.appSearch = filter.value;
			this.renderApps();
		}));

		this.appsHost = append(section, $('.ap-nt-apps'));
		this.renderApps();
	}

	private appRows(): { key: string; projectName: string; appName: string; app: IWorkspaceApp }[] {
		return this.clonedApps().map(app => ({ key: app.key, projectName: app.project.name, appName: app.app.name, app }));
	}

	private updateCount(): void {
		const form = this.form;

		if (this.countLabel && form) {
			const count = this.clonedApps().filter(app => form.apps.has(app.key)).length;

			this.countLabel.textContent = localize('actionPlatform.newTask.applications', "Applications ({0} selected)", count);
		}
	}

	private renderIssuePicker(): void {
		const host = this.issueHost;
		const form = this.form;

		this.issueStore.clear();
		this.issueRequest++;

		if (!host || !form) {
			return;
		}

		clearNode(host);
		host.hidden = true;

		const app = !form.issue && form.apps.size === 1 ? this.clonedApps().find(candidate => candidate.key === [...form.apps][0]) : undefined;

		if (!app) {
			return;
		}

		const store = new DisposableStore();
		const request = this.issueRequest;
		const label = append(host, $('label.ap-nt-label'));
		const select = append(host, $('select.ap-nt-input')) as HTMLSelectElement;

		this.issueStore.value = store;
		host.hidden = false;
		label.textContent = localize('actionPlatform.newTask.pickIssue', "Existing issue (optional)");
		select.id = 'ap-nt-issue';
		label.setAttribute('for', select.id);
		select.disabled = true;
		select.add(new Option(localize('actionPlatform.newTask.issuesLoading', "Loading issues..."), ''));

		this.appIssues.list(app, CancellationToken.None).then(result => {
			if (request !== this.issueRequest) {
				return;
			}

			select.length = 0;
			select.add(new Option(result.error
				? localize('actionPlatform.newTask.issuesError', "Could not list issues: {0}", result.error)
				: result.issues.length ? localize('actionPlatform.newTask.issuesNone', "None, create a new issue as configured") : localize('actionPlatform.newTask.issuesEmpty', "No open issues in this app"), ''));

			for (const issue of result.issues) {
				select.add(new Option(`#${issue.number} ${issue.title}`, String(issue.number)));
			}

			select.disabled = !result.issues.length;
			store.add(addDisposableListener(select, EventType.CHANGE, () => {
				const picked = result.issues.find(issue => String(issue.number) === select.value);

				if (!picked) {
					return;
				}

				form.issue = { number: picked.number, url: picked.url, title: picked.title, appKey: app.key };
				form.title = form.title || picked.title;
				form.description = form.description || issueTaskDescription(picked);
				this.render();
			}));
		});
	}

	private renderApps(): void {
		const host = this.appsHost;
		const form = this.form;

		if (!host || !form) {
			return;
		}

		const store = new DisposableStore();
		const scrollTop = host.scrollTop;

		this.appsStore.value = store;
		clearNode(host);
		this.updateCount();

		const rows = this.appRows();

		if (!rows.length) {
			append(host, $('.ap-nt-empty')).textContent = localize('actionPlatform.newTask.noApps', "No cloned applications. Clone an app from the Workspaces page first.");

			return;
		}

		const groups = groupAppsByProject(rows, form.appSearch, form.apps);

		if (!groups.length) {
			append(host, $('.ap-nt-empty')).textContent = localize('actionPlatform.newTask.noMatch', "No applications match \"{0}\".", form.appSearch.trim());

			return;
		}

		for (const group of groups) {
			const keys = group.apps.map(app => app.key);
			const section = append(host, $('.ap-nt-group'));
			const head = append(section, $('.ap-nt-group-head'));
			const collapsed = form.collapsed.has(group.project);
			const toggle = append(head, $(`button.ap-nt-icon-button${ThemeIcon.asCSSSelector(collapsed ? Codicon.chevronRight : Codicon.chevronDown)}`)) as HTMLButtonElement;
			const label = append(head, $('label.ap-nt-check.ap-nt-group-label'));
			const box = append(label, $('input')) as HTMLInputElement;
			const counter = append(head, $('span.ap-nt-muted'));
			const sync = () => {
				const state = selectionState(keys, form.apps);

				box.checked = state === 'all';
				box.indeterminate = state === 'some';
				counter.textContent = localize('actionPlatform.newTask.groupCount', "{0}/{1}", keys.filter(key => form.apps.has(key)).length, keys.length);
				this.updateCount();
			};

			toggle.type = 'button';
			toggle.setAttribute('aria-expanded', String(!collapsed));
			toggle.setAttribute('aria-label', collapsed
				? localize('actionPlatform.newTask.expand', "Expand {0}", group.project)
				: localize('actionPlatform.newTask.collapse', "Collapse {0}", group.project));
			store.add(addDisposableListener(toggle, EventType.CLICK, () => {
				if (collapsed) {
					form.collapsed.delete(group.project);
				} else {
					form.collapsed.add(group.project);
				}

				this.renderApps();
			}));
			box.type = 'checkbox';
			append(label, $('span.ap-nt-group-name')).textContent = group.project;
			sync();
			store.add(addDisposableListener(box, EventType.CHANGE, () => {
				const select = selectionState(keys, form.apps) !== 'all';

				for (const key of keys) {
					if (select) {
						form.apps.add(key);
					} else {
						form.apps.delete(key);
					}
				}

				this.renderApps();
				this.renderIssuePicker();
			}));

			if (collapsed) {
				continue;
			}

			const grid = append(section, $('.ap-nt-grid'));

			grid.setAttribute('role', 'group');
			grid.setAttribute('aria-label', group.project);

			for (const row of group.apps) {
				const item = append(grid, $('label.ap-nt-check.ap-nt-app'));
				const check = append(item, $('input')) as HTMLInputElement;
				const name = append(item, $('span.ap-nt-app-name'));

				check.type = 'checkbox';
				check.checked = form.apps.has(row.key);
				name.textContent = row.appName;
				store.add(this.hoverService.setupDelayedHover(item, { content: `${group.project} / ${row.appName}` }));
				store.add(addDisposableListener(check, EventType.CHANGE, () => {
					if (check.checked) {
						form.apps.add(row.key);
					} else {
						form.apps.delete(row.key);
					}

					sync();
					this.renderIssuePicker();
				}));
			}
		}

		host.scrollTop = scrollTop;
	}

	private renderAgentRow(content: HTMLElement, form: INewTaskForm, store: DisposableStore): void {
		const row = append(content, $('.ap-nt-agent-row'));
		const agentLabel = append(row, $('label.ap-nt-label'));
		const agent = append(row, $('select.ap-nt-select')) as HTMLSelectElement;
		const defaults = this.detection.defaults();

		agentLabel.textContent = localize('actionPlatform.newTask.agent', "Agent");
		agent.id = 'ap-nt-agent';
		agentLabel.setAttribute('for', agent.id);

		for (const id of AGENT_CLIS) {
			const option = append(agent, $('option')) as HTMLOptionElement;

			option.value = id;
			option.textContent = id === defaults.provider ? localize('actionPlatform.newTask.agentDefault', "{0} (default)", id) : id;
			option.selected = id === form.provider;
		}

		append(row, $('span.ap-nt-separator'));

		const issueLabel = append(row, $('label.ap-nt-check'));
		const issue = append(issueLabel, $('input')) as HTMLInputElement;

		issue.type = 'checkbox';
		issue.checked = form.createIssue && !form.issue;
		issue.disabled = !!form.issue;
		append(issueLabel, $('span')).textContent = localize('actionPlatform.newTask.createIssue', "Create Platform Issue");

		const warning = append(content, $('.ap-nt-hint.ap-nt-warning'));

		warning.textContent = localize('actionPlatform.newTask.noIssueWarning', "The platform git-flow check expects an issue number in the branch name.");
		warning.hidden = form.createIssue;
		store.add(addDisposableListener(issue, EventType.CHANGE, () => {
			form.createIssue = issue.checked;
			warning.hidden = form.createIssue;
		}));

		const details = append(content, $('details.ap-nt-advanced')) as HTMLDetailsElement;

		details.open = form.advanced;
		append(details, $('summary')).textContent = localize('actionPlatform.newTask.advanced', "Advanced options");

		const modelField = append(details, $('.ap-nt-field'));
		const modelLabel = append(modelField, $('label.ap-nt-label'));
		const model = append(modelField, $('input.ap-nt-input')) as HTMLInputElement;
		const modelPlaceholder = () => defaults.models[form.provider] ?? localize('actionPlatform.newTask.modelDefault', "Agent default");

		modelLabel.textContent = localize('actionPlatform.newTask.model', "Model");
		model.id = 'ap-nt-model';
		modelLabel.setAttribute('for', model.id);
		model.placeholder = modelPlaceholder();
		model.value = form.model;
		store.add(addDisposableListener(model, EventType.INPUT, () => form.model = model.value));
		store.add(addDisposableListener(details, 'toggle', () => form.advanced = details.open));
		store.add(addDisposableListener(agent, EventType.CHANGE, () => {
			form.provider = agent.value as AgentCliId;
			model.placeholder = modelPlaceholder();
		}));
	}

	private renderFooter(root: HTMLElement, store: DisposableStore): void {
		const footer = append(root, $('.ap-nt-footer'));
		const left = append(footer, $('.ap-nt-footer-group'));

		this.errorLine = append(footer, $('.ap-nt-error'));
		this.errorLine.setAttribute('role', 'alert');

		const right = append(footer, $('.ap-nt-footer-group'));
		const cancel = this.button(left, '.ap-nt-btn', localize('actionPlatform.newTask.cancel', "Cancel"), store, () => this.cancel());
		const draft = this.button(left, '.ap-nt-btn', localize('actionPlatform.newTask.saveDraft', "Save Draft"), store, () => this.save(false));
		const send = this.button(right, '.ap-nt-btn.primary', localize('actionPlatform.newTask.send', "Approve and Send"), store, () => this.save(true));

		this.footerButtons = { cancel, draft, send };
		this.updateFooter();
	}

	private updateFooter(): void {
		if (!this.footerButtons) {
			return;
		}

		const { cancel, draft, send } = this.footerButtons;

		cancel.disabled = this.busy;
		draft.disabled = this.busy;
		send.disabled = this.busy || !this.signedIn;
		send.title = this.signedIn ? '' : localize('actionPlatform.newTask.signInToSend', "Sign in to send tasks.");
		send.classList.toggle('busy', this.busy);
		this.root?.setAttribute('aria-busy', String(this.busy));
	}

	private showError(message: string | undefined): void {
		if (this.errorLine) {
			this.errorLine.textContent = message ?? '';
		}
	}

	private async cancel(): Promise<void> {
		const input = this.input;
		const form = this.form;

		if (this.busy || !(input instanceof ActionPlatformNewTaskInput)) {
			return;
		}

		if (form && this.isDirty(form) && !await this.confirmDiscard()) {
			return;
		}

		input.form = undefined;
		await this.group.closeEditor(input);
	}

	private async save(send: boolean): Promise<void> {
		const input = this.input;
		const form = this.form;

		if (this.busy || !form || !(input instanceof ActionPlatformNewTaskInput)) {
			return;
		}

		if (!form.description.trim()) {
			this.showError(localize('actionPlatform.newTask.descriptionRequired', "Describe the outcome first."));
			this.description?.focus();

			return;
		}

		const duplicate = form.issue && !form.editing ? findTaskForIssue(this.tasksService.tasks, form.issue.url) : undefined;

		if (duplicate && !await this.confirmDuplicateIssue(duplicate.id, form.issue?.number ?? 0)) {
			return;
		}

		const apps = this.clonedApps().filter(app => form.apps.has(app.key) && (!form.issue || app.key === form.issue.appKey));
		const defaults = this.detection.defaults();
		const model = form.model.trim() || defaults.models[form.provider];
		const lanes = apps.map(app => draftLane({ appId: app.app.id, appName: app.app.name, appKey: app.key }, form.provider, model));

		if (send && !lanes.length) {
			this.showError(localize('actionPlatform.newTask.pickApp', "Pick at least one application."));

			return;
		}

		this.busy = true;
		this.showError(undefined);
		this.updateFooter();

		try {
			let id: string;

			if (form.editing) {
				const task = await this.tasksService.update(form.editing, task => ({ ...task, description: form.description.trim(), title: form.title.trim() || task.title, apps: lanes, createIssue: task.issue ? task.createIssue : form.createIssue }));

				id = task.id;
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
					createIssue: form.issue ? false : form.createIssue,
					issue: form.issue ? { number: form.issue.number, url: form.issue.url } : undefined,
				});

				id = task.id;
			}

			input.form = this.freshForm({});

			if (this.input === input) {
				this.render();
			}

			if (send) {
				await this.commandService.executeCommand(ActionPlatformTaskCommands.Send, [id]);
			}

			await this.commandService.executeCommand(ActionPlatformTaskCommands.Open, id);
		} catch (err) {
			this.showError(toErrorMessage(err));
		} finally {
			this.busy = false;
			this.updateFooter();
		}
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformNewTaskEditor, ActionPlatformNewTaskEditor.ID, localize('actionPlatform.newTaskEditor', "Action Platform New Task")),
	[new SyncDescriptor(ActionPlatformNewTaskInput)]
);

class ActionPlatformNewTaskInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(): ActionPlatformNewTaskInput {
		return newTaskInput();
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformNewTaskInput.ID, ActionPlatformNewTaskInputSerializer);

/**
 * Opens the New Task page, or focuses it when it is already open, and applies the options to its form.
 */
export async function openNewTask(editorService: IEditorService, options: INewTaskOptions = {}): Promise<void> {
	const pane = await editorService.openEditor(newTaskInput(), { pinned: true });

	if (pane instanceof ActionPlatformNewTaskEditor) {
		await pane.showNewTask(options);
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformTaskCommands.NewTask, title: localize2('actionPlatform.newTask', "New Task"), category: localize2('actionPlatform.category', "Action Platform"), f1: true, icon: Codicon.add });
	}

	async run(accessor: ServicesAccessor, options?: INewTaskOptions): Promise<void> {
		const value = options && typeof options === 'object' ? options : {};

		await openNewTask(accessor.get(IEditorService), {
			appKey: typeof value.appKey === 'string' ? value.appKey : undefined,
			description: typeof value.description === 'string' ? value.description : undefined,
			editTaskId: typeof value.editTaskId === 'string' ? value.editTaskId : undefined,
			issue: value.issue && typeof value.issue.number === 'number' && typeof value.issue.url === 'string' ? { number: value.issue.number, url: value.issue.url, title: typeof value.issue.title === 'string' ? value.issue.title : '' } : undefined,
		});
	}
});
