/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformWorkspaces.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType, getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { toAction } from '../../../../base/common/actions.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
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
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { ActionPlatformCommands } from '../common/actionPlatform.js';
import { ActionPlatformWorkspaceSettings, AppSyncStatus } from '../common/actionPlatformWorkspaces.js';
import {
	AppAction,
	appAction,
	clonedCount,
	initials,
	organizationRootLabel,
	SelectionState,
	selectionState,
	syncProgress,
	toggledSelection,
	visibleApps,
	WorkspaceFilter,
} from '../common/actionPlatformWorkspacesPage.js';
import { ACTION_PLATFORM_OPEN_APP_COMMAND } from './actionPlatformAppEditor.js';
import { IActionPlatformSession } from './actionPlatformAuthenticationProvider.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp, IWorkspaceOrganization } from './actionPlatformWorkspaces.js';
import {
	ACTION_PLATFORM_VIEW_CONTAINER_ID,
	ACTION_PLATFORM_WORKSPACES_VIEW_ID,
	ActionPlatformWorkspaceCommands,
	appHandle,
	statusLabel,
} from './actionPlatformWorkspacesView.js';

export const ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND = 'actionPlatform.openWorkspaces';

const workspacesEditorIcon = registerIcon('action-platform-workspaces-editor-icon', Codicon.rocket, localize('actionPlatform.workspacesEditorIcon', "Icon of the Action Platform Workspaces editor."));

const enum PageTab {
	Projects = 'projects',
	Settings = 'settings',
}

export class ActionPlatformWorkspacesInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformWorkspaces';

	readonly resource = undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformWorkspacesInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof ActionPlatformWorkspacesInput;
	}

	override getName(): string {
		return localize('actionPlatform.workspacesEditorName', "Action Platform Workspaces");
	}

	override getIcon(): ThemeIcon {
		return workspacesEditorIcon;
	}

	override async resolve(): Promise<null> {
		return null;
	}
}

interface ISettingRow {
	readonly key: ActionPlatformWorkspaceSettings;
	readonly title: string;
	readonly text: string;
}

export class ActionPlatformWorkspacesEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformWorkspaces';

	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private root: HTMLElement | undefined;
	private session: IActionPlatformSession | undefined;
	private organizationId: string | undefined;
	private tab = PageTab.Projects;
	private query = '';
	private filter = WorkspaceFilter.All;
	private progress: { done: number; total: number } | undefined;
	private listContainer: HTMLElement | undefined;
	private readonly focusTargets = new Map<string, HTMLElement>();
	private readonly listStore = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
	) {
		super(ActionPlatformWorkspacesEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-workspaces'));
		this._register(this.workspaces.onDidChange(() => this.render()));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('actionPlatform')) {
				this.render();
			}
		}));
		this.loadSession();
	}

	override async setInput(input: ActionPlatformWorkspacesInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.render();
	}

	override layout(dimension: Dimension): void {
		if (!this.root) {
			return;
		}

		this.root.style.height = `${dimension.height}px`;
		this.root.classList.toggle('narrow', dimension.width < 820);
	}

	override focus(): void {
		super.focus();

		const target = this.focusTargets.get('search') ?? this.focusTargets.values().next().value;

		target?.focus();
	}

	private async loadSession(): Promise<void> {
		this.session = await this.platform.session();
		this.render();
	}

	private get organizations(): readonly IWorkspaceOrganization[] {
		return this.workspaces.organizations;
	}

	private get current(): IWorkspaceOrganization | undefined {
		return this.organizations.find(o => o.organization.id === this.organizationId) ?? this.organizations[0];
	}

	private render(): void {
		if (!this.root) {
			return;
		}

		const focused = getActiveElement();
		const focusId = isHTMLElement(focused) && this.root.contains(focused) ? focused.dataset.focus : undefined;
		const store = new DisposableStore();

		this.renderStore.value = store;
		this.listContainer = undefined;
		this.focusTargets.clear();
		clearNode(this.root);
		this.renderStrip(this.root);

		const body = append(this.root, $('.ap-ws-body'));
		const organization = this.current;

		if (!this.session || !organization) {
			this.renderRail(body, store);
			this.renderEmptyMain(body, store);
		} else {
			this.renderRail(body, store);
			this.renderMain(body, organization, store);
		}

		if (focusId) {
			this.focusTargets.get(focusId)?.focus();
		}
	}

	private renderStrip(container: HTMLElement): void {
		const strip = append(container, $('.ap-ws-strip'));
		const dot = append(strip, $('span.ap-ws-dot'));

		dot.classList.toggle('off', !this.session);

		if (this.session) {
			const who = append(strip, $('span'));

			who.append(localize('actionPlatform.ws.signedInAs', "Signed in as "));
			append(who, $('b')).textContent = this.session.account.label;
			append(strip, $('span.ap-ws-muted')).textContent = this.session.server.replace(/^https?:\/\//, '');
		} else {
			append(strip, $('span')).textContent = localize('actionPlatform.ws.signedOut', "Not signed in");
		}

		append(strip, $('span.ap-ws-muted.ap-ws-end')).textContent = localize('actionPlatform.ws.brand', "Action Studio · Workspaces");
	}

	private renderRail(container: HTMLElement, store: DisposableStore): void {
		const rail = append(container, $('.ap-ws-rail'));

		append(rail, $('.ap-ws-label.ap-ws-rail-label')).textContent = localize('actionPlatform.ws.organizations', "Organizations");

		for (const entry of this.organizations) {
			const apps = entry.projects.flatMap(p => p.apps);
			const pageApps = apps.map(app => this.pageApp(app));
			const cloned = clonedCount(pageApps);
			const active = entry === this.current;
			const button = this.button(rail, `.ap-ws-org${active ? '.active' : ''}`, `org:${entry.organization.id}`, store, () => {
				this.organizationId = entry.organization.id;
				this.query = '';
				this.filter = WorkspaceFilter.All;
				this.render();
			});

			button.setAttribute('aria-pressed', String(active));
			append(button, $('span.ap-ws-initials')).textContent = initials(entry.organization.name);

			const text = append(button, $('span.ap-ws-org-text'));

			append(text, $('span.ap-ws-org-name')).textContent = entry.organization.name;
			append(text, $('span.ap-ws-org-summary')).textContent = entry.error ?? localize('actionPlatform.ws.clonedOf', "{0} of {1} cloned", cloned, apps.length);

			if (cloned > 0) {
				append(button, $('span.ap-ws-pill')).textContent = localize('actionPlatform.ws.workspacePill', "Workspace");
			}
		}

		append(rail, $('.ap-ws-hint')).textContent = localize('actionPlatform.ws.hint', "Each organization becomes its own workspace folder. Switch organizations without losing your clones.");

		const organization = this.current;

		if (organization) {
			const root = append(rail, $('.ap-ws-root'));

			root.append(localize('actionPlatform.ws.root', "Workspace root"));
			append(root, $('br'));
			append(root, $('span.ap-ws-mono')).textContent = this.rootLabel(organization);
		}
	}

	private renderEmptyMain(container: HTMLElement, store: DisposableStore): void {
		const main = append(container, $('.ap-ws-main'));
		const empty = append(main, $('.ap-ws-empty'));

		if (!this.session) {
			append(empty, $('div')).textContent = localize('actionPlatform.ws.signInText', "Sign in to see the organizations, projects and apps you can work on.");
			this.button(append(empty, $('.ap-ws-empty-actions')), '.ap-ws-btn.primary', 'signIn', store, () => this.commandService.executeCommand(ActionPlatformCommands.ShowWelcome)).textContent = localize('actionPlatform.ws.signIn', "Sign In");

			return;
		}

		empty.textContent = this.workspaces.loading
			? localize('actionPlatform.ws.loading', "Loading organizations…")
			: this.workspaces.error ?? localize('actionPlatform.ws.noOrganizations', "No organizations are available to this account.");
	}

	private renderMain(container: HTMLElement, organization: IWorkspaceOrganization, store: DisposableStore): void {
		const main = append(container, $('.ap-ws-main'));
		const apps = organization.projects.flatMap(p => p.apps);
		const keys = apps.map(app => app.key);
		const selected = apps.filter(app => this.workspaces.isSelected(app.key));
		const cloned = clonedCount(apps.map(app => this.pageApp(app)));
		const header = append(main, $('.ap-ws-header'));
		const title = append(header, $('.ap-ws-title-block'));

		append(title, $('.ap-ws-title')).textContent = organization.organization.name;
		append(title, $('.ap-ws-summary')).textContent = localize('actionPlatform.ws.summary', "{0} projects · {1} apps · {2} cloned on this machine", organization.projects.length, apps.length, cloned);

		const allSelected = selectionState(keys, key => this.workspaces.isSelected(key)) === SelectionState.All && keys.length > 0;

		this.button(header, '.ap-ws-btn', 'selectAll', store, () => this.workspaces.setSelected(keys, !allSelected)).textContent = allSelected
			? localize('actionPlatform.ws.clearSelection', "Clear selection")
			: localize('actionPlatform.ws.selectAll', "Select all apps");

		const sync = this.button(header, '.ap-ws-btn.primary', 'sync', store, () => this.syncApps(selected));

		sync.textContent = localize('actionPlatform.ws.syncSelected', "Sync {0} selected", selected.length);
		sync.disabled = !selected.length || !!this.progress || !this.platform.supportsGit;

		const openAll = this.button(header, '.ap-ws-btn', 'openAll', store, () => this.workspaces.openOrganization(organization, false));

		openAll.textContent = localize('actionPlatform.ws.openAllProjects', "Open all projects");
		openAll.title = localize('actionPlatform.ws.openAllProjectsTitle', "Open every cloned app of {0} in one workspace", organization.organization.name);
		openAll.disabled = !apps.some(app => this.workspaces.isCloned(app));

		if (this.progress) {
			const card = append(main, $('.ap-ws-progress'));
			const row = append(card, $('.ap-ws-progress-row'));
			const percent = syncProgress(this.progress.done, this.progress.total);

			card.setAttribute('role', 'status');
			append(row, $('span')).textContent = localize('actionPlatform.ws.syncing', "Syncing {0} of {1} selected apps", Math.min(this.progress.done + 1, this.progress.total), this.progress.total);
			append(row, $('span.ap-ws-progress-value')).textContent = `${percent}%`;

			const track = append(card, $('.ap-ws-track'));
			const bar = append(track, $('.ap-ws-bar'));

			bar.style.width = `${percent}%`;
		}

		const tabs = append(main, $('.ap-ws-tabs'));

		tabs.setAttribute('role', 'tablist');
		this.tabButton(tabs, PageTab.Projects, localize('actionPlatform.ws.tabProjects', "Projects and apps"), store);
		this.tabButton(tabs, PageTab.Settings, localize('actionPlatform.ws.tabSettings', "Workspace settings"), store);

		const panel = append(main, $('.ap-ws-panel'));

		panel.setAttribute('role', 'tabpanel');

		if (this.tab === PageTab.Projects) {
			this.renderProjects(panel, organization, store);
		} else {
			this.renderSettings(panel, organization, store);
		}
	}

	private tabButton(container: HTMLElement, tab: PageTab, label: string, store: DisposableStore): void {
		const button = this.button(container, `.ap-ws-tab${this.tab === tab ? '.active' : ''}`, `tab:${tab}`, store, () => {
			this.tab = tab;
			this.render();
		});

		button.textContent = label;
		button.setAttribute('role', 'tab');
		button.setAttribute('aria-selected', String(this.tab === tab));
	}

	private renderProjects(container: HTMLElement, organization: IWorkspaceOrganization, store: DisposableStore): void {
		const bar = append(container, $('.ap-ws-filters'));
		const label = append(bar, $<HTMLLabelElement>('label.ap-ws-visually-hidden'));
		const input = append(bar, $<HTMLInputElement>('input.ap-ws-search'));

		label.htmlFor = 'ap-ws-search';
		label.textContent = localize('actionPlatform.ws.searchLabel', "Search apps");
		input.id = 'ap-ws-search';
		input.dataset.focus = 'search';
		this.focusTargets.set('search', input);
		input.value = this.query;
		input.placeholder = localize('actionPlatform.ws.searchPlaceholder', "Search projects and apps");
		store.add(addDisposableListener(input, EventType.INPUT, () => {
			this.query = input.value;
			this.renderList(organization);
		}));

		const filters: [WorkspaceFilter, string][] = [
			[WorkspaceFilter.All, localize('actionPlatform.ws.filterAll', "All")],
			[WorkspaceFilter.Cloned, localize('actionPlatform.ws.filterCloned', "Cloned")],
			[WorkspaceFilter.NotCloned, localize('actionPlatform.ws.filterNotCloned', "Not cloned")],
			[WorkspaceFilter.Behind, localize('actionPlatform.ws.filterBehind', "Behind")],
		];

		for (const [filter, text] of filters) {
			const pill = this.button(bar, `.ap-ws-filter${this.filter === filter ? '.active' : ''}`, `filter:${filter}`, store, () => {
				this.filter = filter;
				this.render();
			});

			pill.textContent = text;
			pill.setAttribute('aria-pressed', String(this.filter === filter));
		}

		this.listContainer = append(container, $('.ap-ws-list'));
		this.renderList(organization);
	}

	private renderList(organization: IWorkspaceOrganization): void {
		if (!this.listContainer) {
			return;
		}

		const store = new DisposableStore();
		let shown = 0;

		this.listStore.value = store;
		clearNode(this.listContainer);

		for (const project of organization.projects) {
			const apps = visibleApps(project.apps.map(app => ({ ...this.pageApp(app), app })), project.project.name, this.query, this.filter);

			if (!apps.length) {
				continue;
			}

			shown++;

			const keys = apps.map(entry => entry.key);
			const state = selectionState(keys, key => this.workspaces.isSelected(key));
			const card = append(this.listContainer, $('.ap-ws-card'));
			const head = append(card, $('.ap-ws-card-head'));
			const box = this.checkbox(head, state, `project:${project.project.id}`, localize('actionPlatform.ws.selectProject', "Select all apps in {0}", project.project.name), store, () => this.workspaces.setSelected(keys, toggledSelection(state)));

			box.classList.add('ap-ws-project-box');
			append(head, $('span.ap-ws-project-name')).textContent = project.project.name;
			append(head, $('span.ap-ws-project-meta')).textContent = [project.project.team?.name, localize('actionPlatform.ws.appCount', "{0} apps", project.apps.length)].filter(Boolean).join(' · ');
			append(head, $('span.ap-ws-project-selected')).textContent = localize('actionPlatform.ws.selectedCount', "{0} selected", keys.filter(key => this.workspaces.isSelected(key)).length);

			const openProject = this.button(head, '.ap-ws-btn.ap-ws-btn-small', `openProject:${project.project.id}`, store, () => this.workspaces.openProject(project, false));

			openProject.textContent = localize('actionPlatform.ws.openProject', "Open Project");
			openProject.title = localize('actionPlatform.ws.openProjectTitle', "Open the {0} workspace", project.project.name);
			openProject.disabled = !project.apps.some(app => this.workspaces.isCloned(app));

			const scroller = append(card, $('.ap-ws-table-scroll'));
			const table = append(scroller, $('table.ap-ws-table'));
			const tbody = append(table, $('tbody'));

			for (const entry of apps) {
				this.renderRow(tbody, entry.app, entry.status, store);
			}
		}

		if (!shown) {
			append(this.listContainer, $('.ap-ws-empty')).textContent = localize('actionPlatform.ws.noMatch', "No apps match this filter.");
		}
	}

	private renderRow(tbody: HTMLElement, app: IWorkspaceApp, status: AppSyncStatus, store: DisposableStore): void {
		const picked = this.workspaces.isSelected(app.key);
		const row = append(tbody, $(`tr${picked ? '.picked' : ''}`));
		const git = this.workspaces.git(app.key);
		const last = this.workspaces.lastSync(app.key);

		this.checkbox(append(row, $('td.ap-ws-cell-box')), picked ? SelectionState.All : SelectionState.None, `app:${app.key}`, localize('actionPlatform.ws.selectApp', "Select {0}", app.app.name), store, () => this.workspaces.setSelected([app.key], !picked));

		const name = append(row, $('td.ap-ws-cell-name'));

		append(name, $('.ap-ws-app-name')).textContent = app.app.name;
		append(name, $('.ap-ws-app-repo.ap-ws-mono')).textContent = `${app.project.slug || app.project.name}/${app.app.name}`;
		append(row, $('td.ap-ws-cell-branch.ap-ws-mono')).textContent = git?.branch ?? '—';
		append(append(row, $('td')), $(`span.ap-ws-badge.${status}`)).textContent = status === AppSyncStatus.Syncing ? localize('actionPlatform.ws.statusSyncing', "Syncing…") : statusLabel(status);
		append(row, $('td.ap-ws-cell-when')).textContent = last ? fromNow(last, true) : localize('actionPlatform.ws.never', "Never");

		const actions = append(append(row, $('td.ap-ws-cell-action')), $('.ap-ws-actions'));
		const details = this.button(actions, '.ap-ws-icon-btn', `details:${app.key}`, store, () => this.commandService.executeCommand(ACTION_PLATFORM_OPEN_APP_COMMAND, app.key));

		details.setAttribute('aria-label', localize('actionPlatform.ws.details', "Details of {0}: pipelines, deployments, releases and context", app.app.name));
		details.title = localize('actionPlatform.ws.detailsTitle', "Details");
		details.textContent = localize('actionPlatform.ws.detailsLabel', "Details");
		this.renderAction(actions, app, status, store);
	}

	private renderAction(container: HTMLElement, app: IWorkspaceApp, status: AppSyncStatus, store: DisposableStore): void {
		const action = appAction(status);
		const arg = { $treeViewId: ACTION_PLATFORM_WORKSPACES_VIEW_ID, $treeItemHandle: appHandle(app) };

		if (action === AppAction.Open) {
			const split = append(container, $('.ap-ws-split'));
			const multiRoot = this.configurationService.getValue<boolean>(ActionPlatformWorkspaceSettings.MultiRoot) !== false;
			const main = this.button(split, '.ap-ws-action', `action:${app.key}`, store, () => this.commandService.executeCommand(ActionPlatformWorkspaceCommands.Open, arg));
			const more = this.button(split, '.ap-ws-action.ap-ws-more', `more:${app.key}`, store, () => this.contextMenuService.showContextMenu({
				getAnchor: () => more,
				getActions: () => [
					toAction({ id: ActionPlatformWorkspaceCommands.Open, label: localize('actionPlatform.ws.openProjectWorkspace', "Open Project Workspace"), run: () => this.commandService.executeCommand(ActionPlatformWorkspaceCommands.Open, arg) }),
					toAction({ id: ActionPlatformWorkspaceCommands.OpenInNewWindow, label: localize('actionPlatform.ws.openInNewWindow', "Open in New Window"), run: () => this.commandService.executeCommand(ActionPlatformWorkspaceCommands.OpenInNewWindow, arg) }),
				]
			}));

			main.textContent = localize('actionPlatform.ws.open', "Open");
			main.title = multiRoot ? localize('actionPlatform.ws.openProjectWorkspace', "Open Project Workspace") : localize('actionPlatform.ws.openHere', "Open in This Window");
			more.setAttribute('aria-label', localize('actionPlatform.ws.moreOpen', "More ways to open {0}", app.app.name));
			more.setAttribute('aria-haspopup', 'menu');
			append(more, $('span.codicon.codicon-chevron-down'));

			return;
		}

		const button = this.button(container, '.ap-ws-action', `action:${app.key}`, store, () => {
			if (action === AppAction.Clone) {
				this.workspaces.clone(app);
			} else if (action === AppAction.Pull) {
				this.workspaces.pull([app]);
			}
		});

		button.textContent = action === AppAction.Clone
			? localize('actionPlatform.ws.clone', "Clone")
			: action === AppAction.Pull ? localize('actionPlatform.ws.pull', "Pull") : '…';
		button.disabled = action === AppAction.Busy || !this.platform.supportsGit;

		if (action === AppAction.Busy) {
			button.setAttribute('aria-label', localize('actionPlatform.ws.busy', "Syncing {0}", app.app.name));
		}
	}

	private renderSettings(container: HTMLElement, organization: IWorkspaceOrganization, store: DisposableStore): void {
		const column = append(container, $('.ap-ws-settings'));
		const location = append(column, $('.ap-ws-card.ap-ws-pad'));

		append(location, $('.ap-ws-label')).textContent = localize('actionPlatform.ws.location', "Location");
		append(location, $('.ap-ws-location.ap-ws-mono')).textContent = this.rootLabel(organization);
		append(location, $('.ap-ws-note')).textContent = localize('actionPlatform.ws.locationNote', "One folder per organization. Each app is cloned into project/app.");

		const rows: ISettingRow[] = [
			{ key: ActionPlatformWorkspaceSettings.SyncOnOpen, title: localize('actionPlatform.ws.syncOnOpen', "Sync on open"), text: localize('actionPlatform.ws.syncOnOpenText', "Pull every cloned app when Action Studio starts or you switch organization.") },
			{ key: ActionPlatformWorkspaceSettings.MultiRoot, title: localize('actionPlatform.ws.multiRoot', "Open as multi-root workspace"), text: localize('actionPlatform.ws.multiRootText', "Apps open in the saved workspace of their project, named organization · project.") },
			{ key: ActionPlatformWorkspaceSettings.SyncNewApps, title: localize('actionPlatform.ws.newApps', "Clone new apps automatically"), text: localize('actionPlatform.ws.newAppsText', "When someone adds an app to a selected project, clone it here too.") },
			{ key: ActionPlatformWorkspaceSettings.IncludeArchived, title: localize('actionPlatform.ws.archived', "Include archived apps"), text: localize('actionPlatform.ws.archivedText', "Show apps that are archived on the platform.") },
		];

		for (const row of rows) {
			const card = append(column, $('.ap-ws-card.ap-ws-setting'));
			const text = append(card, $('.ap-ws-setting-text'));
			const on = !!this.configurationService.getValue<boolean>(row.key);

			append(text, $('.ap-ws-setting-title')).textContent = row.title;
			append(text, $('.ap-ws-setting-desc')).textContent = row.text;

			const toggle = this.button(card, `.ap-ws-switch${on ? '.on' : ''}`, `setting:${row.key}`, store, () => this.configurationService.updateValue(row.key, !on));

			toggle.setAttribute('role', 'switch');
			toggle.setAttribute('aria-checked', String(on));
			toggle.setAttribute('aria-label', row.title);
			append(toggle, $('span.ap-ws-knob'));
		}
	}

	private async syncApps(apps: readonly IWorkspaceApp[]): Promise<void> {
		if (this.progress || !apps.length) {
			return;
		}

		this.progress = { done: 0, total: apps.length };
		this.render();

		try {
			await this.workspaces.sync(apps, (done, total) => {
				this.progress = { done, total };
				this.render();
			});
		} finally {
			this.progress = undefined;
			this.render();
		}
	}

	private checkbox(container: HTMLElement, state: SelectionState, focusId: string, label: string, store: DisposableStore, run: () => void): HTMLButtonElement {
		const box = this.button(container, `.ap-ws-check.${state}`, focusId, store, run);

		box.setAttribute('role', 'checkbox');
		box.setAttribute('aria-checked', state === SelectionState.All ? 'true' : state === SelectionState.Some ? 'mixed' : 'false');
		box.setAttribute('aria-label', label);
		box.textContent = state === SelectionState.All ? '✓' : state === SelectionState.Some ? '–' : '';

		return box;
	}

	private button(container: HTMLElement, selector: string, focusId: string, store: DisposableStore, run: () => void): HTMLButtonElement {
		const button = append(container, $<HTMLButtonElement>(`button${selector}`));

		button.type = 'button';
		button.dataset.focus = focusId;
		this.focusTargets.set(focusId, button);
		store.add(addDisposableListener(button, EventType.CLICK, () => run()));

		return button;
	}

	private pageApp(app: IWorkspaceApp): { key: string; name: string; status: AppSyncStatus } {
		return { key: app.key, name: app.app.name, status: this.workspaces.status(app.key) };
	}

	private rootLabel(organization: IWorkspaceOrganization): string {
		return organizationRootLabel(this.configurationService.getValue<string>(ActionPlatformWorkspaceSettings.Root), organization.organization);
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformWorkspacesEditor, ActionPlatformWorkspacesEditor.ID, localize('actionPlatform.workspacesEditor', "Action Platform Workspaces")),
	[new SyncDescriptor(ActionPlatformWorkspacesInput)]
);

class ActionPlatformWorkspacesInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(): ActionPlatformWorkspacesInput {
		return new ActionPlatformWorkspacesInput();
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformWorkspacesInput.ID, ActionPlatformWorkspacesInputSerializer);

export function openWorkspacesEditor(editorService: IEditorService, preserveFocus = false): Promise<unknown> {
	return editorService.openEditor(new ActionPlatformWorkspacesInput(), { pinned: true, sticky: true, index: 0, preserveFocus });
}

class ActionPlatformWorkspacesEditorContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformWorkspacesEditor';

	constructor(
		@IActionPlatformService platform: IActionPlatformService,
		@IEditorService editorService: IEditorService,
		@IViewsService viewsService: IViewsService,
	) {
		super();

		this._register(viewsService.onDidChangeViewContainerVisibility(e => {
			if (e.id === ACTION_PLATFORM_VIEW_CONTAINER_ID && e.visible) {
				openWorkspacesEditor(editorService, true);
			}
		}));

		const openWhenSignedIn = async () => {
			if (await platform.session()) {
				openWorkspacesEditor(editorService);
			}
		};

		openWhenSignedIn();

		this._register(platform.onDidChangeSessions(() => openWhenSignedIn()));
	}
}

registerWorkbenchContribution2(ActionPlatformWorkspacesEditorContribution.ID, ActionPlatformWorkspacesEditorContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ACTION_PLATFORM_OPEN_WORKSPACES_COMMAND,
			title: localize2('actionPlatform.openWorkspaces', "Open Workspaces"),
			category: localize2('actionPlatform.category', "Action Platform"),
			icon: Codicon.layoutPanelLeft,
			f1: true,
			menu: { id: MenuId.ViewTitle, when: ContextKeyExpr.equals('view', ACTION_PLATFORM_WORKSPACES_VIEW_ID), group: 'navigation', order: 0 }
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return openWorkspacesEditor(accessor.get(IEditorService));
	}
});
