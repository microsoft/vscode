/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../../base/common/date.js';
import { LRUCache } from '../../../../../../base/common/map.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { ActionListItemKind, IActionListItem } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { parsePullRequestUrl } from '../../../../../../platform/github/common/githubUrls.js';
import { IGitHubService } from '../../../browser/github/githubService.js';
import type { IConfigPickerItem } from '../../../browser/newSessionInputPresentation.js';
import { IGitHubPullRequestSummary } from '../../../common/github/types.js';
import { getPullRequestFilterText, mergePullRequestSummaries } from '../../../common/github/utils.js';

/** How many pull requests the base branch picker lists as recent ones until the user filters them. */
const RECENT_PULL_REQUEST_LIMIT = 5;
/** How recently created pull requests are that the picker lists, newest first, before the branches it does not list as recent. */
const NEW_PULL_REQUEST_AGE = 48 * 60 * 60 * 1000;
/** How many pull requests of each group the picker loads first, to list quickly; a filter loads more. Some are from forks. */
const FIRST_LOAD_SIZE = 10;
/** How many more pages of pull requests a filter loads at most to find a match. */
const MAX_FILTER_PAGES = 5;
/** How long the picker lists the pull requests it loaded again, without loading them again, when it opens once more. */
const RECENT_PULL_REQUESTS_DURATION = 60_000;

const PULL_REQUESTS_GROUP_LABEL = localize('agentHostSessionConfig.pullRequestsGroup', "Pull Requests");
const RECENT_PULL_REQUESTS_GROUP_LABEL = localize('agentHostSessionConfig.recentPullRequestsGroup', "Pull Requests (recent)");

/** Labels of the pull requests picked in base branch pickers, by URL, so that a recreated chip still shows their title. */
const pullRequestLabels = new LRUCache<string, string>(20);
/** The pull request whose head branch the base branch picker of a new session checked out in its folder, by session. */
const checkedOutPullRequests = new LRUCache<string, { readonly label: string; readonly branch: string }>(20);

/** The pull requests the picker listed last, while {@link RECENT_PULL_REQUESTS_DURATION} has not passed since it created them. */
let recentPullRequests: { readonly pullRequests: BranchPickerPullRequests; readonly createdAt: number } | undefined;

/** The pull requests of `owner/repo` to list: those the picker listed a moment ago, at once, or new ones to load. */
export function getBranchPickerPullRequests(gitHubService: IGitHubService, owner: string, repo: string): BranchPickerPullRequests {
	const recent = recentPullRequests;
	if (recent && recent.pullRequests.isOf(gitHubService, owner, repo) && Date.now() - recent.createdAt < RECENT_PULL_REQUESTS_DURATION) {
		return recent.pullRequests;
	}
	const pullRequests = new BranchPickerPullRequests(gitHubService, owner, repo);
	recentPullRequests = { pullRequests, createdAt: Date.now() };
	return pullRequests;
}

/**
 * The open pull requests of a GitHub repository that the base branch picker of a new session lists: those waiting for
 * the user's review, then those assigned to the user, then the others, most recently updated first. Pull requests from
 * forks are left out, as the repository's remote has no head branch for them.
 */
export class BranchPickerPullRequests {

	private _pullRequests: readonly IGitHubPullRequestSummary[] = [];
	private _cursor: string | undefined;
	private _hasNextPage = false;
	private _loaded = false;
	private readonly _sequencer = new Sequencer();

	constructor(
		private readonly _gitHubService: IGitHubService,
		readonly owner: string,
		readonly repo: string,
	) { }

	/** Whether these are the pull requests of `owner/repo` that `gitHubService` lists. */
	isOf(gitHubService: IGitHubService, owner: string, repo: string): boolean {
		return this._gitHubService === gitHubService && this.owner === owner && this.repo === repo;
	}

	/** Whether the first page loaded. */
	get loaded(): boolean {
		return this._loaded;
	}

	/** Loads the first few pull requests, those waiting for the user's review and assigned to the user first. */
	load(): Promise<void> {
		return this._sequencer.queue(async () => {
			if (this._loaded) {
				return;
			}
			const [page, waitingForReview, assigned] = await Promise.all([
				this._gitHubService.getPullRequests(this.owner, this.repo, undefined, FIRST_LOAD_SIZE),
				// The groups only order the list, which loads without them
				this._gitHubService.getPullRequestsWaitingForReview(this.owner, this.repo, FIRST_LOAD_SIZE).catch(() => []),
				this._gitHubService.getPullRequestsAssignedToViewer(this.owner, this.repo, FIRST_LOAD_SIZE).catch(() => []),
			]);
			this._pullRequests = mergePullRequestSummaries(mergePullRequestSummaries(
				waitingForReview.map(pullRequest => ({ ...pullRequest, reviewRequestedFromViewer: true })),
				assigned.map(pullRequest => ({ ...pullRequest, assignedToViewer: true }))),
				page.pullRequests);
			this._cursor = page.cursor;
			this._hasNextPage = page.hasNextPage && page.cursor !== undefined;
			this._loaded = true;
		});
	}

	/** The loaded pull requests: those waiting for the user's review, then those assigned to the user, then the others. */
	getAll(): readonly IGitHubPullRequestSummary[] {
		const available = this._pullRequests.filter(pullRequest => !pullRequest.isCrossRepository);
		return [
			...available.filter(pullRequest => pullRequest.reviewRequestedFromViewer),
			...available.filter(pullRequest => !pullRequest.reviewRequestedFromViewer && pullRequest.assignedToViewer),
			...available.filter(pullRequest => !pullRequest.reviewRequestedFromViewer && !pullRequest.assignedToViewer),
		];
	}

	/** The loaded pull requests that match `query`. */
	getMatches(query: string): readonly IGitHubPullRequestSummary[] {
		// Untrimmed, as the list filters the rows it is updated with again
		const normalizedQuery = query.toLowerCase();
		return this.getAll().filter(pullRequest => getPullRequestFilterText(pullRequest).toLowerCase().includes(normalizedQuery));
	}

	/** Loads more pages, a few at most, until a loaded pull request matches `query`. Resolves whether it loaded any. */
	findMore(query: string, token: CancellationToken): Promise<boolean> {
		return this._sequencer.queue(async () => {
			let loadedMore = false;
			for (let page = 0; page < MAX_FILTER_PAGES && this._loaded && this._hasNextPage && !token.isCancellationRequested && this.getMatches(query).length === 0; page++) {
				const result = await this._gitHubService.getPullRequests(this.owner, this.repo, this._cursor);
				this._pullRequests = mergePullRequestSummaries(this._pullRequests, result.pullRequests);
				this._cursor = result.cursor;
				this._hasNextPage = result.hasNextPage && result.cursor !== undefined;
				loadedMore = true;
			}
			return loadedMore;
		});
	}
}

/** The item id of the row of pull request `pullRequestNumber`; branch names cannot contain `:`. */
function getPullRequestItemId(pullRequestNumber: number): string {
	return `pullRequest:${pullRequestNumber}`;
}

function getPullRequestLabel(pullRequestNumber: number, title: string): string {
	return localize({ key: 'agentHostSessionConfig.pullRequestLabel', comment: ['{0} is the number of a pull request, {1} its title'] }, "#{0} {1}", pullRequestNumber, title);
}

/** Remembers the label of `pullRequest`, picked as `url`, for {@link getPickedPullRequest}. */
export function rememberPullRequestLabel(url: string, pullRequest: IGitHubPullRequestSummary): void {
	pullRequestLabels.set(url, getPullRequestLabel(pullRequest.number, pullRequest.title));
}

/**
 * Remembers that the base branch picker of the new session `sessionId` checked the head branch of `pullRequest` out in
 * its folder, or, for `undefined`, that it checked out a branch instead, as the host does.
 */
export function setCheckedOutPullRequest(sessionId: string, pullRequest: IGitHubPullRequestSummary | undefined): void {
	if (pullRequest) {
		checkedOutPullRequests.set(sessionId, { label: getPullRequestLabel(pullRequest.number, pullRequest.title), branch: pullRequest.headRef });
	} else {
		checkedOutPullRequests.delete(sessionId);
	}
}

/**
 * The pull request the new session `sessionId` starts from instead of a base branch: the one at `pullRequestUrl`, which
 * its config checks out in a new worktree, labeled with its title once it was picked, else its number only, or the one
 * whose head branch the picker checked out in its folder while `branch` is that branch.
 */
export function getPickedPullRequest(sessionId: string, pullRequestUrl: string | undefined, branch: unknown): { readonly label: string; readonly inWorktree: boolean } | undefined {
	if (pullRequestUrl) {
		const number = parsePullRequestUrl(pullRequestUrl)?.number;
		const label = pullRequestLabels.get(pullRequestUrl) ?? (number !== undefined ? localize('agentHostSessionConfig.pullRequestNumber', "#{0}", number) : pullRequestUrl);
		return { label, inWorktree: true };
	}
	const checkedOut = checkedOutPullRequests.get(sessionId);
	return checkedOut && branch === checkedOut.branch ? { label: checkedOut.label, inWorktree: false } : undefined;
}

/** The row of `pullRequest`, in the group `groupTitle`, which runs `select` with it. */
function toPullRequestRow(pullRequest: IGitHubPullRequestSummary, groupTitle: string, select: (pullRequest: IGitHubPullRequestSummary) => void): IActionListItem<IConfigPickerItem> {
	const label = getPullRequestLabel(pullRequest.number, pullRequest.title);
	const updated = fromNow(new Date(pullRequest.updatedAt), true, true);
	const id = getPullRequestItemId(pullRequest.number);
	return {
		kind: ActionListItemKind.Action,
		label,
		description: localize('agentHostSessionConfig.pullRequestDescription', "@{0} \u00b7 updated {1}", pullRequest.author.login, updated),
		// The list filters the rows it is updated with again, by their label and description only otherwise
		filterText: getPullRequestFilterText(pullRequest),
		ariaDescription: pullRequest.isDraft
			? localize('agentHostSessionConfig.draftPullRequestAriaDescription', "Draft pull request by {0}, updated {1}", pullRequest.author.login, updated)
			: localize('agentHostSessionConfig.pullRequestAriaDescription', "Pull request by {0}, updated {1}", pullRequest.author.login, updated),
		group: { title: groupTitle, icon: pullRequest.isDraft ? Codicon.gitPullRequestDraft : Codicon.gitPullRequest },
		item: { id, value: id, label, run: () => select(pullRequest) },
	};
}

/** The row a group of pull requests, `groupTitle`, shows while they load. */
function createPullRequestsLoadingRow(groupTitle: string): IActionListItem<IConfigPickerItem> {
	const label = localize('agentHostSessionConfig.pullRequestsLoading', "Loading pull requests\u2026");
	return {
		kind: ActionListItemKind.Action,
		label,
		disabled: true,
		group: { title: groupTitle, icon: ThemeIcon.modify(Codicon.loading, 'spin') },
		item: { id: 'pullRequests:loading', value: '', label },
	};
}

/**
 * Lists the rows of `pullRequests` after `actionItems`, the branch rows of a base branch picker, each running `select`
 * with its pull request: those that match `query`, or without one, the first few as recent ones and then, below an
 * unlabeled separator, those created in the last 48 hours, newest first, `olderBranches`, the branch rows not listed
 * as recent, and the other pull requests loaded.
 */
export function appendPullRequestRows(actionItems: IActionListItem<IConfigPickerItem>[], pullRequests: BranchPickerPullRequests, query: string | undefined, olderBranches: readonly IActionListItem<IConfigPickerItem>[], select: (pullRequest: IGitHubPullRequestSummary) => void): void {
	const toRows = (list: readonly IGitHubPullRequestSummary[], groupTitle: string) => list.map(pullRequest => toPullRequestRow(pullRequest, groupTitle, select));
	if (query) {
		appendGroup(actionItems, PULL_REQUESTS_GROUP_LABEL, pullRequests.loaded ? toRows(pullRequests.getMatches(query), PULL_REQUESTS_GROUP_LABEL) : [createPullRequestsLoadingRow(PULL_REQUESTS_GROUP_LABEL)]);
		return;
	}
	const all = pullRequests.loaded ? pullRequests.getAll() : [];
	const others = all.slice(RECENT_PULL_REQUEST_LIMIT);
	const createdSince = Date.now() - NEW_PULL_REQUEST_AGE;
	const isNew = (pullRequest: IGitHubPullRequestSummary) => Date.parse(pullRequest.createdAt) >= createdSince;
	appendGroup(actionItems, RECENT_PULL_REQUESTS_GROUP_LABEL, pullRequests.loaded
		? toRows(all.slice(0, RECENT_PULL_REQUEST_LIMIT), RECENT_PULL_REQUESTS_GROUP_LABEL)
		: [createPullRequestsLoadingRow(RECENT_PULL_REQUESTS_GROUP_LABEL)]);
	appendGroup(actionItems, undefined, [
		...toRows(others.filter(isNew).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), PULL_REQUESTS_GROUP_LABEL),
		...olderBranches,
		...toRows(others.filter(pullRequest => !isNew(pullRequest)), PULL_REQUESTS_GROUP_LABEL),
	]);
}

function appendGroup(actionItems: IActionListItem<IConfigPickerItem>[], label: string | undefined, rows: readonly IActionListItem<IConfigPickerItem>[]): void {
	if (rows.length > 0) {
		actionItems.push(...(actionItems.length > 0 ? [{ kind: ActionListItemKind.Separator, label }] : []), ...rows);
	}
}
