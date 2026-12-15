/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { IAppIssuesResult } from './actionPlatformAppIssues.js';
import { AppTab, AppUi, ILoadable, IPollResult, renderLoadState } from './actionPlatformAppParts.js';

/**
 * The open issues of an app, read with gh.
 */
export class AppIssuesTab extends AppTab {

	readonly id = 'issues';

	private list: ILoadable<IAppIssuesResult> = { loading: false };

	label(): string {
		return localize('actionPlatform.app.tabIssues', "Issues");
	}

	refresh(): Promise<IPollResult> {
		return this.load(() => this.host.issues(), this.list, next => this.list = next);
	}

	render(container: HTMLElement, ui: AppUi): void {
		const card = append(container, $('.ap-app-card.ap-app-pad.ap-app-stack'));

		if (!renderLoadState(card, this.list, ui, 'issues:retry', () => this.refresh())) {
			return;
		}

		const { issues, error } = this.list.data;

		if (error || !issues.length) {
			append(card, $('.ap-app-state')).textContent = error ?? localize('actionPlatform.app.noIssues', "No open issues.");

			return;
		}

		for (const issue of issues) {
			const item = append(card, $('.ap-app-item'));

			ui.button(item, '.ap-app-btn.ap-app-btn-small', `issues:${issue.number}`, `#${issue.number}`, () => this.act(() => this.host.openUrl(issue.url)));
			append(item, $('span.ap-app-item-title')).textContent = issue.title;

			if (issue.labels.length) {
				append(item, $('span.ap-app-item-tags')).textContent = issue.labels.join(', ');
			}
		}
	}
}

/**
 * Stands in for the pages that only a hosted Action Platform serves.
 */
export class AppServerOnlyTab extends AppTab {

	readonly id = 'server';

	label(): string {
		return localize('actionPlatform.app.tabServer', "Pipelines and Releases");
	}

	async refresh(): Promise<IPollResult> {
		return { running: false, changed: false, failed: false };
	}

	render(container: HTMLElement): void {
		append(container, $('.ap-app-state')).textContent = localize('actionPlatform.app.requiresServerTab', "Requires an Action Platform server. Pipelines, releases, deployments, approvals and freezes are not available in local mode.");
	}
}
