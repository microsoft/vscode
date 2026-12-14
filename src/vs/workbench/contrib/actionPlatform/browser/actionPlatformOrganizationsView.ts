/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { createCommandUri } from '../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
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
	ViewContainerLocation,
} from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ActionPlatformCommands } from '../common/actionPlatform.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';
import { openWorkspacesEditor } from './actionPlatformWorkspacesEditor.js';

const ORGANIZATIONS_CONTAINER_ID = 'workbench.view.actionPlatformOrganizations';
const ORGANIZATIONS_VIEW_ID = 'actionPlatform.organizations';
const SELECT_ORGANIZATION_COMMAND = 'actionPlatform.organizations.select';

const organizationsIcon = registerIcon('action-platform-organizations-view-icon', Codicon.organization, localize('actionPlatform.organizationsViewIcon', "View icon of the Action Platform organizations view."));

class OrganizationsDataProvider implements ITreeViewDataProvider {

	constructor(private readonly workspaces: IActionPlatformWorkspaces) { }

	async getChildren(element?: ITreeItem): Promise<ITreeItem[]> {
		if (element) {
			return [];
		}

		return this.workspaces.organizations.map(entry => {
			const apps = entry.projects.flatMap(project => project.apps);
			const cloned = apps.filter(app => this.workspaces.isCloned(app)).length;
			const summary = entry.error ?? localize('actionPlatform.organizations.cloned', "{0} of {1} cloned", cloned, apps.length);

			return {
				handle: entry.organization.id,
				label: { label: entry.organization.name },
				description: cloned > 0 && !entry.error ? localize('actionPlatform.organizations.workspace', "{0} · Workspace", summary) : summary,
				tooltip: entry.organization.name,
				themeIcon: Codicon.organization,
				collapsibleState: TreeItemCollapsibleState.None,
				contextValue: 'organization',
				command: { id: SELECT_ORGANIZATION_COMMAND, title: localize('actionPlatform.organizations.select', "Show Organization"), arguments: [entry.organization.id] }
			};
		});
	}
}

class ActionPlatformOrganizationsViewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformOrganizationsView';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IActionPlatformWorkspaces workspaces: IActionPlatformWorkspaces,
	) {
		super();

		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
			id: ORGANIZATIONS_CONTAINER_ID,
			title: localize2('actionPlatform.organizationsContainer', "Organizations"),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [ORGANIZATIONS_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
			icon: organizationsIcon,
			order: 2
		}, ViewContainerLocation.Sidebar);
		const treeView = this._register(instantiationService.createInstance(TreeView, ORGANIZATIONS_VIEW_ID, localize('actionPlatform.organizationsView', "Organizations")));

		treeView.dataProvider = new OrganizationsDataProvider(workspaces);

		this._register(workspaces.onDidChange(() => {
			treeView.message = workspaces.error;
			treeView.refresh();
		}));

		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

		// eslint-disable-next-line local/code-no-dangerous-type-assertions
		viewsRegistry.registerViews([<ITreeViewDescriptor>{
			id: ORGANIZATIONS_VIEW_ID,
			name: localize2('actionPlatform.organizationsView', "Organizations"),
			ctorDescriptor: new SyncDescriptor(TreeViewPane),
			containerIcon: organizationsIcon,
			canToggleVisibility: false,
			canMoveView: true,
			treeView,
			order: 0
		}], container);
		viewsRegistry.registerViewWelcomeContent(ORGANIZATIONS_VIEW_ID, {
			content: localize('actionPlatform.organizationsSignIn', "Sign in to see your organizations.\n[Sign In]({0})", createCommandUri(ActionPlatformCommands.ShowWelcome).toString()),
			when: ContextKeyExpr.not('actionPlatform.signedIn')
		});
	}
}

registerWorkbenchContribution2(ActionPlatformOrganizationsViewContribution.ID, ActionPlatformOrganizationsViewContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SELECT_ORGANIZATION_COMMAND,
			title: localize2('actionPlatform.organizations.show', "Show Organization"),
			f1: false
		});
	}

	async run(accessor: ServicesAccessor, organizationId?: string): Promise<void> {
		if (typeof organizationId === 'string') {
			accessor.get(IActionPlatformWorkspaces).selectOrganization(organizationId);
		}

		await openWorkspacesEditor(accessor.get(IEditorService));
	}
});
