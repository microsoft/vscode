/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { constObservable, IObservable, IReader } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { BRANCH_CHANGES_CHANGESET_ID, IChat, ISession, ISessionChangeset, ISessionChangesetFolderFailure, ISessionChangesetOperation, ISessionChangesSummary, ISessionFileChange, ISessionWorkspace, UNCOMMITTED_CHANGES_CHANGESET_ID } from '../../../services/sessions/common/session.js';
import { ChangesViewMode, IsolationMode } from './changes.js';
import type { IChangesRepository, IChangesRepositoryGroup } from './changesRepositories.js';

export interface ActiveSessionState {
	readonly isolationMode: IsolationMode;
	readonly hasGitRepository: boolean;
	readonly branchName: string | undefined;
	readonly baseBranchName: string | undefined;
	readonly upstreamBranchName: string | undefined;
	readonly isMergeBaseBranchProtected: boolean | undefined;
	readonly incomingChanges: number | undefined;
	readonly outgoingChanges: number | undefined;
	readonly uncommittedChanges: number | undefined;
	readonly hasBranchChanges: boolean | undefined;
	readonly hasGitHubRemote: boolean | undefined;
	readonly hasPullRequest: boolean | undefined;
	readonly hasOpenPullRequest: boolean | undefined;
	readonly hasGitOperationInProgress: boolean | undefined;
}

export const IChangesViewService = createDecorator<IChangesViewService>('changesViewService');

/**
 * Resolves the changeset shown when there is no explicit selection: the
 * changeset marked as default, otherwise the first enabled changeset.
 */
export function findDefaultChangeset(changesets: readonly ISessionChangeset[], reader: IReader | undefined): ISessionChangeset | undefined {
	return changesets.find(c => c.isDefault.read(reader))
		?? changesets.find(c => c.isEnabled.read(reader));
}

/**
 * Whether the Changes show the changes of `changeset` one repository at a time, never those of all of them at once: those
 * of Git state, whose branch, base and pull request are each repository's own.
 */
export function isChangesetOfOneRepository(changeset: Pick<ISessionChangeset, 'id'> | undefined): boolean {
	return changeset?.id === BRANCH_CHANGES_CHANGESET_ID || changeset?.id === UNCOMMITTED_CHANGES_CHANGESET_ID;
}

export interface IChangesViewSectionCollapseState {
	readonly checks: boolean;
}

export type ChangesViewSection = keyof IChangesViewSectionCollapseState;

export interface IChangesDetailsViewState {
	readonly focus: readonly string[];
	readonly selection: readonly string[];
	readonly expanded: Readonly<Record<string, 0 | 1>>;
	readonly scrollTop: number;
}

export interface IChangesDetailsViewStateTransfer {
	readonly from: URI;
	readonly to: URI;
}

/** Observables describing the changes of one session. */
export interface IChangesSessionObservables {
	readonly resourceObs: IObservable<URI | undefined>;
	readonly typeObs: IObservable<string | undefined>;
	readonly isVirtualWorkspaceObs: IObservable<boolean>;
	readonly hasGitRepositoryObs: IObservable<boolean>;
	readonly reviewCommentCountByFileObs: IObservable<Map<string, number>>;
	readonly agentFeedbackCountByFileObs: IObservable<Map<string, number>>;
	readonly changesetsLoadingObs: IObservable<boolean>;
	readonly changesetsObs: IObservable<readonly ISessionChangeset[] | undefined>;
	readonly changesetObs: IObservable<ISessionChangeset | undefined>;
	readonly changesetLoadingObs: IObservable<boolean>;
	readonly changesetOperationsObs: IObservable<readonly ISessionChangesetOperation[]>;
	readonly changesObs: IObservable<readonly ISessionFileChange[]>;
	readonly loadingObs: IObservable<boolean>;
	readonly changesSummaryObs: IObservable<ISessionChangesSummary | undefined>;
	readonly sectionCollapseStateObs: IObservable<IChangesViewSectionCollapseState>;
	readonly stateObs: IObservable<ActiveSessionState | undefined>;
	/** The base branch ref of the chat's primary folder (e.g. `refs/remotes/origin/main`), read live and never retained across sessions. */
	readonly baseBranchRefObs: IObservable<string | undefined>;
	/** The repositories the changes are grouped by; empty when they are not grouped (see the service's grouping). */
	readonly repositoriesObs: IObservable<readonly IChangesRepository[]>;
	/**
	 * The repository whose changes {@link changesObs} has, or `undefined` for all of them: the picked one, else, for a
	 * changeset shown one repository at a time (see {@link isChangesetOfOneRepository}), the one of the workspace's default
	 * folder. Always `undefined` when the changes are not in several repositories.
	 */
	readonly repositoryObs: IObservable<IChangesRepository | undefined>;
	/**
	 * The changeset whose changeset-scoped operations {@link changesetOperationsObs} has: that of {@link repositoryObs} on its
	 * own, with its Git state, base branch and pull request, else {@link changesetObs}.
	 */
	readonly operationsChangesetObs: IObservable<ISessionChangeset | undefined>;
}

/** The session a changes view or actions bar acts on, with that session's changes observables. */
export interface IChangesSessionScope {
	readonly session: IObservable<ISession | undefined>;
	/** The chat the host shows of {@link session}. */
	readonly chat: IObservable<IChat | undefined>;
	readonly changes: IChangesSessionObservables;
	/** Whether the session is that of the main window, whose workspace is mounted and whose keys are bound globally. */
	readonly isMainWindow: boolean;
	/**
	 * The command context of the window host whose session this is. Actions that name the session pass it too, so they act on
	 * that host, such as a chat window, rather than on another that shows the session.
	 */
	readonly hostCommandContext?: { readonly sessionHostId: string };
}

/**
 * The scope of the Changes editor that UI is created in, such as the header that shows its picker: UI injects it as it does
 * its session host. `undefined` outside a Changes editor, where UI takes the scope of its window.
 */
export interface IChangesEditorScope {
	readonly _serviceBrand: undefined;
	readonly scope: IChangesSessionScope | undefined;
	/**
	 * Whether the Changes editor does not show the changes of its scope yet: while it resolves the diffs of an input it
	 * switched to, or while those changes load. Its header shows no stats meanwhile, which could be of other changes.
	 */
	readonly changesPendingObs?: IObservable<boolean>;
}

export const IChangesEditorScope = createDecorator<IChangesEditorScope>('changesEditorScope');

/** The {@link IChangesEditorScope} of UI outside a Changes editor. */
export class NoChangesEditorScope implements IChangesEditorScope {
	declare readonly _serviceBrand: undefined;
	readonly scope = undefined;
}

/** The changes observables of the active session, assembled from the service's `activeSession*` observables. */
export function getActiveSessionChanges(service: IChangesViewService): IChangesSessionObservables {
	return {
		resourceObs: service.activeSessionResourceObs,
		typeObs: service.activeSessionTypeObs,
		isVirtualWorkspaceObs: service.activeSessionIsVirtualWorkspaceObs,
		hasGitRepositoryObs: service.activeSessionHasGitRepositoryObs,
		reviewCommentCountByFileObs: service.activeSessionReviewCommentCountByFileObs,
		agentFeedbackCountByFileObs: service.activeSessionAgentFeedbackCountByFileObs,
		changesetsLoadingObs: service.activeSessionChangesetsLoadingObs,
		changesetsObs: service.activeSessionChangesetsObs,
		changesetObs: service.activeSessionChangesetObs,
		changesetLoadingObs: service.activeSessionChangesetLoadingObs,
		changesetOperationsObs: service.activeSessionChangesetOperationsObs,
		changesObs: service.activeSessionChangesObs,
		loadingObs: service.activeSessionLoadingObs,
		changesSummaryObs: service.activeSessionChangesSummaryObs,
		sectionCollapseStateObs: service.activeSessionSectionCollapseStateObs,
		stateObs: service.activeSessionStateObs,
		baseBranchRefObs: service.activeSessionBaseBranchRefObs,
		repositoriesObs: service.activeSessionRepositoriesObs,
		repositoryObs: service.activeSessionRepositoryObs,
		operationsChangesetObs: service.activeSessionOperationsChangesetObs,
	};
}

/**
 * The changes observables of `chat` of `session`, else of its main chat, using the cheaper ones of the active session when
 * `active`, the session and chat they are of, shows them: the same session, and the same chat unless none is given.
 */
export function getChangesOfSession(service: IChangesViewService, active: { readonly session: ISession | undefined; readonly chat: IChat | undefined }, session: ISession, chat?: IChat): IChangesSessionObservables {
	return session === active.session && (!chat || chat === active.chat)
		? getActiveSessionChanges(service)
		: service.getSessionChanges(constObservable(session), constObservable(chat ?? session.mainChat.get()));
}

export interface IChangesViewService {
	readonly _serviceBrand: undefined;

	/** Creates the changes observables for the given session; the `activeSession*` observables are this over the active session. */
	/**
	 * The changes of `chatObs` of a session: such as for a Changes editor, which shows the changes of its own chat whichever
	 * chat is active.
	 */
	getSessionChanges(sessionObs: IObservable<ISession | undefined>, chatObs: IObservable<IChat | undefined>): IChangesSessionObservables;

	readonly activeSessionResourceObs: IObservable<URI | undefined>;
	readonly activeSessionTypeObs: IObservable<string | undefined>;
	readonly activeSessionIsVirtualWorkspaceObs: IObservable<boolean>;
	readonly activeSessionChangesObs: IObservable<readonly ISessionFileChange[]>;
	readonly activeSessionChangesSummaryObs: IObservable<ISessionChangesSummary | undefined>;
	readonly activeSessionChangesetsObs: IObservable<readonly ISessionChangeset[] | undefined>;
	readonly activeSessionChangesetsLoadingObs: IObservable<boolean>;
	readonly activeSessionChangesetObs: IObservable<ISessionChangeset | undefined>;
	readonly activeSessionChangesetLoadingObs: IObservable<boolean>;
	readonly activeSessionChangesetOperationsObs: IObservable<readonly ISessionChangesetOperation[]>;
	readonly activeSessionHasGitRepositoryObs: IObservable<boolean>;
	readonly activeSessionReviewCommentCountByFileObs: IObservable<Map<string, number>>;
	readonly activeSessionAgentFeedbackCountByFileObs: IObservable<Map<string, number>>;
	readonly activeSessionStateObs: IObservable<ActiveSessionState | undefined>;
	/** The base branch ref of the active chat's primary folder (e.g. `refs/remotes/origin/main`), read live and never retained across sessions. */
	readonly activeSessionBaseBranchRefObs: IObservable<string | undefined>;
	readonly activeSessionLoadingObs: IObservable<boolean>;
	readonly activeSessionSectionCollapseStateObs: IObservable<IChangesViewSectionCollapseState>;
	readonly activeSessionRepositoriesObs: IObservable<readonly IChangesRepository[]>;
	readonly activeSessionRepositoryObs: IObservable<IChangesRepository | undefined>;
	readonly activeSessionOperationsChangesetObs: IObservable<ISessionChangeset | undefined>;

	/**
	 * Shows the changes of one repository (by its root) of `chat` of `session`, which default to those of the main window,
	 * or of all of them (`undefined`), which a changeset shown one repository at a time shows of its default repository. It
	 * filters the selected changeset; the changeset stays selected. Selecting another changeset clears it.
	 */
	setRepository(repositoryRoot: URI | undefined, session?: ISession, chat?: IChat): void;

	/** Why the changes of `repository` could not be loaded, among the `failures` a changeset reports per folder, if they could not. */
	findRepositoryFailure(repository: IChangesRepository, failures: readonly ISessionChangesetFolderFailure[]): ISessionChangesetFolderFailure | undefined;

	/**
	 * Groups items by the repositories of a session's Changes, in repository order, with those outside every repository last.
	 * A repository whose changes failed is listed with its failure, also without items; one without items otherwise is left out.
	 */
	groupByRepository<T>(items: readonly T[], getResource: (item: T) => URI, repositories: readonly IChangesRepository[], failures?: readonly ISessionChangesetFolderFailure[]): IChangesRepositoryGroup<T>[];

	/**
	 * The root of the one repository that all of the several folders of `workspace` are in, whose Changes are not grouped,
	 * for labelling them relative to it; `undefined` for a workspace of one folder or of several repositories.
	 */
	getSharedRepositoryRoot(workspace: ISessionWorkspace | undefined): URI | undefined;

	/** Selects the changeset of `chat` of `session`, which default to those of the main window. */
	setChangesetId(changesetId: string | undefined, session?: ISession, chat?: IChat): void;
	/** Shows a transient changeset in `chat` of `session`, which default to those of the main window. */
	showChangeset(changeset: ISessionChangeset, session?: ISession, chat?: IChat): void;

	readonly viewModeObs: IObservable<ChangesViewMode>;
	setViewMode(mode: ChangesViewMode): void;
	setSectionCollapsed(sessionResource: URI, section: ChangesViewSection, collapsed: boolean): void;
	readonly detailsViewStateTransferObs: IObservable<IChangesDetailsViewStateTransfer | undefined>;
	getDetailsViewState(sessionResource: URI, viewMode: ChangesViewMode): IChangesDetailsViewState | undefined;
	setDetailsViewState(sessionResource: URI, viewMode: ChangesViewMode, state: IChangesDetailsViewState): void;

	/** Sets the review state of files of the selected changeset of `session`, which defaults to the active session. */
	setChangesetFilesReviewState(resources: readonly URI[], reviewed: boolean, session?: ISession, chat?: IChat): void;
}
