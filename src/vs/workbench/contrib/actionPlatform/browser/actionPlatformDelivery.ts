/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ITreeItem, TreeItemCollapsibleState, TreeViewItemHandleArg } from '../../../common/views.js';
import {
	IActionPlatformDeployments,
	IActionPlatformRelease,
	IActionPlatformReleasePage,
	publishedReleases,
	releaseNotes,
	scopeName,
	sortScopes,
} from '../common/actionPlatformDelivery.js';
import { IActionPlatformDocuments } from './actionPlatformDocuments.js';
import { appPath } from './actionPlatformPipelines.js';
import { ACTION_PLATFORM_LOCAL_MODE_CONTEXT } from '../common/actionPlatformBackend.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';
import { ACTION_PLATFORM_WORKSPACES_VIEW_ID, appFromHandle, appHandle, appTreeContributors } from './actionPlatformWorkspacesView.js';

const DEPLOYMENTS = '#deployments';
const RELEASES = '#releases';
const RELEASE_LIMIT = 5;

export const enum ActionPlatformDeliveryCommands {
	OpenInPlatform = 'actionPlatform.openInPlatform',
	OpenReleaseNotes = 'actionPlatform.releases.openNotes',
}

export function webPath(app: IWorkspaceApp, page: string): string {
	return `/projects/${encodeURIComponent(app.project.id)}/apps/${encodeURIComponent(app.app.id)}${page ? `/${page}` : ''}`;
}

function message(handle: string, label: string): ITreeItem {
	return { handle: `${handle}#message`, label: { label }, collapsibleState: TreeItemCollapsibleState.None, contextValue: 'message' };
}

class ActionPlatformDeliveryContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformDelivery';

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
	) {
		super();
		this._register(appTreeContributors.register({ children: (app, handle) => this.children(app, handle) }));
	}

	private async children(app: IWorkspaceApp, handle: string): Promise<ITreeItem[]> {
		const root = appHandle(app);

		if (this.backend.mode === 'local') {
			return [];
		}

		if (handle === root) {
			return [
				{ handle: `${root}${DEPLOYMENTS}`, label: { label: localize('actionPlatform.deployments', "Deployments") }, themeIcon: Codicon.rocket, collapsibleState: TreeItemCollapsibleState.Collapsed, contextValue: 'deployments' },
				{ handle: `${root}${RELEASES}`, label: { label: localize('actionPlatform.releases', "Releases") }, themeIcon: Codicon.tag, collapsibleState: TreeItemCollapsibleState.Collapsed, contextValue: 'releases' }
			];
		}

		if (handle === `${root}${DEPLOYMENTS}`) {
			return this.deployments(app, handle);
		}

		if (handle === `${root}${RELEASES}`) {
			return this.releases(app, handle);
		}

		return [];
	}

	private async deployments(app: IWorkspaceApp, handle: string): Promise<ITreeItem[]> {
		try {
			const data = await this.platform.request<IActionPlatformDeployments>(`${appPath(app)}/deployments?limit=20`, { organization: app.organization.id }, CancellationToken.None);
			const scopes = sortScopes(data.summary ?? []);

			if (!scopes.length) {
				return [message(handle, data.error || localize('actionPlatform.noDeployments', "No deployments yet"))];
			}

			return scopes.map(scope => ({
				handle: `${handle}/${scopeName(scope)}`,
				label: { label: scopeName(scope) },
				description: [scope.live_version ?? scope.version, scope.status].join(' · '),
				tooltip: localize('actionPlatform.deploymentTooltip', "{0}: {1} ({2}){3}", scopeName(scope), scope.version, scope.status, scope.stale ? localize('actionPlatform.stale', ", stale") : ''),
				themeIcon: Codicon.server,
				collapsibleState: TreeItemCollapsibleState.None,
				contextValue: 'deployment',
				command: { id: ActionPlatformDeliveryCommands.OpenInPlatform, title: '', arguments: [app.key, 'deployments'] }
			}));
		} catch (err) {
			return [message(handle, toErrorMessage(err))];
		}
	}

	private async releases(app: IWorkspaceApp, handle: string): Promise<ITreeItem[]> {
		try {
			const page = await this.platform.request<IActionPlatformReleasePage>(`${appPath(app)}/releases?per=20`, { organization: app.organization.id }, CancellationToken.None);
			const releases = publishedReleases(page.items, RELEASE_LIMIT);

			if (!releases.length) {
				return [message(handle, localize('actionPlatform.noReleases', "No releases yet"))];
			}

			return releases.map((release, index) => ({
				handle: `${handle}/${release.tag}`,
				label: { label: release.tag },
				description: [index === 0 ? localize('actionPlatform.latest', "latest") : undefined, release.prerelease ? localize('actionPlatform.prerelease', "pre-release") : undefined, release.published_at?.slice(0, 10)].filter(Boolean).join(' · '),
				tooltip: new MarkdownString(releaseNotes(release)),
				themeIcon: index === 0 ? Codicon.starFull : Codicon.tag,
				collapsibleState: TreeItemCollapsibleState.None,
				contextValue: 'release',
				command: { id: ActionPlatformDeliveryCommands.OpenReleaseNotes, title: '', arguments: [app.key, release] }
			}));
		} catch (err) {
			return [message(handle, toErrorMessage(err))];
		}
	}
}

registerWorkbenchContribution2(ActionPlatformDeliveryContribution.ID, ActionPlatformDeliveryContribution, WorkbenchPhase.AfterRestored);

const inView = ContextKeyExpr.and(ContextKeyExpr.equals('view', ACTION_PLATFORM_WORKSPACES_VIEW_ID), ContextKeyExpr.not(ACTION_PLATFORM_LOCAL_MODE_CONTEXT));

function pageForHandle(handle: string): string {
	if (handle.includes(DEPLOYMENTS)) {
		return 'deployments';
	}

	if (handle.includes(RELEASES)) {
		return 'releases';
	}

	return '';
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformDeliveryCommands.OpenInPlatform,
			title: localize2('actionPlatform.openInPlatform', "Open in Platform"),
			icon: Codicon.linkExternal,
			menu: [
				{ id: MenuId.ViewItemContext, when: ContextKeyExpr.and(inView, ContextKeyExpr.regex('viewItem', /^(deployments|releases)$/)), group: 'inline' },
				{ id: MenuId.ViewItemContext, when: ContextKeyExpr.and(inView, ContextKeyExpr.regex('viewItem', /^(app-|deployments$|releases$|deployment$|release$)/)), group: '4_platform' }
			]
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg | string, page?: string): Promise<void> {
		const workspaces = accessor.get(IActionPlatformWorkspaces);
		const platform = accessor.get(IActionPlatformService);
		const openerService = accessor.get(IOpenerService);
		const app = typeof arg === 'string' ? workspaces.find(arg) : appFromHandle(workspaces, arg);
		const target = typeof arg === 'string' ? page ?? '' : pageForHandle(arg?.$treeItemHandle ?? '');
		const url = app && await platform.webUrl(webPath(app, target));

		if (url) {
			await openerService.open(URI.parse(url), { openExternal: true });
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformDeliveryCommands.OpenReleaseNotes, title: localize2('actionPlatform.openReleaseNotes', "Open Release Notes") });
	}

	async run(accessor: ServicesAccessor, key: string, release: IActionPlatformRelease): Promise<void> {
		const app = accessor.get(IActionPlatformWorkspaces).find(key);
		const notificationService = accessor.get(INotificationService);

		if (!app || !release?.tag) {
			notificationService.info(localize('actionPlatform.releaseMissing', "Select a release in the Action Platform view."));

			return;
		}

		await accessor.get(IActionPlatformDocuments).open(`${app.app.name}/releases/${release.tag}.md`, releaseNotes(release), 'markdown');
	}
});
