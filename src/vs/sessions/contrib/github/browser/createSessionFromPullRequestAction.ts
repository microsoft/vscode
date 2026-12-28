/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isMobile, isWeb } from '../../../../base/common/platform.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { observableFromEvent, waitForState } from '../../../../base/common/observable.js';
import { equalsIgnoreCase } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { parsePullRequestUrl } from '../../../../platform/github/common/githubUrls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { CLOSE_MOBILE_SIDEBAR_DRAWER_COMMAND_ID } from '../../../browser/workbench.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ISessionSection, SessionSectionHasGitHubRepositoryContext, SessionSectionHasNonCloudRepositoryContext, SessionSectionTypeContext } from '../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { IGitHubService, isGitHubReferenceSupported } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IGitHubPullRequestSummary } from '../../../../workbench/contrib/sessions/common/github/types.js';
import { createPullRequestUrl, mergePullRequestSummaries, pullRequestMatchesQuery } from '../../../../workbench/contrib/sessions/common/github/utils.js';
import { createPullRequestBootstrapPrompt, createPullRequestContextAttachment, createPullRequestQuickPickItems, getExistingPullRequests, IPullRequestQuickPickItem, IPullRequestSessionRepository, isPullRequestAvailable, resolvePullRequestSessionRepository } from './pullRequestPicker.js';
import { createAndOpenPullRequestSession } from './pullRequestSessionCreation.js';

export const NEW_SESSION_FROM_PULL_REQUEST_COMMAND_ID = 'workbench.agentSessions.newSessionFromPullRequest';

registerAction2(class NewSessionFromPullRequestAction extends Action2 {
	constructor() {
		super({
			id: NEW_SESSION_FROM_PULL_REQUEST_COMMAND_ID,
			title: localize2('newSessionFromPullRequest', "New Session from Pull Request"),
			icon: Codicon.gitPullRequestCreate,
			precondition: ChatContextKeys.enabled,
			menu: {
				id: Menus.SessionSectionNewSession,
				group: 'navigation',
				order: 2,
				when: ContextKeyExpr.and(
					ChatContextKeys.enabled,
					SessionSectionHasGitHubRepositoryContext,
					SessionSectionHasNonCloudRepositoryContext,
					ContextKeyExpr.or(SessionSectionTypeContext.isEqualTo('workspace'), SessionSectionTypeContext.isEqualTo('repository'))
				),
			},
		});
	}

	override async run(accessor: ServicesAccessor, context?: ISessionSection): Promise<void> {
		if (!context) {
			return;
		}

		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const notificationService = accessor.get(INotificationService);
		const gitHubService = accessor.get(IGitHubService);
		const sessionsService = accessor.get(ISessionsService);
		const quickInputService = accessor.get(IQuickInputService);
		const commandService = accessor.get(ICommandService);
		const picker = quickInputService.createQuickPick<IPullRequestQuickPickItem>({ useSeparators: true });
		const store = new DisposableStore();
		const pickerCts = store.add(new CancellationTokenSource());
		let sessionCreated = false;
		picker.title = localize('newSessionFromPullRequest.title', "New Session from Pull Request");
		picker.placeholder = localize('newSessionFromPullRequest.resolvingRepository', "Resolving GitHub repository...");
		picker.matchOnDescription = true;
		picker.matchOnDetail = true;
		picker.sortByLabel = false;
		picker.enabled = false;
		picker.busy = true;
		store.add(picker.onDidHide(() => {
			if (!sessionCreated) {
				pickerCts.cancel();
			}
			store.dispose();
		}));
		store.add(picker);
		picker.show();

		let repository;
		try {
			repository = await resolvePullRequestSessionRepository(context.sessions);
		} catch (error) {
			picker.hide();
			if (!isCancellationError(error)) {
				notificationService.error(localize('createSessionFromPullRequest.resolveGitHubRepositoryError', "Failed to resolve the GitHub repository: {0}", toErrorMessage(error)));
			}
			return;
		}
		if (store.isDisposed) {
			return;
		}
		if (!repository) {
			picker.hide();
			notificationService.warn(localize('createSessionFromPullRequest.noGitHubRepository', "No GitHub repository could be resolved for this workspace."));
			return;
		}

		const existingPullRequests = getExistingPullRequests(sessionsManagementService.getSessions(), repository.owner, repository.repo, context.sessions);
		picker.placeholder = localize('createSessionFromPullRequest.placeholder', "Choose a pull request");
		picker.enabled = true;

		let pullRequests: IGitHubPullRequestSummary[] = [];
		let cursor: string | undefined;
		let hasNextPage = true;
		let pagePromise: Promise<void> | undefined;
		let searchGeneration = 0;
		let waitingForReviewNumbers = new Set<number>();
		let assignedToViewerNumbers = new Set<number>();

		// The first page can arrive before the review and assignment groups are displayed.
		let displayedPullRequests: readonly IGitHubPullRequestSummary[] = [];
		let pickerQuery: string | number | undefined = '';
		picker.filterValue = value => typeof pickerQuery === 'string' ? value : '';
		const updateItems = (items: readonly IGitHubPullRequestSummary[]) => {
			displayedPullRequests = items;
			const matches = typeof pickerQuery === 'string' ? items : items.filter(pullRequest => pullRequest.number === pickerQuery);
			picker.items = createPullRequestQuickPickItems(matches, existingPullRequests);
		};
		const applyViewerGroups = (pullRequest: IGitHubPullRequestSummary): IGitHubPullRequestSummary => ({
			...pullRequest,
			reviewRequestedFromViewer: waitingForReviewNumbers.has(pullRequest.number),
			assignedToViewer: assignedToViewerNumbers.has(pullRequest.number),
		});
		const loadNextPage = (render = true): Promise<void> => {
			if (!hasNextPage) {
				return Promise.resolve();
			}
			if (!pagePromise) {
				picker.busy = true;
				const promise = gitHubService.getPullRequests(repository.owner, repository.repo, cursor).then(page => {
					pullRequests = mergePullRequestSummaries(pullRequests, page.pullRequests.map(applyViewerGroups));
					cursor = page.cursor;
					hasNextPage = page.hasNextPage && page.cursor !== undefined;
					if (render) {
						updateItems(pullRequests);
					}
				}).finally(() => {
					pagePromise = undefined;
					if (render) {
						picker.busy = false;
					}
				});
				pagePromise = promise;
				return promise;
			}
			return pagePromise;
		};
		const appendGroup = (group: readonly IGitHubPullRequestSummary[]): void => {
			if (group.some(pullRequest => isPullRequestAvailable(pullRequest, existingPullRequests))) {
				updateItems([...displayedPullRequests, ...group]);
			}
		};
		const loadGroup = async (request: Promise<readonly IGitHubPullRequestSummary[]>, groupLabel: string): Promise<readonly IGitHubPullRequestSummary[]> => {
			try {
				return await request;
			} catch (error) {
				notificationService.warn(localize('createSessionFromPullRequest.groupLoadError', "Pull requests loaded, but the {0} group could not be resolved: {1}", groupLabel, toErrorMessage(error)));
				return [];
			}
		};
		const loadInitialGroups = async (): Promise<void> => {
			const firstPage = loadNextPage(false);
			const waitingForReviewPromise = loadGroup(
				gitHubService.getPullRequestsWaitingForReview(repository.owner, repository.repo),
				localize('pullRequests.waitingForMyReview', "Waiting for My Review"),
			);
			const assignedToViewerPromise = loadGroup(
				gitHubService.getPullRequestsAssignedToViewer(repository.owner, repository.repo),
				localize('pullRequests.assignedToMe', "Assigned to Me"),
			);
			const waitingForReview = await waitingForReviewPromise;
			waitingForReviewNumbers = new Set(waitingForReview.map(pullRequest => pullRequest.number));
			pullRequests = mergePullRequestSummaries(pullRequests, waitingForReview.map(applyViewerGroups));
			appendGroup(waitingForReview);

			const assignedToViewer = (await assignedToViewerPromise).filter(pullRequest => !waitingForReviewNumbers.has(pullRequest.number));
			assignedToViewerNumbers = new Set(assignedToViewer.map(pullRequest => pullRequest.number));
			pullRequests = mergePullRequestSummaries(pullRequests, assignedToViewer.map(applyViewerGroups));
			appendGroup(assignedToViewer);

			await firstPage;
			pullRequests = pullRequests.map(applyViewerGroups);
			updateItems(pullRequests);
			picker.busy = false;
		};
		const initialGroupsPromise = loadInitialGroups();
		const loadUntilMatch = async (query: string | number, generation: number): Promise<void> => {
			await initialGroupsPromise;
			const matches = (pullRequest: IGitHubPullRequestSummary) => typeof query === 'number'
				? pullRequest.number === query
				: isPullRequestAvailable(pullRequest, existingPullRequests) && pullRequestMatchesQuery(pullRequest, query);
			while (generation === searchGeneration && hasNextPage && !pullRequests.some(matches)) {
				await loadNextPage();
			}
		};

		store.add(picker.onDidChangeValue(value => {
			const generation = ++searchGeneration;
			const previous = pickerQuery;
			pickerQuery = getPullRequestPickerQuery(value, repository, gitHubService.enterpriseHost);
			if (typeof previous !== 'string' || typeof pickerQuery !== 'string') {
				updateItems(displayedPullRequests);
			}
			if (!pickerQuery) {
				return;
			}
			void loadUntilMatch(pickerQuery, generation).catch(error => {
				notificationService.error(localize('createSessionFromPullRequest.loadError', "Failed to load pull requests: {0}", toErrorMessage(error)));
			});
		}));
		store.add(picker.onDidAccept(async () => {
			const pullRequest = picker.selectedItems[0]?.pullRequest;
			if (!pullRequest) {
				return;
			}

			picker.enabled = false;
			picker.busy = true;
			try {
				await waitForWorktreeSessionType(sessionsManagementService, repository.folderUri, pickerCts.token);
				if (pickerCts.token.isCancellationRequested) {
					return;
				}
				await createAndOpenPullRequestSession(
					onSessionCreated => sessionsManagementService.createAndSendNewChatRequest(repository.folderUri, {
						kind: 'deferred',
						activity: localize('createSessionFromPullRequest.fetching', "Fetching pull request..."),
						async resolve() {
							const pullRequestContext = await gitHubService.getPullRequestContext(repository.owner, repository.repo, pullRequest.number);
							return {
								query: createPullRequestBootstrapPrompt(pullRequest),
								title: pullRequest.title,
								attachedContext: [createPullRequestContextAttachment(pullRequestContext)],
								hideFromTranscript: true,
							};
						},
					}, {
						pullRequestUrl: createPullRequestUrl(repository.owner, repository.repo, pullRequest.number, gitHubService.enterpriseHost),
						onSessionCreated,
					}, pickerCts.token),
					resource => sessionsService.showSession(resource),
					() => {
						sessionCreated = true;
						if (!store.isDisposed) {
							picker.hide();
						}
					},
				);
				if (isWeb && isMobile) {
					await commandService.executeCommand(CLOSE_MOBILE_SIDEBAR_DRAWER_COMMAND_ID);
				}
				sessionsService.focusActiveSession();
			} catch (error) {
				if (isCancellationError(error)) {
					return;
				}
				if (!store.isDisposed) {
					picker.hide();
				}
				notificationService.error(localize('createSessionFromPullRequest.error', "Failed to create a session from pull request #{0}: {1}", pullRequest.number, toErrorMessage(error)));
				await sessionsService.openNewSession();
			}
		}));
		void initialGroupsPromise.catch(error => {
			picker.busy = false;
			notificationService.error(localize('createSessionFromPullRequest.loadError', "Failed to load pull requests: {0}", toErrorMessage(error)));
		});
	}
});

/** Returns search text, an exact PR number, or undefined for a URL outside this repository. */
function getPullRequestPickerQuery(value: string, repository: IPullRequestSessionRepository, enterpriseHost: string | undefined): string | number | undefined {
	const url = value.trim();
	const target = /^https?:\/\/[^/]/i.test(url) ? parsePullRequestUrl(url) : undefined;
	if (!target) {
		return value;
	}
	return isGitHubReferenceSupported(URI.parse(url), enterpriseHost)
		&& equalsIgnoreCase(target.owner, repository.owner) && equalsIgnoreCase(target.repo, repository.repo)
		? target.number : undefined;
}

async function waitForWorktreeSessionType(sessionsManagementService: ISessionsManagementService, folderUri: URI, token: CancellationToken): Promise<void> {
	const isAvailable = () => sessionsManagementService.getSessionTypesForFolder(folderUri)
		.some(candidate => candidate.sessionType.supportsWorktreeConfiguration === true);
	if (isAvailable()) {
		return;
	}
	await waitForState(
		observableFromEvent(sessionsManagementService.onDidChangeSessionTypes, isAvailable),
		available => available,
		undefined,
		token,
	);
}
