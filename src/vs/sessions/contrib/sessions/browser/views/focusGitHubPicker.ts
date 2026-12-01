/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../../platform/github/common/githubUrls.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { GitHubApiClient } from '../../../../../workbench/services/github/browser/githubApiClient.js';
import { IGitHubRepositoryRef } from '../../../../../workbench/services/sessions/common/session.js';

interface IFocusGitHubPick extends IQuickPickItem {
	readonly number: number;
	readonly title: string;
	readonly url: string;
}

export async function pickFocusGitHubItem(quickInput: IQuickInputService, api: GitHubApiClient, repo: IGitHubRepositoryRef, kind: 'issue' | 'pr', placement: { anchor: HTMLElement; anchorPosition: 'overlay' }, token: CancellationToken): Promise<IFocusGitHubPick | undefined> {
	await api.authenticate(['repo'], token);
	CancellationToken.throwIfCanceled(token);
	const store = new DisposableStore();
	try {
		const picker = store.add(quickInput.createQuickPick<IFocusGitHubPick>());
		const result = new DeferredPromise<IFocusGitHubPick | undefined>();
		const pending = store.add(new DisposableStore());
		picker.title = kind === 'issue' ? localize('focus.assignedIssues', "Open issues assigned to me") : localize('focus.assignedPrs', "Open pull requests assigned to me");
		picker.placeholder = localize('focus.searchRepository', "Search {0}/{1}", repo.owner, repo.repo);
		picker.anchor = placement.anchor;
		picker.anchorPosition = placement.anchorPosition;
		picker.sortByLabel = false;
		picker.filterValue = () => '';
		const search = async (text: string, searchToken: CancellationToken) => {
			const slug = `${repo.owner}/${repo.repo}`;
			const isUrl = /^https?:\/\//i.test(text);
			const ref = isUrl ? (kind === 'issue' ? parseGitHubIssueUrl(text) : parseGitHubPullRequestUrl(text)) : undefined;
			if (isUrl && (!ref || `${ref.owner}/${ref.repo}`.toLowerCase() !== slug.toLowerCase())) {
				return [];
			}
			if (text) {
				await timeout(250, searchToken);
			}
			const terms = ref ? [String(ref.number)] : text.split(/\s+/).filter(Boolean).map(term => `"${term.replace(/["\\]/g, '\\$&')}"`);
			const query = [`repo:${slug}`, `is:${kind}`, 'is:open', 'assignee:@me', ...terms].join(' ');
			const page = await api.withClient((client, t) => client.search.issuesAndPullRequests(query, t, { caller: 'inboxFocus', query: { per_page: 50, sort: 'updated', order: 'desc' } }), searchToken);
			return page.items.filter(item => !ref || item.number === ref.number).map(item => ({ label: `#${item.number} ${item.title}`, number: item.number, title: item.title, url: item.html_url }));
		};
		const update = (value: string) => {
			pending.clear();
			const searchToken = cancelOnDispose(pending);
			picker.items = [];
			picker.busy = true;
			void search(value.trim(), searchToken).then(items => {
				if (!searchToken.isCancellationRequested) {
					picker.items = items;
					picker.busy = false;
				}
			}, error => {
				if (!searchToken.isCancellationRequested) {
					void result.error(error);
				}
			});
		};
		store.add(picker.onDidChangeValue(update));
		store.add(picker.onDidAccept(() => {
			if (picker.selectedItems[0]) {
				void result.complete(picker.selectedItems[0]);
			}
		}));
		store.add(picker.onDidHide(() => result.complete(undefined)));
		store.add(token.onCancellationRequested(() => picker.hide()));
		picker.show();
		update('');
		return await result.p;
	} finally {
		store.dispose();
	}
}
