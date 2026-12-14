/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { createCommandUri } from '../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ViewPane, IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import {
	Extensions as ViewExtensions,
	IViewContainersRegistry,
	IViewDescriptorService,
	IViewsRegistry,
	ViewContainerLocation,
} from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { initials } from '../common/actionPlatformWorkspacesPage.js';
import './media/actionPlatformWorkspaces.css';
import { ActionPlatformCommands } from '../common/actionPlatform.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';
import { openWorkspacesEditor } from './actionPlatformWorkspacesEditor.js';

const ORGANIZATIONS_CONTAINER_ID = 'workbench.view.actionPlatformOrganizations';
const ORGANIZATIONS_VIEW_ID = 'actionPlatform.organizations';
const SELECT_ORGANIZATION_COMMAND = 'actionPlatform.organizations.select';

const organizationsIcon = registerIcon('action-platform-organizations-view-icon', Codicon.organization, localize('actionPlatform.organizationsViewIcon', "View icon of the Action Platform organizations view."));

class OrganizationsPane extends ViewPane {

	private list: HTMLElement | undefined;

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
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);

		this._register(this.workspaces.onDidChange(() => this.renderList()));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		const root = append(container, $('.action-platform-workspaces.ap-ws-sidebar'));

		this.list = append(root, $('.ap-ws-rail'));
		this.renderList();
	}

	private renderList(): void {
		if (!this.list) {
			return;
		}

		clearNode(this.list);

		const active = this.workspaces.selectedOrganizationId ?? this.workspaces.organizations[0]?.organization.id;

		for (const entry of this.workspaces.organizations) {
			const apps = entry.projects.flatMap(project => project.apps);
			const cloned = apps.filter(app => this.workspaces.isCloned(app)).length;
			const button = append(this.list, $('button.ap-ws-org', { type: 'button' }));

			button.classList.toggle('active', entry.organization.id === active);
			append(button, $('span.ap-ws-initials')).textContent = initials(entry.organization.name);

			const text = append(button, $('span.ap-ws-org-text'));

			append(text, $('span.ap-ws-org-name')).textContent = entry.organization.name;
			append(text, $('span.ap-ws-org-summary')).textContent = entry.error ?? localize('actionPlatform.organizations.cloned', "{0} of {1} cloned", cloned, apps.length);

			if (cloned > 0) {
				append(button, $('span.ap-ws-pill')).textContent = localize('actionPlatform.organizations.workspace', "Workspace");
			}

			this._register(addDisposableListener(button, EventType.CLICK, () => {
				this.workspaces.selectOrganization(entry.organization.id);
				openWorkspacesEditor(this.editorService);
			}));
		}

		append(this.list, $('.ap-ws-hint')).textContent = localize('actionPlatform.organizations.hint', "Each organization becomes its own workspace folder. Switch organizations without losing your clones.");
	}
}

class ActionPlatformOrganizationsViewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformOrganizationsView';

	constructor() {
		super();

		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
			id: ORGANIZATIONS_CONTAINER_ID,
			title: localize2('actionPlatform.organizationsContainer', "Organizations"),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [ORGANIZATIONS_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
			icon: organizationsIcon,
			order: -1
		}, ViewContainerLocation.Sidebar);
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

		viewsRegistry.registerViews([{
			id: ORGANIZATIONS_VIEW_ID,
			name: localize2('actionPlatform.organizationsView', "Organizations"),
			ctorDescriptor: new SyncDescriptor(OrganizationsPane),
			containerIcon: organizationsIcon,
			canToggleVisibility: false,
			canMoveView: true,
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
