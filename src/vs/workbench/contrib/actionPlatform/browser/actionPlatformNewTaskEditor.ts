/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTasks.css';
import './media/actionPlatformTaskList.css';
import './media/actionPlatformInitiatives.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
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
import { buildPipeline, DEFAULT_PIPELINE_PRESET, defaultPipelinePreset } from '../common/actionPlatformNewTaskPipeline.js';
import { draftLane, findTaskForIssue, LaneStage, PipelinePreset } from '../common/actionPlatformTasks.js';
import { applyLaneOrder, ILaneOrderChoice, laneOrderError } from '../common/actionPlatformNewTaskInitiative.js';
import { IApplicationRow, initialExpansion, IFormOrigin, IIssueInput, IssueNotice, isFormEdited, issueSwitchAction, planIssueApplications, RequestTracker } from '../common/actionPlatformNewTaskForm.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { ActionPlatformTaskCommands, INewTaskOptions } from './actionPlatformTasksEditor.js';
import { IActionPlatformAppIssues } from './actionPlatformAppIssues.js';
import { NewTaskActionBar } from './actionPlatformNewTaskActionBar.js';
import { IApplicationSelection, NewTaskApplicationSelector } from './actionPlatformNewTaskApplications.js';
import { IPipelineSelection, NewTaskPipelineSelector } from './actionPlatformNewTaskPipeline.js';
import { NewTaskDescriptionEditor } from './actionPlatformNewTaskDescription.js';
import { IInitiativeSelection, NewTaskInitiativeSelector, NewTaskOrderSelector } from './actionPlatformNewTaskInitiative.js';
import { NewTaskSourceBadge } from './actionPlatformNewTaskSourceBadge.js';
import { IActionPlatformInitiativesService } from './actionPlatformInitiativesService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

const newTaskIcon = registerIcon('action-platform-new-task-icon', Codicon.add, localize('actionPlatform.newTaskIcon', "Icon of the Action Platform New Task page."));

const EXPANDED_GROUPS_KEY = 'actionPlatform.newTask.expandedGroups';

interface IPendingIssue extends IIssueInput {
	readonly appKey?: string;
	readonly repoUrl?: string;
}

interface INewTaskForm {
	editing?: string;
	title: string;
	description: string;
	selection: IApplicationSelection;
	pipeline: IPipelineSelection;
	initiative: IInitiativeSelection;
	order: Map<string, ILaneOrderChoice>;
	provider: AgentCliId;
	model: string;
	createIssue: boolean;
	issue?: { number: number; url: string; title: string; appKey: string };
	origin?: IFormOrigin;
	pendingIssue?: IPendingIssue;
	notice?: IssueNotice;
	candidates: string[];
	ready: boolean;
	advanced: boolean;
	scrollTop: number;
}

function newSelection(apps: readonly string[]): IApplicationSelection {
	return { apps: new Set(apps), search: '', showSelected: false, expanded: new Set(), fromIssueKey: undefined, touched: false };
}

function newPipeline(preset: PipelinePreset = DEFAULT_PIPELINE_PRESET, ask: readonly LaneStage[] = []): IPipelineSelection {
	return { preset, ask: new Set(ask) };
}

function newInitiative(id?: string): IInitiativeSelection {
	return { choice: id ? 'existing' : 'standalone', id: id ?? '', name: '' };
}

function noticeText(notice: IssueNotice | undefined): string | undefined {
	switch (notice) {
		case 'none': return localize('actionPlatform.newTask.noMatchingApp', "No matching application found for this repository.");
		case 'notCloned': return localize('actionPlatform.newTask.matchNotCloned', "The application of this repository is not cloned yet. Clone it from the Workspaces page.");
		default: return undefined;
	}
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
	private issueHost: HTMLElement | undefined;
	private readonly issueRequests = new RequestTracker();
	private readonly openRequests = new RequestTracker();
	private readonly issueStore = this._register(new MutableDisposable<DisposableStore>());
	private description: NewTaskDescriptionEditor | undefined;
	private descriptionError: HTMLElement | undefined;
	private selector: NewTaskApplicationSelector | undefined;
	private initiativeSelector: NewTaskInitiativeSelector | undefined;
	private orderSelector: NewTaskOrderSelector | undefined;
	private actionBar: NewTaskActionBar | undefined;
	private rowsCache: IApplicationRow[] | undefined;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private busy: 'draft' | 'send' | undefined;
	private signedIn = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IActionPlatformTasksService private readonly tasksService: IActionPlatformTasksService,
		@IActionPlatformInitiativesService private readonly initiatives: IActionPlatformInitiativesService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformAppIssues private readonly appIssues: IActionPlatformAppIssues,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@ICommandService private readonly commandService: ICommandService,
		@IDialogService private readonly dialogService: IDialogService,
		@IHoverService private readonly hoverService: IHoverService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IMarkdownRendererService private readonly markdownRenderer: IMarkdownRendererService,
	) {
		super(ActionPlatformNewTaskEditor.ID, group, telemetryService, themeService, storage);
	}

	private get form(): INewTaskForm | undefined {
		return this.input instanceof ActionPlatformNewTaskInput ? this.input.form : undefined;
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks.ap-nt'));
		this._register(this.workspaces.onDidChange(() => this.onWorkspacesChanged()));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this._register(this.backend.onDidChange(() => this.loadSession()));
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
		this.issueStore.clear();
		this.issueRequests.invalidate();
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
	 * Applies options to the open form: an issue, a description or a draft replaces the form (asking first when the user edited it), an app is added to the selection.
	 */
	async showNewTask(options: INewTaskOptions = {}): Promise<void> {
		const input = this.input;

		if (!(input instanceof ActionPlatformNewTaskInput)) {
			return;
		}

		const form = input.form;
		const request = this.openRequests.begin();
		const replaces = !!(options.description || options.editTaskId || options.issue);
		const sameIssue = !!options.issue && form?.issue?.url === options.issue.url && !options.editTaskId;
		const sameDraft = !!options.editTaskId && form?.editing === options.editTaskId;

		if (!form) {
			input.form = this.freshForm(options);
		} else if (replaces && !sameIssue && !sameDraft) {
			if (issueSwitchAction(form, form.origin) === 'confirm' && !await this.confirmDiscard()) {
				this.focus();

				return;
			}

			if (!this.openRequests.isCurrent(request) || this.input !== input) {
				return;
			}

			input.form = this.freshForm(options);
		} else if (options.initiativeId && this.initiatives.get(options.initiativeId) && !options.issue) {
			form.initiative = newInitiative(options.initiativeId);

			if (options.appKey && this.clonedApps().some(app => app.key === options.appKey)) {
				form.selection.apps.add(options.appKey);
				form.selection.touched = true;
			}
		} else if (options.appKey && !options.issue && this.clonedApps().some(app => app.key === options.appKey)) {
			form.selection.apps.add(options.appKey);
			form.selection.touched = true;
		}

		this.render();
		this.focus();
	}

	private async loadSession(): Promise<void> {
		this.signedIn = await this.backend.isConnected();
		this.updateBar();
	}

	private clonedApps(): IWorkspaceApp[] {
		return this.workspaces.apps().filter(app => this.workspaces.isCloned(app));
	}

	private rows(): IApplicationRow[] {
		this.rowsCache ??= this.clonedApps().map(app => ({ key: app.key, projectName: app.project.name, appName: app.app.name, repository: app.app.url }));

		return this.rowsCache;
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

	private persistedExpansion(): string[] | undefined {
		try {
			const value: unknown = JSON.parse(this.storage.get(EXPANDED_GROUPS_KEY, StorageScope.PROFILE) ?? 'null');

			return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined;
		} catch {
			return undefined;
		}
	}

	private persistExpansion(form: INewTaskForm): void {
		if (!form.issue && !form.editing) {
			this.storage.store(EXPANDED_GROUPS_KEY, JSON.stringify([...form.selection.expanded]), StorageScope.PROFILE, StorageTarget.USER);
		}
	}

	private freshForm(options: INewTaskOptions): INewTaskForm {
		const defaults = this.detection.defaults();
		const task = options.editTaskId ? this.tasksService.get(options.editTaskId) : undefined;
		const initiative = newInitiative(task?.initiativeId ?? (options.initiativeId && this.initiatives.get(options.initiativeId) ? options.initiativeId : undefined));
		const base = { ready: false, advanced: false, scrollTop: 0, candidates: [], initiative, order: new Map<string, ILaneOrderChoice>() };
		let form: INewTaskForm;

		if (task) {
			form = {
				...base,
				editing: task.id,
				title: task.title,
				description: task.description,
				selection: newSelection(task.apps.map(app => app.appKey ?? '').filter(Boolean)),
				pipeline: newPipeline(task.pipeline?.preset, task.pipeline?.ask),
				provider: task.apps[0]?.provider ?? defaults.provider ?? 'claude',
				model: task.apps[0]?.model ?? '',
				createIssue: task.createIssue !== false,
				origin: { title: task.title, description: task.description },
				order: new Map(task.apps.flatMap(app => app.after && app.appKey ? [[app.appKey, { afterKey: app.after.appKey, stage: app.after.stage ?? LaneStage.Merged }] as const] : [])),
			};
		} else if (options.issue) {
			form = {
				...base,
				title: options.issue.title,
				description: options.description ?? '',
				selection: newSelection([]),
				pipeline: newPipeline(defaultPipelinePreset(defaults.autoDeploy)),
				provider: defaults.provider ?? 'claude',
				model: '',
				createIssue: defaults.createIssue,
				issue: { ...options.issue, appKey: '' },
				origin: { title: options.issue.title, description: options.description ?? '' },
				pendingIssue: { ...options.issue, appKey: options.appKey, repoUrl: options.repoUrl },
			};
		} else {
			const cloned = this.clonedApps();
			const preselected = options.appKey && cloned.some(app => app.key === options.appKey)
				? [options.appKey]
				: cloned.length === 1 ? [cloned[0].key] : this.currentApps().map(app => app.key);

			form = {
				...base,
				title: '',
				description: options.description ?? '',
				selection: newSelection(preselected),
				pipeline: newPipeline(defaultPipelinePreset(defaults.autoDeploy)),
				provider: defaults.provider ?? 'claude',
				model: '',
				createIssue: defaults.createIssue,
				origin: options.description ? { title: '', description: options.description } : undefined,
			};
		}

		this.prepare(form);

		return form;
	}

	/**
	 * Resolves what depends on the loaded applications: the app of an issue and the open groups. Runs once, as soon as the applications are known.
	 */
	private prepare(form: INewTaskForm): void {
		if (form.ready || !this.workspaces.apps().length) {
			return;
		}

		const selection = form.selection;
		const pending = form.pendingIssue;

		form.ready = true;

		if (pending && form.issue) {
			const plan = planIssueApplications(
				pending,
				this.workspaces.apps().map(app => ({ key: app.key, url: app.app.url, cloned: this.workspaces.isCloned(app) })),
				pending.appKey,
				pending.repoUrl,
			);

			form.pendingIssue = undefined;
			form.notice = plan.notice;
			form.candidates = [...plan.candidates];
			form.issue.appKey = plan.selected[0] ?? '';
			selection.fromIssueKey = plan.selected[0];

			if (!selection.touched) {
				selection.apps.clear();

				for (const key of plan.selected) {
					selection.apps.add(key);
				}
			}
		}

		selection.expanded = initialExpansion(this.rows(), selection.apps, !!pending, this.persistedExpansion());
	}

	private onWorkspacesChanged(): void {
		const form = this.form;

		this.rowsCache = undefined;

		if (!form || !this.selector) {
			return;
		}

		const wasReady = form.ready;

		this.prepare(form);
		this.selector.setLoading(this.workspaces.loading && !this.rows().length);
		this.selector.setRows(this.rows());

		if (!wasReady && form.ready) {
			this.showIssueState(form);
		}
	}

	private showIssueState(form: INewTaskForm): void {
		this.selector?.setNotice(noticeText(form.notice));
		this.selector?.setCandidates(form.candidates);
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

	private render(): void {
		const form = this.form;

		if (!this.root || !form) {
			return;
		}

		const store = new DisposableStore();
		const heading = form.editing
			? localize('actionPlatform.newTask.editHeading', "Edit {0}", form.editing)
			: localize('actionPlatform.newTask.heading', "New task");

		this.renderStore.value = store;
		clearNode(this.root);
		this.prepare(form);

		const scroll = append(this.root, $('.ap-nt-scroll'));
		const content = append(scroll, $('.ap-nt-content'));

		content.setAttribute('role', 'form');
		content.setAttribute('aria-label', heading);

		const header = append(content, $('.ap-nt-header'));

		append(header, $('h1')).textContent = heading;

		if (form.issue) {
			store.add(new NewTaskSourceBadge(header, form.issue, this.hoverService, this.openerService));
		}

		const titleField = append(content, $('.ap-nt-field'));
		const titleLabel = append(titleField, $('label.ap-nt-label'));
		const title = append(titleField, $<HTMLInputElement>('input.ap-nt-input'));

		titleLabel.textContent = localize('actionPlatform.newTask.title', "Title (optional)");
		title.id = 'ap-nt-title';
		titleLabel.setAttribute('for', title.id);
		title.placeholder = localize('actionPlatform.newTask.titlePlaceholder', "Add title...");
		title.value = form.title;
		store.add(addDisposableListener(title, EventType.INPUT, () => form.title = title.value));

		this.initiativeSelector = store.add(new NewTaskInitiativeSelector(content, form.initiative, this.initiatives, this.tasksService, () => this.updateBar()));
		this.issueHost = append(content, $('.ap-nt-field'));
		this.renderIssuePicker();

		if (form.issue) {
			const chip = append(content, $('.ap-nt-field.ap-nt-issue'));
			const text = append(chip, $('span.ap-nt-hint'));
			const clear = append(chip, $<HTMLButtonElement>('button.ap-nt-link'));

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

		descriptionLabel.textContent = localize('actionPlatform.newTask.description', "Description");
		descriptionLabel.setAttribute('for', 'ap-nt-description');

		const description = this.description = store.add(new NewTaskDescriptionEditor(descriptionField, form.description, this.hoverService, this.markdownRenderer));

		this.descriptionError = append(descriptionField, $('.ap-nt-field-error'));
		this.descriptionError.setAttribute('role', 'alert');
		store.add(description.onDidChange(value => {
			form.description = value;
			this.showDescriptionError(undefined);
		}));

		this.renderApplications(content, form, store);
		this.orderSelector = store.add(new NewTaskOrderSelector(content, form.order, () => this.updateBar()));
		this.orderSelector.setLanes(this.selectedLanes(form));
		store.add(new NewTaskPipelineSelector(content, form.pipeline));
		append(content, $('.ap-nt-divider'));
		this.renderAgentRow(content, form, store);

		this.actionBar = store.add(new NewTaskActionBar(this.root, {
			cancel: () => this.cancel(),
			saveDraft: () => this.save(false),
			send: () => this.save(true),
		}));
		this.updateBar();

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

	private renderApplications(content: HTMLElement, form: INewTaskForm, store: DisposableStore): void {
		const selector = this.selector = store.add(new NewTaskApplicationSelector(content, form.selection, {
			didChangeSelection: () => {
				this.selector?.setError(undefined);
				this.orderSelector?.setLanes(this.selectedLanes(form));
				this.updateBar();
				this.renderIssuePicker();
			},
			didToggleGroup: () => this.persistExpansion(form),
			chooseCandidate: key => this.chooseCandidate(form, key),
		}, this.hoverService));

		selector.setLoading(this.workspaces.loading && !this.rows().length);
		selector.setRows(this.rows());
		this.showIssueState(form);
	}

	private chooseCandidate(form: INewTaskForm, key: string): void {
		const selection = form.selection;
		const row = this.rows().find(candidate => candidate.key === key);

		selection.apps.clear();
		selection.apps.add(key);
		selection.fromIssueKey = key;
		selection.touched = true;

		if (row) {
			selection.expanded.add(row.projectName);
		}

		if (form.issue) {
			form.issue.appKey = key;
		}

		form.candidates = [];
		form.notice = undefined;
		this.selector?.setRows(this.rows());
		this.showIssueState(form);
		this.orderSelector?.setLanes(this.selectedLanes(form));
		this.updateBar();
		this.renderIssuePicker();
	}

	private renderIssuePicker(): void {
		const host = this.issueHost;
		const form = this.form;

		this.issueStore.clear();

		const request = this.issueRequests.begin();

		if (!host || !form) {
			return;
		}

		clearNode(host);
		host.hidden = true;

		const app = !form.issue && form.selection.apps.size === 1 ? this.clonedApps().find(candidate => candidate.key === [...form.selection.apps][0]) : undefined;

		if (!app) {
			return;
		}

		const store = new DisposableStore();
		const label = append(host, $('label.ap-nt-label'));
		const select = append(host, $<HTMLSelectElement>('select.ap-nt-input'));

		this.issueStore.value = store;
		host.hidden = false;
		label.textContent = localize('actionPlatform.newTask.pickIssue', "Existing issue (optional)");
		select.id = 'ap-nt-issue';
		label.setAttribute('for', select.id);
		select.disabled = true;
		select.add(new Option(localize('actionPlatform.newTask.issuesLoading', "Loading issues..."), ''));

		this.appIssues.list(app, CancellationToken.None).then(result => {
			if (!this.issueRequests.isCurrent(request)) {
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
				form.description = form.description || picked.body;
				this.render();
			}));
		});
	}

	private renderAgentRow(content: HTMLElement, form: INewTaskForm, store: DisposableStore): void {
		const row = append(content, $('.ap-nt-agent-row'));
		const agentLabel = append(row, $('label.ap-nt-label'));
		const agent = append(row, $<HTMLSelectElement>('select.ap-nt-select'));
		const defaults = this.detection.defaults();

		agentLabel.textContent = localize('actionPlatform.newTask.agent', "Agent");
		agent.id = 'ap-nt-agent';
		agentLabel.setAttribute('for', agent.id);

		for (const id of AGENT_CLIS) {
			const option = append(agent, $<HTMLOptionElement>('option'));

			option.value = id;
			option.textContent = id === defaults.provider ? localize('actionPlatform.newTask.agentDefault', "{0} (default)", id) : id;
			option.selected = id === form.provider;
		}

		append(row, $('span.ap-nt-separator'));

		const issueLabel = append(row, $('label.ap-nt-check'));
		const issue = append(issueLabel, $<HTMLInputElement>('input'));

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

		const details = append(content, $<HTMLDetailsElement>('details.ap-nt-advanced'));

		details.open = form.advanced;
		append(details, $('summary')).textContent = localize('actionPlatform.newTask.advanced', "Advanced options");

		const modelField = append(details, $('.ap-nt-field'));
		const modelLabel = append(modelField, $('label.ap-nt-label'));
		const model = append(modelField, $<HTMLInputElement>('input.ap-nt-input'));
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

	private selectedLanes(form: INewTaskForm): { key: string; name: string }[] {
		return this.clonedApps().filter(app => form.selection.apps.has(app.key)).map(app => ({ key: app.key, name: app.app.name }));
	}

	private orderError(form: INewTaskForm): string | undefined {
		const lanes = this.selectedLanes(form).map(lane => draftLane({ appId: lane.key, appName: lane.name, appKey: lane.key }, form.provider));

		return laneOrderError(lanes, form.order);
	}

	private updateBar(): void {
		const form = this.form;
		const orderError = form ? this.orderError(form) : undefined;

		this.orderSelector?.setError(orderError);
		this.actionBar?.setState({
			busy: this.busy,
			canSend: this.signedIn && !orderError,
			sendBlockedReason: orderError ?? localize('actionPlatform.newTask.signInToSend', "Sign in to send tasks."),
		});
	}

	private initiativeError(form: INewTaskForm): string | undefined {
		const selection = form.initiative;

		if (selection.choice === 'existing' && (!selection.id || !this.initiatives.get(selection.id))) {
			return localize('actionPlatform.newTask.initiativeRequired', "Choose an initiative.");
		}

		return selection.choice === 'new' && !selection.name.trim() ? localize('actionPlatform.newTask.initiativeNameRequired', "Name the new initiative.") : undefined;
	}

	private async resolveInitiative(form: INewTaskForm, apps: readonly IWorkspaceApp[]): Promise<string | undefined> {
		const selection = form.initiative;

		if (selection.choice === 'existing') {
			return selection.id;
		}

		if (selection.choice === 'new') {
			const created = await this.initiatives.create({ name: selection.name, description: '', organizationId: apps[0]?.organization.id ?? '', projectId: apps[0]?.project.id ?? '' });

			form.initiative = newInitiative(created.id);

			return created.id;
		}

		return undefined;
	}

	private showDescriptionError(message: string | undefined): void {
		if (this.descriptionError) {
			this.descriptionError.textContent = message ?? '';
		}

		this.actionBar?.showMessage(undefined);
	}

	private async cancel(): Promise<void> {
		const input = this.input;
		const form = this.form;

		if (this.busy || !(input instanceof ActionPlatformNewTaskInput)) {
			return;
		}

		if (form && isFormEdited(form, form.origin) && !await this.confirmDiscard()) {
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
			this.showDescriptionError(localize('actionPlatform.newTask.descriptionRequired', "Describe the outcome first."));
			this.description?.focus();

			return;
		}

		const duplicate = form.issue && !form.editing ? findTaskForIssue(this.tasksService.tasks, form.issue.url) : undefined;

		if (duplicate && !await this.confirmDuplicateIssue(duplicate.id, form.issue?.number ?? 0)) {
			return;
		}

		const selected = this.clonedApps().filter(app => form.selection.apps.has(app.key));

		if (form.issue && !form.issue.appKey && selected.length > 1) {
			this.selector?.setError(localize('actionPlatform.newTask.issueOneApp', "An issue belongs to one application. Select only one."));

			return;
		}

		if (form.issue && !form.issue.appKey && selected.length === 1) {
			form.issue.appKey = selected[0].key;
		}

		const issueKey = form.issue?.appKey;
		const apps = issueKey ? selected.filter(app => app.key === issueKey) : selected;
		const defaults = this.detection.defaults();
		const model = form.model.trim() || defaults.models[form.provider];
		const lanes = applyLaneOrder(apps.map(app => draftLane({ appId: app.app.id, appName: app.app.name, appKey: app.key }, form.provider, model)), form.order);
		const orderError = laneOrderError(lanes, form.order);
		const initiativeError = this.initiativeError(form);

		if (send && !lanes.length) {
			this.selector?.setError(localize('actionPlatform.newTask.pickApp', "Select at least one application."));

			return;
		}

		if (orderError || initiativeError) {
			this.orderSelector?.setError(orderError);
			this.initiativeSelector?.setError(initiativeError);

			return;
		}

		const pipeline = buildPipeline(form.pipeline.preset, [...form.pipeline.ask]);

		this.busy = send ? 'send' : 'draft';
		this.actionBar?.showMessage(undefined);
		this.selector?.setError(undefined);
		this.updateBar();

		try {
			let id: string;
			const initiativeId = await this.resolveInitiative(form, apps);

			if (form.editing) {
				const task = await this.tasksService.update(form.editing, task => ({ ...task, initiativeId, description: form.description.trim(), title: form.title.trim() || task.title, apps: lanes, createIssue: task.issue ? task.createIssue : form.createIssue, pipeline: task.pipeline ? pipeline : undefined }));

				id = task.id;
			} else {
				const session = await this.platform.session();
				const task = await this.tasksService.create({
					description: form.description,
					title: form.title,
					organizationId: apps[0]?.organization.id ?? '',
					projectId: apps[0]?.project.id ?? '',
					apps: lanes,
					initiativeId,
					createdBy: session?.account.label ?? 'local',
					defaults,
					createIssue: form.issue ? false : form.createIssue,
					pipeline,
					issue: form.issue ? { number: form.issue.number, url: form.issue.url } : undefined,
				});

				id = task.id;
			}

			input.form = this.freshForm({});

			if (this.input === input) {
				this.render();

				if (!send) {
					this.actionBar?.showMessage(localize('actionPlatform.newTask.draftSaved', "Draft saved."), 'ok');
				}
			}

			if (send) {
				await this.commandService.executeCommand(ActionPlatformTaskCommands.Send, [id]);
			}

			await this.commandService.executeCommand(ActionPlatformTaskCommands.Open, id);
		} catch (err) {
			this.actionBar?.showMessage(toErrorMessage(err));
		} finally {
			this.busy = undefined;
			this.updateBar();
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
			initiativeId: typeof value.initiativeId === 'string' ? value.initiativeId : undefined,
			issue: value.issue && typeof value.issue.number === 'number' && typeof value.issue.url === 'string' ? { number: value.issue.number, url: value.issue.url, title: typeof value.issue.title === 'string' ? value.issue.title : '' } : undefined,
		});
	}
});
