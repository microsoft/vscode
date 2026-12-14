/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { createCommandUri, MarkdownString } from '../../../../base/common/htmlContent.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { TreeView, TreeViewPane } from '../../../browser/parts/views/treeView.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import {
	Extensions as ViewExtensions,
	ITreeItem,
	ITreeViewDataProvider,
	ITreeViewDescriptor,
	IViewContainersRegistry,
	IViewsRegistry,
	TreeItemCollapsibleState,
	TreeViewItemHandleArg,
	ViewContainerLocation,
} from '../../../common/views.js';
import { ActionPlatformCommands } from '../common/actionPlatform.js';
import { ACTION_PLATFORM_DEFAULT_ROOT, ActionPlatformWorkspaceSettings, AppSyncStatus } from '../common/actionPlatformWorkspaces.js';
import { IActionPlatformWorkspaces, IWorkspaceApp, IWorkspaceOrganization } from './actionPlatformWorkspaces.js';

export const ACTION_PLATFORM_VIEW_CONTAINER_ID = 'workbench.view.actionPlatform';
export const ACTION_PLATFORM_WORKSPACES_VIEW_ID = 'actionPlatform.workspaces';

export const enum ActionPlatformWorkspaceCommands {
	Refresh = 'actionPlatform.workspaces.refresh',
	SyncSelected = 'actionPlatform.workspaces.syncSelected',
	Clone = 'actionPlatform.workspaces.clone',
	Pull = 'actionPlatform.workspaces.pull',
	Open = 'actionPlatform.workspaces.openApp',
	OpenInNewWindow = 'actionPlatform.workspaces.openInNewWindow',
	OpenAllProjects = 'actionPlatform.openAllProjects',
}

const APP_HANDLE = 'app:';
const PROJECT_HANDLE = 'project:';
const ORG_HANDLE = 'org:';

const viewIcon = registerIcon('action-platform-view-icon', Codicon.rocket, localize('actionPlatform.viewIcon', "View icon of the Action Platform view."));

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

configurationRegistry.registerConfiguration({
	id: 'actionPlatform',
	properties: {
		[ActionPlatformWorkspaceSettings.Root]: {
			type: 'string',
			default: ACTION_PLATFORM_DEFAULT_ROOT,
			scope: ConfigurationScope.MACHINE,
			markdownDescription: localize('actionPlatform.workspaceRoot', "Folder where apps are cloned, as `<root>/<organization>/<project>/<app>`. `~` is the home folder. Folders are never deleted.")
		},
		[ActionPlatformWorkspaceSettings.SyncOnOpen]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.MACHINE,
			markdownDescription: localize('actionPlatform.syncOnOpen', "Pull every cloned app (fast-forward only) when the window opens. Apps with local changes or that diverged from origin are skipped.")
		},
		[ActionPlatformWorkspaceSettings.SyncNewApps]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.MACHINE,
			markdownDescription: localize('actionPlatform.syncNewApps', "Select and clone apps that appear on the platform after the first load. When off, nothing is cloned unless selected.")
		},
		[ActionPlatformWorkspaceSettings.RefreshInterval]: {
			type: 'number',
			default: 5,
			minimum: 1,
			scope: ConfigurationScope.MACHINE,
			markdownDescription: localize('actionPlatform.refreshInterval', "Minutes between refreshes of the organizations, projects and apps list.")
		},
		[ActionPlatformWorkspaceSettings.MultiRoot]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.MACHINE,
			markdownDescription: localize('actionPlatform.multiRoot', "Open cloned apps in the saved workspace of their project, named `<organization> · <project>`. When off, Open opens the app folder alone.")
		},
		[ActionPlatformWorkspaceSettings.IncludeArchived]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.MACHINE,
			markdownDescription: localize('actionPlatform.includeArchived', "Show apps that are archived on the platform.")
		}
	}
});

export function appHandle(app: IWorkspaceApp): string {
	return `${APP_HANDLE}${app.key}`;
}

export function appFromHandle(workspaces: IActionPlatformWorkspaces, arg: TreeViewItemHandleArg | undefined): IWorkspaceApp | undefined {
	const handle = arg?.$treeItemHandle;

	if (!handle?.startsWith(APP_HANDLE)) {
		return undefined;
	}

	const rest = handle.slice(APP_HANDLE.length);

	return workspaces.apps().find(app => rest === app.key || rest.startsWith(`${app.key}#`));
}

export interface IAppTreeContributor {
	readonly onDidChange?: Event<void>;
	children?(app: IWorkspaceApp, handle: string): Promise<ITreeItem[]>;
	decorate?(app: IWorkspaceApp, item: ITreeItem): void;
}

class AppTreeContributors {

	private readonly contributors: IAppTreeContributor[] = [];
	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange = this._onDidChange.event;

	get all(): readonly IAppTreeContributor[] {
		return this.contributors;
	}

	get hasChildren(): boolean {
		return this.contributors.some(contributor => !!contributor.children);
	}

	register(contributor: IAppTreeContributor): IDisposable {
		const store = new DisposableStore();

		this.contributors.push(contributor);

		if (contributor.onDidChange) {
			store.add(contributor.onDidChange(() => this._onDidChange.fire()));
		}

		store.add(toDisposable(() => {
			const index = this.contributors.indexOf(contributor);

			if (index >= 0) {
				this.contributors.splice(index, 1);
			}

			this._onDidChange.fire();
		}));
		this._onDidChange.fire();

		return store;
	}
}

export const appTreeContributors = new AppTreeContributors();

const statusIcons: Record<AppSyncStatus, ThemeIcon> = {
	[AppSyncStatus.NotCloned]: { id: Codicon.cloud.id, color: { id: 'descriptionForeground' } },
	[AppSyncStatus.Synced]: { id: Codicon.passFilled.id, color: { id: 'charts.green' } },
	[AppSyncStatus.Behind]: { id: Codicon.arrowCircleDown.id, color: { id: 'charts.yellow' } },
	[AppSyncStatus.Syncing]: { id: Codicon.sync.id, color: { id: 'charts.blue' } },
};

export function statusLabel(status: AppSyncStatus): string {
	switch (status) {
		case AppSyncStatus.NotCloned: return localize('actionPlatform.status.notCloned', "Not cloned");
		case AppSyncStatus.Synced: return localize('actionPlatform.status.synced', "Synced");
		case AppSyncStatus.Behind: return localize('actionPlatform.status.behind', "Behind origin");
		case AppSyncStatus.Syncing: return localize('actionPlatform.status.syncing', "Syncing");
	}
}

class WorkspacesDataProvider implements ITreeViewDataProvider {

	constructor(private readonly workspaces: IActionPlatformWorkspaces) { }

	async getChildren(element?: ITreeItem): Promise<ITreeItem[]> {
		if (!element) {
			return this.workspaces.organizations.map(entry => ({
				handle: `${ORG_HANDLE}${entry.organization.id}`,
				label: { label: entry.organization.name },
				description: entry.error ?? entry.organization.role ?? undefined,
				themeIcon: Codicon.organization,
				collapsibleState: TreeItemCollapsibleState.Expanded,
				contextValue: 'organization'
			}));
		}

		if (element.handle.startsWith(ORG_HANDLE)) {
			const id = element.handle.slice(ORG_HANDLE.length);
			const entry = this.workspaces.organizations.find(o => o.organization.id === id);

			return (entry?.projects ?? []).map(project => {
				const keys = project.apps.map(app => app.key);
				const picked = keys.filter(key => this.workspaces.isSelected(key)).length;

				return {
					handle: `${PROJECT_HANDLE}${id}/${project.project.id}`,
					label: { label: project.project.name },
					description: [project.project.team?.name, localize('actionPlatform.appCount', "{0} apps", project.apps.length)].filter(Boolean).join(' · '),
					themeIcon: Codicon.project,
					collapsibleState: TreeItemCollapsibleState.Expanded,
					contextValue: 'project',
					checkbox: keys.length ? { isChecked: picked === keys.length, tooltip: localize('actionPlatform.selectProject', "Select every app of the project") } : undefined
				};
			});
		}

		if (element.handle.startsWith(PROJECT_HANDLE)) {
			const [orgId, projectId] = element.handle.slice(PROJECT_HANDLE.length).split('/');
			const project = this.workspaces.organizations.find(o => o.organization.id === orgId)?.projects.find(p => p.project.id === projectId);

			return (project?.apps ?? []).map(app => this.appItem(app));
		}

		const app = appFromHandle(this.workspaces, { $treeViewId: ACTION_PLATFORM_WORKSPACES_VIEW_ID, $treeItemHandle: element.handle });

		if (!app) {
			return [];
		}

		const groups = await Promise.all(appTreeContributors.all.map(contributor => contributor.children?.(app, element.handle).catch(() => []) ?? []));

		return groups.flat();
	}

	private appItem(app: IWorkspaceApp): ITreeItem {
		const status = this.workspaces.status(app.key);
		const git = this.workspaces.git(app.key);
		const tooltip = new MarkdownString();

		tooltip.appendMarkdown(`**${app.app.name}**\n\n`);
		tooltip.appendText(localize('actionPlatform.appTooltipStatus', "Status: {0}", statusLabel(status)));
		tooltip.appendMarkdown('\n\n');
		tooltip.appendText(localize('actionPlatform.appTooltipFolder', "Folder: {0}", app.folder.fsPath));

		if (git?.dirty) {
			tooltip.appendMarkdown('\n\n');
			tooltip.appendText(localize('actionPlatform.appTooltipDirty', "Has local changes"));
		}

		if (git?.ahead) {
			tooltip.appendMarkdown('\n\n');
			tooltip.appendText(localize('actionPlatform.appTooltipAhead', "{0} commits not pushed", git.ahead));
		}

		const item: ITreeItem = {
			handle: appHandle(app),
			label: { label: app.app.name },
			description: [git?.branch, statusLabel(status)].filter(Boolean).join(' · '),
			themeIcon: statusIcons[status],
			tooltip,
			collapsibleState: appTreeContributors.hasChildren ? TreeItemCollapsibleState.Collapsed : TreeItemCollapsibleState.None,
			contextValue: status === AppSyncStatus.NotCloned ? 'app-notCloned' : 'app-cloned',
			checkbox: { isChecked: this.workspaces.isSelected(app.key), tooltip: localize('actionPlatform.selectApp', "Select for Sync Selected") }
		};

		for (const contributor of appTreeContributors.all) {
			contributor.decorate?.(app, item);
		}

		return item;
	}
}

class ActionPlatformWorkspacesViewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformWorkspaces';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IActionPlatformWorkspaces workspaces: IActionPlatformWorkspaces,
	) {
		super();

		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
			id: ACTION_PLATFORM_VIEW_CONTAINER_ID,
			title: localize2('actionPlatform.viewContainer', "Action Platform"),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [ACTION_PLATFORM_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
			icon: viewIcon,
			order: 1
		}, ViewContainerLocation.Sidebar);
		const treeView = this._register(instantiationService.createInstance(TreeView, ACTION_PLATFORM_WORKSPACES_VIEW_ID, localize('actionPlatform.workspacesView', "Workspaces")));

		treeView.showCollapseAllAction = true;
		treeView.manuallyManageCheckboxes = true;
		treeView.dataProvider = new WorkspacesDataProvider(workspaces);

		this._register(Event.any(workspaces.onDidChange, appTreeContributors.onDidChange)(() => {
			treeView.message = workspaces.error;
			treeView.refresh();
		}));
		this._register(treeView.onDidChangeCheckboxState(items => {
			for (const item of items) {
				const checked = !!item.checkbox?.isChecked;

				if (item.handle.startsWith(PROJECT_HANDLE)) {
					const [orgId, projectId] = item.handle.slice(PROJECT_HANDLE.length).split('/');
					const project = workspaces.organizations.find(o => o.organization.id === orgId)?.projects.find(p => p.project.id === projectId);

					workspaces.setSelected(project?.apps.map(app => app.key) ?? [], checked);
				} else if (item.handle.startsWith(APP_HANDLE)) {
					workspaces.setSelected([item.handle.slice(APP_HANDLE.length)], checked);
				}
			}
		}));

		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

		// eslint-disable-next-line local/code-no-dangerous-type-assertions
		viewsRegistry.registerViews([<ITreeViewDescriptor>{
			id: ACTION_PLATFORM_WORKSPACES_VIEW_ID,
			name: localize2('actionPlatform.workspacesView', "Workspaces"),
			ctorDescriptor: new SyncDescriptor(TreeViewPane),
			containerIcon: viewIcon,
			canToggleVisibility: false,
			canMoveView: true,
			treeView,
			order: 0
		}], container);
		viewsRegistry.registerViewWelcomeContent(ACTION_PLATFORM_WORKSPACES_VIEW_ID, {
			content: localize('actionPlatform.workspacesSignIn', "Sign in to see the organizations, projects and apps you can work on.\n[Sign In]({0})", createCommandUri(ActionPlatformCommands.ShowWelcome).toString()),
			when: ContextKeyExpr.not('actionPlatform.signedIn')
		});
	}
}

registerWorkbenchContribution2(ActionPlatformWorkspacesViewContribution.ID, ActionPlatformWorkspacesViewContribution, WorkbenchPhase.AfterRestored);

const category = localize2('actionPlatform.category', "Action Platform");
const inView = ContextKeyExpr.equals('view', ACTION_PLATFORM_WORKSPACES_VIEW_ID);
export const ACTION_PLATFORM_CLONED_APP_ITEM = ContextKeyExpr.and(inView, ContextKeyExpr.equals('viewItem', 'app-cloned'));
const onRemoteApp = ContextKeyExpr.and(inView, ContextKeyExpr.equals('viewItem', 'app-notCloned'));

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformWorkspaceCommands.Refresh,
			title: localize2('actionPlatform.refresh', "Refresh"),
			category,
			icon: Codicon.refresh,
			f1: true,
			menu: { id: MenuId.ViewTitle, when: inView, group: 'navigation', order: 2 }
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IActionPlatformWorkspaces).refresh(true);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformWorkspaceCommands.SyncSelected,
			title: localize2('actionPlatform.syncSelected', "Sync Selected"),
			category,
			icon: Codicon.sync,
			f1: true,
			menu: { id: MenuId.ViewTitle, when: inView, group: 'navigation', order: 1 }
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		const workspaces = accessor.get(IActionPlatformWorkspaces);

		return workspaces.sync(workspaces.apps().filter(app => workspaces.isSelected(app.key)));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformWorkspaceCommands.Clone,
			title: localize2('actionPlatform.clone', "Clone"),
			icon: Codicon.cloudDownload,
			menu: [
				{ id: MenuId.ViewItemContext, when: onRemoteApp, group: 'inline', order: 1 },
				{ id: MenuId.ViewItemContext, when: onRemoteApp, group: '1_sync', order: 1 }
			]
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const workspaces = accessor.get(IActionPlatformWorkspaces);
		const app = appFromHandle(workspaces, arg);

		if (app) {
			await workspaces.clone(app);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformWorkspaceCommands.Pull,
			title: localize2('actionPlatform.pull', "Pull"),
			icon: Codicon.repoPull,
			menu: [
				{ id: MenuId.ViewItemContext, when: ACTION_PLATFORM_CLONED_APP_ITEM, group: 'inline', order: 1 },
				{ id: MenuId.ViewItemContext, when: ACTION_PLATFORM_CLONED_APP_ITEM, group: '1_sync', order: 1 }
			]
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const workspaces = accessor.get(IActionPlatformWorkspaces);
		const app = appFromHandle(workspaces, arg);

		if (app) {
			await workspaces.pull([app]);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformWorkspaceCommands.Open,
			title: localize2('actionPlatform.openProjectWorkspace', "Open Project Workspace"),
			icon: Codicon.folderOpened,
			menu: [
				{ id: MenuId.ViewItemContext, when: ACTION_PLATFORM_CLONED_APP_ITEM, group: 'inline', order: 2 },
				{ id: MenuId.ViewItemContext, when: ACTION_PLATFORM_CLONED_APP_ITEM, group: '2_open', order: 1 }
			]
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const workspaces = accessor.get(IActionPlatformWorkspaces);
		const app = appFromHandle(workspaces, arg);

		if (app) {
			await workspaces.openApp(app, false);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformWorkspaceCommands.OpenInNewWindow,
			title: localize2('actionPlatform.openInNewWindow', "Open in New Window"),
			menu: { id: MenuId.ViewItemContext, when: ACTION_PLATFORM_CLONED_APP_ITEM, group: '2_open', order: 2 }
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const workspaces = accessor.get(IActionPlatformWorkspaces);
		const app = appFromHandle(workspaces, arg);

		if (app) {
			await workspaces.openApp(app, true);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformWorkspaceCommands.OpenAllProjects,
			title: localize2('actionPlatform.openAllProjects', "Open All Projects"),
			category,
			icon: Codicon.multipleWindows,
			f1: true,
			menu: { id: MenuId.ViewTitle, when: inView, group: 'navigation', order: 1 }
		});
	}

	async run(accessor: ServicesAccessor, organizationId?: string): Promise<void> {
		const workspaces = accessor.get(IActionPlatformWorkspaces);
		const quickInputService = accessor.get(IQuickInputService);
		const candidates = workspaces.organizations.filter(o => typeof organizationId !== 'string' || o.organization.id === organizationId);
		let organization: IWorkspaceOrganization | undefined = candidates[0];

		if (candidates.length > 1) {
			const pick = await quickInputService.pick(candidates.map(entry => ({ label: entry.organization.name, entry })), { placeHolder: localize('actionPlatform.pickOrganization', "Organization to open as one workspace") });

			organization = pick?.entry;
		}

		if (organization) {
			await workspaces.openOrganization(organization, false);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'actionPlatform.workspaces.openSettings',
			title: localize2('actionPlatform.workspaceSettings', "Workspace Settings"),
			icon: Codicon.gear,
			menu: { id: MenuId.ViewTitle, when: inView, group: 'navigation', order: 3 }
		});
	}

	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand('workbench.action.openSettings', 'actionPlatform.');
	}
});
