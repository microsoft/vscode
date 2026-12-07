/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { LRUCache, ResourceMap } from '../../../../base/common/map.js';
import { derived, derivedObservableWithCache, derivedOpts, IObservable, IReader, ISettableObservable, ITransaction, observableSignal, observableSignalFromEvent, observableValue, transaction } from '../../../../base/common/observable.js';
import { basename, isEqual, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID, AGENT_HOST_MERGE_CHANGESET_OPERATION_ID } from '../../../../platform/agentHost/common/agentHostChangesetOperationService.js';
import { bindContextKey } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { getMainWindowHost, ISessionHost, ISessionHostService } from '../../../services/sessions/browser/sessionHost.js';
import { BRANCH_CHANGES_CHANGESET_ID, IChat, ISession, ISessionChangeset, ISessionChangesetFolderFailure, ISessionChangesetOperation, ISessionChangesSummary, ISessionFileChange, ISessionFolder, ISessionGitRepository, ISessionRepository, ISessionWorkspace, SessionRepositoryKind, isSessionCreated, sessionFileChangesEqual, SESSION_CHANGES_CHANGESET_ID, SessionChangesetOperationScope } from '../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../../sessions/common/sessionsManagement.js';
import { AGENT_FEEDBACK_NEW_SESSION_RESOURCE, IAgentFeedbackService } from '../../sessions/browser/agentFeedback.js';
import { AgentFeedbackState } from '../../sessions/browser/agentFeedbackModel.js';
import { ICodeReviewService, PRReviewStateKind } from '../../sessions/browser/codeReviewService.js';
import { ChangesViewMode, IsolationMode } from '../../sessions/common/changes.js';
import { getChangesEditorFileResource } from './changesEditorLabels.js';
import type { IChangesRepository, IChangesRepositoryGroup } from '../../sessions/common/changesRepositories.js';
import { ActiveSessionState, ChangesViewSection, findDefaultChangeset, IChangesDetailsViewState, IChangesDetailsViewStateTransfer, IChangesSessionObservables, IChangesViewSectionCollapseState, IChangesViewService, getActiveSessionChanges, getChangesOfSession, isChangesetOfOneRepository } from '../../sessions/common/changesViewService.js';

export const ChangesetReviewSupportContext = new RawContextKey<boolean>('sessions.changesetReviewSupport', false);
export const ChangesHasRepositoriesContext = new RawContextKey<boolean>('sessions.changesHasRepositories', false, localize('changesHasRepositories', "Whether the changes of the chat are in several repositories"));
export const ChangesetReviewedFilesContext = new RawContextKey<string[]>('sessions.changesetReviewedFiles', []);
export const ChangesetHasOperationsContext = new RawContextKey<boolean>('sessions.changesetHasOperations', false);

const DEFAULT_SECTION_COLLAPSE_STATE: IChangesViewSectionCollapseState = Object.freeze({
	checks: true,
});

interface IStoredChangesViewState {
	readonly sessionResource: string;
	readonly detailsViewState?: Partial<Record<ChangesViewMode, IChangesDetailsViewState>>;
}

interface IChatChangesetSelection {
	readonly selectedChangesetId: string;
	readonly transientChangeset?: ISessionChangeset;
}

interface ISessionChangesetSelections {
	readonly chats: ResourceMap<IChatChangesetSelection>;
}

interface IActiveChangesState {
	readonly changeset: ISessionChangeset | undefined;
	readonly changes: readonly ISessionFileChange[];
	readonly isLoading: boolean;
	readonly preservingEquivalentChangeset: boolean;
}

interface IActiveChangesetProjection {
	readonly sessionResource: URI | undefined;
	readonly workspace: ISessionWorkspace | undefined;
	readonly changeset: ISessionChangeset | undefined;
}

const SESSION_VIEW_STATE_STORAGE_KEY = 'changesView.sessionViewState';
const SESSION_VIEW_STATE_LIMIT = 100;

function isEquivalentChangeset(a: ISessionChangeset | undefined, b: ISessionChangeset | undefined): boolean {
	return a === b || !!a?.resource && !!b?.resource && a.id === b.id && isEqual(a.resource, b.resource);
}

function changesetWorkspaceScopeEqual(a: ISessionWorkspace | undefined, b: ISessionWorkspace | undefined): boolean {
	if (a === b) {
		return true;
	}
	if (!a || !b || a.folders.length !== b.folders.length) {
		return false;
	}
	return a.folders.every((folder, index) => {
		const otherFolder = b.folders[index];
		return isEqual(folder.root, otherFolder.root)
			&& isEqual(folder.workingDirectory, otherFolder.workingDirectory)
			&& isEqual(folder.gitRepository?.uri, otherFolder.gitRepository?.uri)
			&& folder.gitRepository?.branchName === otherFolder.gitRepository?.branchName
			&& folder.gitRepository?.baseBranchName === otherFolder.gitRepository?.baseBranchName;
	});
}

function canPreserveChangesetWhileCatalogueLoads(
	lastValue: IActiveChangesetProjection | undefined,
	sessionResource: URI,
	workspace: ISessionWorkspace | undefined,
	mainWorkspace: ISessionWorkspace | undefined,
	selectedChangesetId: string | undefined,
	isMainChat: boolean,
): lastValue is IActiveChangesetProjection & { readonly changeset: ISessionChangeset } {
	// Without an explicit selection a nested chat's default is unknown until its
	// catalogue loads, so only the main chat keeps Branch Changes implicitly.
	const expectedChangesetId = selectedChangesetId ?? (isMainChat ? BRANCH_CHANGES_CHANGESET_ID : undefined);
	if (!lastValue?.changeset
		|| !isEqual(lastValue.sessionResource, sessionResource)
		|| lastValue.changeset.id !== BRANCH_CHANGES_CHANGESET_ID
		|| expectedChangesetId !== lastValue.changeset.id) {
		return false;
	}
	return changesetWorkspaceScopeEqual(lastValue.workspace, mainWorkspace)
		&& changesetWorkspaceScopeEqual(workspace, mainWorkspace);
}

export class ChangesViewService extends Disposable implements IChangesViewService {

	declare readonly _serviceBrand: undefined;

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
	readonly activeSessionBaseBranchRefObs: IObservable<string | undefined>;
	readonly activeSessionLoadingObs: IObservable<boolean>;
	readonly activeSessionSectionCollapseStateObs: IObservable<IChangesViewSectionCollapseState>;
	readonly activeSessionRepositoriesObs: IObservable<readonly IChangesRepository[]>;
	readonly activeSessionRepositoryObs: IObservable<IChangesRepository | undefined>;
	readonly activeSessionOperationsChangesetObs: IObservable<ISessionChangeset | undefined>;

	/** The repository each chat shows the changes of, by session and chat; absent for all of them. */
	private readonly _repositorySelectionsBySession = new ResourceMap<ResourceMap<URI>>();
	private readonly _repositorySelectionChanged = observableSignal('changesView.repositorySelectionChanged');

	private readonly _sectionCollapseStateBySession = new ResourceMap<IChangesViewSectionCollapseState>();
	private readonly _sectionCollapseStateChanged = observableSignal('changesView.sectionCollapseStateChanged');
	private readonly _detailsViewStateBySession = new LRUCache<string, Partial<Record<ChangesViewMode, IChangesDetailsViewState>>>(SESSION_VIEW_STATE_LIMIT);
	readonly detailsViewStateTransferObs = observableValue<IChangesDetailsViewStateTransfer | undefined>(this, undefined);

	private readonly _changesetSelectionsBySession = new ResourceMap<ISessionChangesetSelections>();
	private readonly _changesetSelectionChanged = observableSignal('changesView.changesetSelectionChanged');

	setChangesetId(changesetId: string | undefined, session?: ISession, chat?: IChat): void {
		const activeSession = session ?? this._mainWindowHost.session.get();
		const activeChat = session ? chat : this._mainWindowHost.chat.get();
		if (!activeSession || !activeChat) {
			return;
		}

		const currentSelection = this._changesetSelectionsBySession.get(activeSession.resource)?.chats.get(activeChat.resource);
		if (currentSelection?.selectedChangesetId === changesetId
			&& currentSelection?.transientChangeset === undefined) {
			return;
		}

		const shownChangesetId = this._getShownChangesetId(activeSession.resource, activeChat);
		transaction(tx => {
			this._setChatChangesetSelection(activeSession.resource, activeChat.resource, changesetId
				? { selectedChangesetId: changesetId }
				: undefined);
			if (this._changesetSelectionsBySession.get(activeSession.resource)?.chats.size === 0) {
				this._changesetSelectionsBySession.delete(activeSession.resource);
			}
			this._changesetSelectionChanged.trigger(tx);
			this._resetRepositorySelection(activeSession.resource, activeChat, shownChangesetId, tx);
		});
	}

	setRepository(repositoryRoot: URI | undefined, session?: ISession, chat?: IChat): void {
		const activeSession = session ?? this._mainWindowHost.session.get();
		const activeChat = session ? chat : this._mainWindowHost.chat.get();
		if (!activeSession || !activeChat) {
			return;
		}
		this._setRepositorySelection(activeSession.resource, activeChat.resource, repositoryRoot, undefined);
	}

	/**
	 * Picks the repository a chat shows the changes of, or none (`undefined`). Selecting another changeset clears it (see
	 * {@link _resetRepositorySelection}): it then shows all repositories again, or the default one of a changeset shown one
	 * repository at a time.
	 */
	private _setRepositorySelection(sessionResource: URI, chatResource: URI, repositoryRoot: URI | undefined, tx: ITransaction | undefined): void {
		let selections = this._repositorySelectionsBySession.get(sessionResource);
		if (isEqual(selections?.get(chatResource), repositoryRoot)) {
			return;
		}
		if (repositoryRoot) {
			if (!selections) {
				this._repositorySelectionsBySession.set(sessionResource, selections = new ResourceMap());
			}
			selections.set(chatResource, repositoryRoot);
		} else if (selections) {
			selections.delete(chatResource);
			if (selections.size === 0) {
				this._repositorySelectionsBySession.delete(sessionResource);
			}
		}
		this._repositorySelectionChanged.trigger(tx);
	}

	showChangeset(changeset: ISessionChangeset, session?: ISession, chat?: IChat): void {
		const activeSession = session ?? this._mainWindowHost.session.get();
		const activeChat = session ? chat : this._mainWindowHost.chat.get();
		if (!activeSession || !activeChat) {
			return;
		}

		const shownChangesetId = this._getShownChangesetId(activeSession.resource, activeChat);
		transaction(tx => {
			this._setChatChangesetSelection(activeSession.resource, activeChat.resource, {
				selectedChangesetId: changeset.id,
				transientChangeset: changeset,
			});
			this._changesetSelectionChanged.trigger(tx);
			this._resetRepositorySelection(activeSession.resource, activeChat, shownChangesetId, tx);
		});
	}

	/** The id of the changeset `chat` shows: the selected one, else its default. */
	private _getShownChangesetId(sessionResource: URI, chat: IChat): string | undefined {
		return this._changesetSelectionsBySession.get(sessionResource)?.chats.get(chat.resource)?.selectedChangesetId
			?? findDefaultChangeset(chat.changesets.get() ?? [], undefined)?.id;
	}

	/**
	 * Clears the repository `chat` shows after it showed the changeset `previousChangesetId`, unless both that and the one
	 * it shows now are shown one repository at a time, such as Branch and Uncommitted Changes, which keep it.
	 */
	private _resetRepositorySelection(sessionResource: URI, chat: IChat, previousChangesetId: string | undefined, tx: ITransaction): void {
		const changesetId = this._getShownChangesetId(sessionResource, chat);
		if (previousChangesetId !== undefined && changesetId !== undefined && isChangesetOfOneRepository({ id: previousChangesetId }) && isChangesetOfOneRepository({ id: changesetId })) {
			return;
		}
		this._setRepositorySelection(sessionResource, chat.resource, undefined, tx);
	}

	private readonly _viewModeObs: ISettableObservable<ChangesViewMode>;
	get viewModeObs() { return this._viewModeObs; }
	setViewMode(mode: ChangesViewMode): void {
		if (this._viewModeObs.get() === mode) {
			return;
		}
		this._viewModeObs.set(mode, undefined);
		this.storageService.store('changesView.viewMode', mode, StorageScope.WORKSPACE, StorageTarget.USER);
	}

	/** The session of the main window, which it keeps while a chat window has focus. */
	private readonly _mainWindowHost: ISessionHost;

	constructor(
		@IAgentFeedbackService private readonly agentFeedbackService: IAgentFeedbackService,
		@ICodeReviewService private readonly codeReviewService: ICodeReviewService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ISessionHostService sessionHostService: ISessionHostService,
		@IStorageService private readonly storageService: IStorageService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) {
		super();
		this._mainWindowHost = getMainWindowHost(sessionHostService);
		this._loadViewState();

		// The main window keeps its session while a chat window has focus.
		const active = this.getSessionChanges(this._mainWindowHost.session, this._mainWindowHost.chat);
		this.activeSessionResourceObs = active.resourceObs;
		this.activeSessionSectionCollapseStateObs = active.sectionCollapseStateObs;
		this.activeSessionTypeObs = active.typeObs;
		this.activeSessionIsVirtualWorkspaceObs = active.isVirtualWorkspaceObs;
		this.activeSessionHasGitRepositoryObs = active.hasGitRepositoryObs;
		this.activeSessionReviewCommentCountByFileObs = active.reviewCommentCountByFileObs;
		this.activeSessionAgentFeedbackCountByFileObs = active.agentFeedbackCountByFileObs;
		this.activeSessionChangesetsLoadingObs = active.changesetsLoadingObs;
		this.activeSessionChangesetsObs = active.changesetsObs;
		this.activeSessionChangesetObs = active.changesetObs;
		this.activeSessionChangesetLoadingObs = active.changesetLoadingObs;
		this.activeSessionChangesetOperationsObs = active.changesetOperationsObs;
		this.activeSessionChangesObs = active.changesObs;
		this.activeSessionLoadingObs = active.loadingObs;
		this.activeSessionChangesSummaryObs = active.changesSummaryObs;
		this.activeSessionStateObs = active.stateObs;
		this.activeSessionBaseBranchRefObs = active.baseBranchRefObs;
		this.activeSessionRepositoriesObs = active.repositoriesObs;
		this.activeSessionRepositoryObs = active.repositoryObs;
		this.activeSessionOperationsChangesetObs = active.operationsChangesetObs;

		// View mode
		const storedMode = this.storageService.get('changesView.viewMode', StorageScope.WORKSPACE);
		const initialMode = storedMode === ChangesViewMode.Tree ? ChangesViewMode.Tree : ChangesViewMode.List;
		this._viewModeObs = observableValue<ChangesViewMode>(this, initialMode);

		this._register(sessionsManagementService.onDidReplaceSession(({ from, to }) => {
			this._transferChangesetSelections(from, to);
			const sectionCollapseState = this._sectionCollapseStateBySession.get(from.resource);
			if (sectionCollapseState) {
				this._sectionCollapseStateBySession.delete(from.resource);
				this._sectionCollapseStateBySession.set(to.resource, sectionCollapseState);
				this._sectionCollapseStateChanged.trigger(undefined);
			}

			const detailsViewState = this._detailsViewStateBySession.get(from.resource.toString());
			if (detailsViewState) {
				this._detailsViewStateBySession.delete(from.resource.toString());
				this._detailsViewStateBySession.set(to.resource.toString(), detailsViewState);
				this._saveViewState();
			}
			this.detailsViewStateTransferObs.set({ from: from.resource, to: to.resource }, undefined);
		}));
		this._register(sessionsManagementService.onDidDeleteSession(session => {
			this._deleteChangesetSelections(session.resource);
			this._deleteSessionViewState(session.resource);
		}));
		this._register(sessionsManagementService.onDidDeleteChat(({ sessionResource, chatResource }) => this._deleteChatChangesetSelection(sessionResource, chatResource)));
		this._register(sessionsManagementService.onDidDiscardNewSession(session => {
			this._deleteChangesetSelections(session.resource);
			this._deleteSessionViewState(session.resource);
		}));
		this._register(sessionsManagementService.onDidReplaceNewDraftSession(({ from }) => {
			this._deleteChangesetSelections(from.resource);
			this._deleteSessionViewState(from.resource);
		}));

		// Global context keys
		this._bindContextKeys();
	}

	getSessionChanges(sessionObs: IObservable<ISession | undefined>, chatObs: IObservable<IChat | undefined>): IChangesSessionObservables {
		const chatOf = (reader: IReader): IChat | undefined => chatObs.read(reader);
		const resourceObs = derivedOpts({ equalsFn: isEqual }, reader => {
			const session = sessionObs.read(reader);
			return session?.resource;
		});
		const sectionCollapseStateObs = derivedOpts<IChangesViewSectionCollapseState>({ equalsFn: structuralEquals }, reader => {
			const sessionResource = resourceObs.read(reader);
			this._sectionCollapseStateChanged.read(reader);
			return sessionResource ? this._sectionCollapseStateBySession.get(sessionResource) ?? DEFAULT_SECTION_COLLAPSE_STATE : DEFAULT_SECTION_COLLAPSE_STATE;
		});

		const typeObs = derived(reader => {
			const session = sessionObs.read(reader);
			return session?.sessionType;
		});

		const isVirtualWorkspaceObs = derived(reader => {
			return chatOf(reader)?.workspace.read(reader)?.isVirtualWorkspace ?? false;
		});

		const hasGitRepositoryObs = derived(reader => {
			const isVirtualWorkspace = isVirtualWorkspaceObs.read(reader);
			if (isVirtualWorkspace) {
				return true;
			}

			const workspace = chatOf(reader)?.workspace.read(reader);
			return workspace?.folders[0].gitRepository !== undefined;
		});

		const reviewCommentCountByFileObs = this._getReviewComments(resourceObs);
		const feedbackResourceObs = derived(reader => {
			const session = sessionObs.read(reader);
			return !session || !isSessionCreated(session, reader) ? AGENT_FEEDBACK_NEW_SESSION_RESOURCE : session.resource;
		});
		const agentFeedbackCountByFileObs = this._getAgentFeedback(feedbackResourceObs);

		// Changesets
		const currentChangesetsObs = derived(reader => {
			const activeSession = sessionObs.read(reader);
			const activeChat = activeSession ? chatOf(reader) : undefined;
			const changesets = activeChat?.changesets.read(reader);
			this._changesetSelectionChanged.read(reader);
			const transientChangeset = activeSession && activeChat
				? this._changesetSelectionsBySession.get(activeSession.resource)?.chats.get(activeChat.resource)?.transientChangeset
				: undefined;
			const changesetsWithTransientSelection = transientChangeset
				? [
					...(changesets?.filter(changeset => changeset.id !== transientChangeset.id) ?? []),
					transientChangeset,
				]
				: changesets;
			return changesetsWithTransientSelection;
		});

		const changesetsLoadingObs = derived(reader => currentChangesetsObs.read(reader) === undefined);
		const changesetsObs = derivedObservableWithCache<readonly ISessionChangeset[] | undefined>(this, (reader, lastValue) => {
			if (!sessionObs.read(reader)) {
				return undefined;
			}
			const changesets = currentChangesetsObs.read(reader);
			return changesetsLoadingObs.read(reader) ? lastValue : changesets;
		});

		// Changeset
		const activeSessionChangesetProjectionObs = derivedObservableWithCache<IActiveChangesetProjection>(this, (reader, lastValue) => {
			const activeSession = sessionObs.read(reader);
			const activeChat = activeSession ? chatOf(reader) : undefined;
			const chatWorkspace = activeChat?.workspace.read(reader);
			this._changesetSelectionChanged.read(reader);
			const selectedChangesetId = activeSession && activeChat
				? this._changesetSelectionsBySession.get(activeSession.resource)?.chats.get(activeChat.resource)?.selectedChangesetId
				: undefined;
			const activeSessionChangesets = currentChangesetsObs.read(reader);
			if (!activeSessionChangesets) {
				const mainChat = activeSession?.mainChat.read(reader);
				const mainWorkspace = mainChat?.workspace.read(reader);
				if (activeSession && canPreserveChangesetWhileCatalogueLoads(
					lastValue,
					activeSession.resource,
					chatWorkspace,
					mainWorkspace,
					selectedChangesetId,
					!!activeChat && isEqual(mainChat?.resource, activeChat.resource),
				)) {
					return {
						sessionResource: activeSession.resource,
						workspace: chatWorkspace,
						changeset: lastValue.changeset,
					};
				}
				return {
					sessionResource: activeSession?.resource,
					workspace: chatWorkspace,
					changeset: undefined,
				};
			}

			// Honor an explicit selection only while it is still enabled; otherwise fall
			// back to the default, first enabled changeset so the picker never shows a
			// disabled selection.
			const selectedChangeset = selectedChangesetId
				? activeSessionChangesets
					.find(c => c.id === selectedChangesetId && c.isEnabled.read(reader))
				: undefined;

			if (selectedChangeset) {
				return {
					sessionResource: activeSession?.resource,
					workspace: chatWorkspace,
					changeset: selectedChangeset,
				};
			}

			const changeset = findDefaultChangeset(activeSessionChangesets, reader);
			return {
				sessionResource: activeSession?.resource,
				workspace: chatWorkspace,
				changeset,
			};
		});
		const changesetObs = derived(reader => activeSessionChangesetProjectionObs.read(reader).changeset);

		const activeChangesStateObs = derivedObservableWithCache<IActiveChangesState>(this, (reader, lastValue) => {
			const changeset = changesetObs.read(reader);
			if (!changeset) {
				const activeSession = sessionObs.read(reader);
				return {
					changeset: undefined,
					changes: [],
					isLoading: !!activeSession && changesetsLoadingObs.read(reader),
					preservingEquivalentChangeset: false,
				};
			}

			const isLoading = changeset.isLoadingChanges.read(reader);
			const preserveEquivalentChangeset = isLoading
				&& !!lastValue?.changeset
				&& isEquivalentChangeset(lastValue.changeset, changeset)
				&& (lastValue.changeset !== changeset || lastValue.preservingEquivalentChangeset)
				&& !lastValue.isLoading;
			if (preserveEquivalentChangeset) {
				return {
					changeset,
					changes: lastValue.changes,
					isLoading: false,
					preservingEquivalentChangeset: true,
				};
			}

			// A changeset that loads again, as when its base branch changed, keeps its changes until the new ones are loaded.
			const changes = isLoading
				? (lastValue?.changeset && isEquivalentChangeset(lastValue.changeset, changeset) ? lastValue.changes : [])
				: changeset.changes.read(reader);
			return {
				changeset,
				changes,
				isLoading,
				preservingEquivalentChangeset: false,
			};
		});

		const changesetLoadingObs = derived(reader => {
			return activeChangesStateObs.read(reader).isLoading;
		});

		// Repositories
		const repositoriesObs = derivedOpts<readonly IChangesRepository[]>({ equalsFn: (a, b) => this._changesRepositoriesEqual(a, b) }, reader => {
			const projection = activeSessionChangesetProjectionObs.read(reader);
			return this._getChangesRepositories(projection.workspace, projection.changeset?.folderFailures?.read(reader) ?? [], reader);
		});
		const repositoryObs = derived(reader => {
			const session = sessionObs.read(reader);
			const chat = session ? chatOf(reader) : undefined;
			this._repositorySelectionChanged.read(reader);
			const root = session && chat ? this._repositorySelectionsBySession.get(session.resource)?.get(chat.resource) : undefined;
			// The picked repository while the workspace still has it, else all of them, but the default one for a changeset of Git
			// state, whose branch, base and pull request are each repository's own. The one repository listed only to show why
			// one of its folders failed is never shown on its own
			const repositories = repositoriesObs.read(reader);
			if (repositories.length < 2) {
				return undefined;
			}
			return this._findChangesRepository(repositories, root)
				?? (isChangesetOfOneRepository(changesetObs.read(reader)) ? this._findDefaultChangesRepository(repositories, activeSessionChangesetProjectionObs.read(reader).workspace) : undefined);
		});
		// The repository's own changeset, with its Git state, base branch and pull request; subscribed only while one is shown
		const repositoryChangesetObs = derived(reader => {
			const repository = repositoryObs.read(reader);
			const changeset = changesetObs.read(reader);
			return repository && changeset ? sessionObs.read(reader)?.getRepositoryChangeset?.(repository.root, changeset.id) : undefined;
		});
		const operationsChangesetObs = derived(reader => repositoryChangesetObs.read(reader) ?? changesetObs.read(reader));

		const baseBranchProtection = derived(reader => {
			const repository = repositoryObs.read(reader);
			return repository ? repository.gitRepository?.baseBranchProtected : chatOf(reader)?.workspace.read(reader)?.folders[0]?.gitRepository?.baseBranchProtected;
		});

		const changesetOperationsObs = derived(reader => {
			const repository = repositoryObs.read(reader);
			const repositoryChangeset = repositoryChangesetObs.read(reader);
			const changeset = repositoryChangeset ?? changesetObs.read(reader);
			let operations = (changeset?.operations.read(reader) ?? [])
				.filter(operation => operation.id !== AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID);
			if (repository && !repositoryChangeset) {
				// The changeset's own operations act on every repository, so one repository on its own offers those on its files only
				operations = operations.filter(operation => !operation.scopes.includes(SessionChangesetOperationScope.Changeset));
			}
			return baseBranchProtection.read(reader) === false
				? operations
				: operations.filter(operation => operation.id !== AGENT_HOST_MERGE_CHANGESET_OPERATION_ID);
		});

		const changesObs = derivedOpts({
			equalsFn: sessionFileChangesEqual,
		}, reader => {
			const state = activeChangesStateObs.read(reader);
			// The Session Changes are those of all the chats of the session; a chat shows those in its own folders. They are
			// filtered here, not in the state, so that a changeset preserved across chats keeps the files of every chat
			const changes = state.changeset?.id === SESSION_CHANGES_CHANGESET_ID
				? this._filterChangesToChatFolders(state.changes, activeSessionChangesetProjectionObs.read(reader).workspace, sessionObs.read(reader)?.workspace.read(reader))
				: state.changes;
			const repository = repositoryObs.read(reader);
			return repository ? this._filterChangesByRepository(changes, repositoriesObs.read(reader), repository) : changes;
		});

		const loadingObs = derived(reader => {
			const session = sessionObs.read(reader);
			const sessionLoading = session?.loading.read(reader) ?? true;
			const changesetsLoading = changesetsLoadingObs.read(reader);
			const changeset = changesetObs.read(reader);
			const changesetLoading = changesetLoadingObs.read(reader);

			return sessionLoading
				|| (changesetsLoading && !changeset)
				|| changesetLoading;
		});

		const cachedChangesSummaryObs = derivedObservableWithCache<ISessionChangesSummary | undefined>(this, (reader, lastValue) => {
			if (loadingObs.read(reader)) {
				return lastValue;
			}

			const changes = changesObs.read(reader);
			if (changes.length === 0) {
				return undefined;
			}

			let additions = 0;
			let deletions = 0;
			for (const change of changes) {
				additions += change.insertions;
				deletions += change.deletions;
			}

			return {
				additions,
				deletions,
				files: changes.length,
			};
		});
		const changesSummaryObs = derivedOpts<ISessionChangesSummary | undefined>({
			equalsFn: structuralEquals
		}, reader => cachedChangesSummaryObs.read(reader));

		const stateObs = this._getSessionState(sessionObs, chatOf, loadingObs, hasGitRepositoryObs, repositoryObs, repositoriesObs);
		const baseBranchRefObs = derived(reader => {
			const repository = repositoryObs.read(reader);
			if (repository) {
				return repository.gitRepository?.baseBranchRef;
			}
			// The changes of several repositories have no one base branch; the first folder's is only its own
			return repositoriesObs.read(reader).length > 1 ? undefined : chatOf(reader)?.workspace.read(reader)?.folders[0]?.gitRepository?.baseBranchRef;
		});

		return {
			resourceObs,
			typeObs,
			isVirtualWorkspaceObs,
			hasGitRepositoryObs,
			reviewCommentCountByFileObs,
			agentFeedbackCountByFileObs,
			changesetsLoadingObs,
			changesetsObs,
			changesetObs,
			changesetLoadingObs,
			changesetOperationsObs,
			changesObs,
			loadingObs,
			changesSummaryObs,
			sectionCollapseStateObs,
			stateObs,
			baseBranchRefObs,
			repositoriesObs,
			repositoryObs,
			operationsChangesetObs,
		};
	}

	private _createSessionChangesetSelections(sessionResource: URI): ISessionChangesetSelections {
		const selections: ISessionChangesetSelections = {
			chats: new ResourceMap(),
		};
		this._changesetSelectionsBySession.set(sessionResource, selections);
		return selections;
	}

	private _setChatChangesetSelection(sessionResource: URI, chatResource: URI, selection: IChatChangesetSelection | undefined): void {
		const selections = this._changesetSelectionsBySession.get(sessionResource);
		if (!selection) {
			selections?.chats.delete(chatResource);
			return;
		}
		(selections ?? this._createSessionChangesetSelections(sessionResource)).chats.set(chatResource, selection);
	}

	private _transferChangesetSelections(from: ISession, to: ISession): void {
		const fromSelections = this._changesetSelectionsBySession.get(from.resource);
		if (!fromSelections) {
			return;
		}

		const fromMainChat = from.mainChat.get().resource;
		const toMainChat = to.mainChat.get().resource;
		const existingToSelections = this._changesetSelectionsBySession.get(to.resource);
		const toSelections: ISessionChangesetSelections = {
			chats: new ResourceMap(existingToSelections?.chats),
		};
		fromSelections.chats.forEach((selection, chatResource) => {
			toSelections.chats.set(isEqual(chatResource, fromMainChat) ? toMainChat : chatResource, {
				selectedChangesetId: selection.selectedChangesetId,
			});
		});
		this._changesetSelectionsBySession.delete(from.resource);
		this._changesetSelectionsBySession.set(to.resource, toSelections);
		this._changesetSelectionChanged.trigger(undefined);
	}

	private _deleteChangesetSelections(sessionResource: URI): void {
		if (this._changesetSelectionsBySession.delete(sessionResource)) {
			this._changesetSelectionChanged.trigger(undefined);
		}
		if (this._repositorySelectionsBySession.delete(sessionResource)) {
			this._repositorySelectionChanged.trigger(undefined);
		}
	}

	private _deleteChatChangesetSelection(sessionResource: URI, chatResource: URI): void {
		const repositorySelections = this._repositorySelectionsBySession.get(sessionResource);
		if (repositorySelections?.delete(chatResource)) {
			if (repositorySelections.size === 0) {
				this._repositorySelectionsBySession.delete(sessionResource);
			}
			this._repositorySelectionChanged.trigger(undefined);
		}
		const selections = this._changesetSelectionsBySession.get(sessionResource);
		if (!selections) {
			return;
		}

		const changed = selections.chats.delete(chatResource);
		if (selections.chats.size === 0) {
			this._changesetSelectionsBySession.delete(sessionResource);
		}
		if (changed) {
			this._changesetSelectionChanged.trigger(undefined);
		}
	}

	setSectionCollapsed(sessionResource: URI, section: ChangesViewSection, collapsed: boolean): void {
		const current = this._sectionCollapseStateBySession.get(sessionResource) ?? DEFAULT_SECTION_COLLAPSE_STATE;
		if (current[section] === collapsed) {
			return;
		}

		const next = { ...current, [section]: collapsed };
		if (next.checks === DEFAULT_SECTION_COLLAPSE_STATE.checks) {
			this._sectionCollapseStateBySession.delete(sessionResource);
		} else {
			this._sectionCollapseStateBySession.set(sessionResource, next);
		}
		this._sectionCollapseStateChanged.trigger(undefined);
	}

	getDetailsViewState(sessionResource: URI, viewMode: ChangesViewMode): IChangesDetailsViewState | undefined {
		return this._detailsViewStateBySession.get(sessionResource.toString())?.[viewMode];
	}

	setDetailsViewState(sessionResource: URI, viewMode: ChangesViewMode, state: IChangesDetailsViewState): void {
		const key = sessionResource.toString();
		const current = this._detailsViewStateBySession.get(key);
		if (structuralEquals(current?.[viewMode], state)) {
			return;
		}
		this._detailsViewStateBySession.set(key, { ...current, [viewMode]: state });
		this._saveViewState();
	}

	private _deleteSessionViewState(sessionResource: URI): void {
		if (this._sectionCollapseStateBySession.delete(sessionResource)) {
			this._sectionCollapseStateChanged.trigger(undefined);
		}
		if (this._detailsViewStateBySession.delete(sessionResource.toString())) {
			this._saveViewState();
		}
	}

	private _loadViewState(): void {
		const entries = this.storageService.getObject<IStoredChangesViewState[]>(SESSION_VIEW_STATE_STORAGE_KEY, StorageScope.WORKSPACE, []);
		if (!Array.isArray(entries)) {
			this.storageService.remove(SESSION_VIEW_STATE_STORAGE_KEY, StorageScope.WORKSPACE);
			return;
		}

		for (const entry of entries) {
			if (typeof entry.sessionResource !== 'string') {
				continue;
			}

			const resource = URI.parse(entry.sessionResource);
			if (entry.detailsViewState) {
				this._detailsViewStateBySession.set(resource.toString(), entry.detailsViewState);
			}
		}
	}

	private _saveViewState(): void {
		if (this._detailsViewStateBySession.size === 0) {
			this.storageService.remove(SESSION_VIEW_STATE_STORAGE_KEY, StorageScope.WORKSPACE);
			return;
		}

		const entries: IStoredChangesViewState[] = [];
		this._detailsViewStateBySession.forEach((detailsViewState, sessionResource) => {
			entries.push({
				sessionResource,
				detailsViewState,
			});
		});
		this.storageService.store(SESSION_VIEW_STATE_STORAGE_KEY, JSON.stringify(entries), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	setChangesetFilesReviewState(resources: readonly URI[], reviewed: boolean, session?: ISession, chat?: IChat): void {
		if (resources.length === 0) {
			return;
		}

		const changeset = (session ? getChangesOfSession(this, { session: this._mainWindowHost.session.get(), chat: this._mainWindowHost.chat.get() }, session, chat) : getActiveSessionChanges(this)).changesetObs.get();
		if (!changeset || !changeset.setReviewState) {
			return;
		}

		changeset.setReviewState(resources, reviewed);
	}

	private _getSessionState(
		sessionObs: IObservable<ISession | undefined>,
		chatOf: (reader: IReader) => IChat | undefined,
		loadingObs: IObservable<boolean>,
		hasGitRepositoryObs: IObservable<boolean>,
		repositoryObs: IObservable<IChangesRepository | undefined>,
		repositoriesObs: IObservable<readonly IChangesRepository[]>,
	): IObservable<ActiveSessionState | undefined> {
		const activeSessionStateObs = derivedObservableWithCache<ActiveSessionState | undefined>(this, (reader, lastValue) => {
			const loading = loadingObs.read(reader);
			if (loading) {
				return lastValue;
			}

			const activeSession = sessionObs.read(reader);
			const activeChat = activeSession ? chatOf(reader) : undefined;
			const workspace = activeChat?.workspace.read(reader);
			// A repository shown on its own has its own Git state
			const repository = repositoryObs.read(reader);
			const activeSessionChanges = repository
				? this._filterChangesByRepository(activeChat?.changes.read(reader) ?? [], repositoriesObs.read(reader), repository)
				: activeChat?.changes.read(reader) ?? [];

			// Session state
			const workspaceFolder = workspace?.folders[0];
			const gitRepository = repository ? repository.gitRepository : workspaceFolder?.gitRepository;
			const hasGitRepository = hasGitRepositoryObs.read(reader);

			const branchName = gitRepository?.branchName;
			const baseBranchName = gitRepository?.baseBranchName;

			const isMergeBaseBranchProtected = gitRepository?.baseBranchProtected;
			const isolationMode = gitRepository?.workTreeUri === undefined
				? IsolationMode.Workspace
				: IsolationMode.Worktree;

			// Pull request state
			const gitHubInfo = gitRepository?.gitHubInfo.read(reader);
			const hasPullRequest = gitHubInfo?.pullRequest?.uri !== undefined;
			const hostPullRequestState = gitHubInfo?.pullRequest?.state;
			const livePullRequestState = gitHubInfo?.pullRequest?.liveState;
			const hasTerminalPullRequestState = hostPullRequestState === 'closed'
				|| hostPullRequestState === 'merged'
				|| livePullRequestState === 'closed'
				|| livePullRequestState === 'merged';
			const hasOpenPullRequest = hasPullRequest && !hasTerminalPullRequestState
				&& (hostPullRequestState === 'open'
					|| livePullRequestState === 'open'
					|| gitHubInfo.pullRequest.icon?.id === Codicon.gitPullRequestDraft.id
					|| gitHubInfo.pullRequest.icon?.id === Codicon.gitPullRequest.id
					|| gitHubInfo.pullRequest.icon?.id === Codicon.gitPullRequestError.id
					|| gitHubInfo.pullRequest.icon?.id === Codicon.gitPullRequestComment.id);

			// Repository state
			const hasGitHubRemote = gitRepository?.hasGitHubRemote ?? false;
			const upstreamBranchName = gitRepository?.upstreamBranchName;
			const incomingChanges = gitRepository?.incomingChanges ?? 0;
			const outgoingChanges = gitRepository?.outgoingChanges ?? 0;
			const uncommittedChanges = gitRepository?.uncommittedChanges ?? 0;
			const hasBranchChanges = activeSessionChanges.length > 0;
			const hasGitOperationInProgress = gitRepository?.hasGitOperationInProgress ?? false;

			return {
				isolationMode,
				hasGitRepository,
				branchName,
				baseBranchName,
				isMergeBaseBranchProtected,
				upstreamBranchName,
				incomingChanges,
				outgoingChanges,
				uncommittedChanges,
				hasBranchChanges,
				hasGitHubRemote,
				hasPullRequest,
				hasOpenPullRequest,
				hasGitOperationInProgress
			} satisfies ActiveSessionState;
		});

		return derivedOpts({ equalsFn: structuralEquals },
			reader => activeSessionStateObs.read(reader));
	}

	private _getReviewComments(resourceObs: IObservable<URI | undefined>): IObservable<Map<string, number>> {
		return derived(reader => {
			const sessionResource = resourceObs.read(reader);
			if (!sessionResource) {
				return new Map<string, number>();
			}

			const result = new Map<string, number>();
			const prReviewState = this.codeReviewService.getPRReviewState(sessionResource).read(reader);
			if (prReviewState.kind === PRReviewStateKind.Loaded) {
				for (const comment of prReviewState.comments) {
					const uriKey = comment.uri.fsPath;
					result.set(uriKey, (result.get(uriKey) ?? 0) + 1);
				}
			}

			return result;
		});
	}

	private _getAgentFeedback(resourceObs: IObservable<URI>): IObservable<Map<string, number>> {
		const didChangeFeedbackSignal = observableSignalFromEvent(this, this.agentFeedbackService.onDidChangeFeedback);

		return derived(reader => {
			const sessionResource = resourceObs.read(reader);

			didChangeFeedbackSignal.read(reader);

			const feedbackItems = this.agentFeedbackService.getFeedback(sessionResource);
			const result = new Map<string, number>();
			for (const item of feedbackItems) {
				if (!item.sourcePRReviewCommentId && item.state !== AgentFeedbackState.Resolved) {
					const uriKey = item.resourceUri.fsPath;
					result.set(uriKey, (result.get(uriKey) ?? 0) + 1);
				}
			}
			return result;
		});
	}

	private _bindContextKeys(): void {
		this._register(bindChangesetContextKeys({
			changesetObs: this.activeSessionChangesetObs,
			changesetOperationsObs: this.activeSessionChangesetOperationsObs,
			changesObs: this.activeSessionChangesObs,
			repositoriesObs: this.activeSessionRepositoriesObs,
		}, this.contextKeyService));
	}

	/** Whether two lists of repositories show the same: the same repositories, with the same names and Git state. */
	private _changesRepositoriesEqual(a: readonly IChangesRepository[], b: readonly IChangesRepository[]): boolean {
		const gitStateEqual = (one: ISessionGitRepository | undefined, other: ISessionGitRepository | undefined) => one === other || !!one && !!other
			&& isEqual(one.workTreeUri, other.workTreeUri) && one.branchName === other.branchName && one.baseBranchName === other.baseBranchName
			&& one.baseBranchRef === other.baseBranchRef && one.baseBranchProtected === other.baseBranchProtected && one.upstreamBranchName === other.upstreamBranchName
			&& one.defaultBranchName === other.defaultBranchName && one.defaultRemoteBranchName === other.defaultRemoteBranchName
			&& one.hasGitRemote === other.hasGitRemote && one.hasGitHubRemote === other.hasGitHubRemote
			&& one.incomingChanges === other.incomingChanges && one.outgoingChanges === other.outgoingChanges && one.uncommittedChanges === other.uncommittedChanges
			&& one.hasGitOperationInProgress === other.hasGitOperationInProgress && one.gitHubInfo === other.gitHubInfo;
		return a.length === b.length && a.every((repository, index) => {
			const other = b[index];
			return isEqual(repository.root, other.root) && isEqual(repository.folder, other.folder)
				&& repository.folders.length === other.folders.length && repository.folders.every((folder, folderIndex) => isEqual(folder, other.folders[folderIndex]))
				&& repository.name === other.name && repository.description === other.description
				&& repository.kind === other.kind && gitStateEqual(repository.gitRepository, other.gitRepository);
		});
	}

	/**
	 * The repositories of a workspace that Changes are grouped by, in folder order: each folder's own repository, then those
	 * found in it. A folder in no repository stands for itself. Folders of one repository share its entry. Empty for a
	 * workspace of fewer than two, whose Changes are not grouped, unless several of its folders share the one repository
	 * and one of them failed (`failures`), which then shows why.
	 */
	private _getChangesRepositories(workspace: ISessionWorkspace | undefined, failures: readonly ISessionChangesetFolderFailure[], reader: IReader): readonly IChangesRepository[] {
		if (!workspace) {
			return [];
		}
		const extUri = this.uriIdentityService.extUri;
		const repositories: (IChangesRepository & { folders: URI[] })[] = [];
		const add = (repository: ISessionRepository, folder: ISessionFolder) => {
			const listed = repositories.find(candidate => candidate.kind !== undefined && extUri.isEqual(candidate.root, repository.root));
			if (listed) {
				listed.folders.push(folder.workingDirectory);
				return;
			}
			const isOwn = repository.kind === SessionRepositoryKind.Folder;
			// A folder's own repository can have its root above the folder; it is named by its root then
			const isFolder = isOwn && extUri.isEqual(repository.root, folder.workingDirectory);
			repositories.push({
				root: repository.root,
				folder: folder.workingDirectory,
				folders: [folder.workingDirectory],
				name: isFolder ? folder.name : basename(repository.root),
				description: isOwn ? undefined : relativePath(repository.folder, repository.root),
				kind: repository.kind,
				gitRepository: repository.gitRepository ?? (isOwn ? folder.gitRepository : undefined),
			});
		};
		for (const folder of workspace.folders) {
			const found = workspace.repositories?.filter(repository => extUri.isEqual(repository.folder, folder.workingDirectory));
			if (found?.length) {
				found.forEach(repository => add(repository, folder));
				continue;
			}
			// A host that records repositories lists one shared by several folders once, under the first, which a chat of
			// some of the session's folders can leave out: a folder in a recorded repository is one of its folders
			const containing = workspace.repositories && this._findDeepestContainingRepository(workspace.repositories, folder.workingDirectory);
			if (containing) {
				add(containing, folder);
				continue;
			}
			// Without repository records each folder is its own repository, if any
			const isRepository = !!folder.gitRepository && folder.gitRepository.isRepository?.read(reader) !== false;
			repositories.push({ root: folder.workingDirectory, folder: folder.workingDirectory, folders: [folder.workingDirectory], name: folder.name, description: undefined, kind: isRepository ? SessionRepositoryKind.Folder : undefined, gitRepository: isRepository ? folder.gitRepository : undefined });
		}
		if (repositories.length > 1) {
			return repositories;
		}
		const [only] = repositories;
		return only && only.folders.length > 1 && this.findRepositoryFailure(only, failures) ? repositories : [];
	}

	/** The deepest of `repositories` whose root contains `resource`, compared by the case rules of its file system. */
	private _findDeepestContainingRepository<T extends { readonly root: URI }>(repositories: readonly T[], resource: URI): T | undefined {
		let deepest: T | undefined;
		for (const repository of repositories) {
			if (this.uriIdentityService.extUri.isEqualOrParent(resource, repository.root)
				&& (!deepest || this.uriIdentityService.extUri.isEqualOrParent(repository.root, deepest.root))) {
				deepest = repository;
			}
		}
		return deepest;
	}

	/** The repository `repositories` has with root `root`; a folder in no repository is never one. */
	private _findChangesRepository(repositories: readonly IChangesRepository[], root: URI | undefined): IChangesRepository | undefined {
		return root ? repositories.find(repository => repository.kind !== undefined && this.uriIdentityService.extUri.isEqual(repository.root, root)) : undefined;
	}

	/**
	 * The repository a changeset shown one repository at a time shows while none is picked: the one that contains the
	 * default folder of `workspace`, else the first; a folder in no repository is never one.
	 */
	private _findDefaultChangesRepository(repositories: readonly IChangesRepository[], workspace: ISessionWorkspace | undefined): IChangesRepository | undefined {
		const pickable = repositories.filter(repository => repository.kind !== undefined);
		const defaultFolder = workspace?.folders[0]?.workingDirectory;
		return (defaultFolder && this._findDeepestContainingRepository(pickable, defaultFolder)) ?? pickable[0];
	}

	/**
	 * The changes of `changes` that are not in a folder or repository of `sessionWorkspace` other than those of
	 * `chatWorkspace`, deciding by the deepest that contains each. A change in none of them is kept. A repository is
	 * the chat's when the deepest folder containing its root is, or, in no folder, when it contains a folder of the chat;
	 * the chat's workspace is not asked for its repositories, as it keeps those of the whole session.
	 */
	private _filterChangesToChatFolders<T extends ISessionFileChange>(changes: readonly T[], chatWorkspace: ISessionWorkspace | undefined, sessionWorkspace: ISessionWorkspace | undefined): readonly T[] {
		if (!chatWorkspace || !sessionWorkspace) {
			return changes;
		}
		const extUri = this.uriIdentityService.extUri;
		const chatFolders = chatWorkspace.folders.map(folder => folder.workingDirectory);
		const folders = [
			...chatFolders.map(root => ({ root, isChat: true })),
			...sessionWorkspace.folders.map(folder => folder.workingDirectory)
				.filter(root => !chatFolders.some(folder => extUri.isEqual(folder, root)))
				.map(root => ({ root, isChat: false })),
		];
		const isChatRoot = (root: URI) => this._findDeepestContainingRepository(folders, root)?.isChat ?? chatFolders.some(folder => extUri.isEqualOrParent(folder, root));
		const roots = [...folders, ...(sessionWorkspace.repositories ?? []).map(repository => ({ root: repository.root, isChat: isChatRoot(repository.root) }))];
		if (roots.every(root => root.isChat)) {
			return changes;
		}
		return changes.filter(change => this._findDeepestContainingRepository(roots, getChangesEditorFileResource(change))?.isChat !== false);
	}

	/**
	 * Finds the repository a resource is in: the deepest whose root contains it. Resources and roots are compared as the
	 * provider gives them, both in the client's space, so a resource of another host at the same path is in none.
	 */
	private _createRepositoryLookup(repositories: readonly IChangesRepository[]): (resource: URI) => IChangesRepository | undefined {
		return resource => this._findDeepestContainingRepository(repositories, resource);
	}

	getSharedRepositoryRoot(workspace: ISessionWorkspace | undefined): URI | undefined {
		if (!workspace?.repositories || workspace.folders.length < 2) {
			return undefined;
		}
		const extUri = this.uriIdentityService.extUri;
		let shared: URI | undefined;
		for (const folder of workspace.folders) {
			// A folder's own repository, or the deepest recorded one it is in; a folder in none has no shared root
			const repository = workspace.repositories.find(candidate => candidate.kind === SessionRepositoryKind.Folder && extUri.isEqual(candidate.folder, folder.workingDirectory))
				?? this._findDeepestContainingRepository(workspace.repositories, folder.workingDirectory);
			if (!repository || (shared && !extUri.isEqual(shared, repository.root))) {
				return undefined;
			}
			shared = repository.root;
		}
		return shared;
	}

	/** Why the changes of `repository` could not be loaded, among the `failures` a changeset reports per folder, if they could not. */
	findRepositoryFailure(repository: IChangesRepository, failures: readonly ISessionChangesetFolderFailure[]): ISessionChangesetFolderFailure | undefined {
		// A host reports a folder's own repository by the folder, and one found in it by its root: the failure of a folder of
		// the repository is its own, that of a folder above it, where the repository was found, is not
		const extUri = this.uriIdentityService.extUri;
		return failures.find(failure => extUri.isEqual(failure.workingDirectory, repository.root)
			|| repository.folders.some(folder => extUri.isEqualOrParent(folder, repository.root) && extUri.isEqual(failure.workingDirectory, folder)));
	}

	/**
	 * Groups items by repository, in repository order, with those outside every repository last. A repository whose changes
	 * failed is listed with its failure, also without items; one without items otherwise is left out.
	 */
	groupByRepository<T>(items: readonly T[], getResource: (item: T) => URI, repositories: readonly IChangesRepository[], failures: readonly ISessionChangesetFolderFailure[] = []): IChangesRepositoryGroup<T>[] {
		const byRepository = new Map<IChangesRepository | undefined, T[]>();
		const getRepository = this._createRepositoryLookup(repositories);
		for (const item of items) {
			const repository = getRepository(getResource(item));
			let group = byRepository.get(repository);
			if (!group) {
				byRepository.set(repository, group = []);
			}
			group.push(item);
		}
		const groups: IChangesRepositoryGroup<T>[] = [];
		for (const repository of repositories) {
			const failure = this.findRepositoryFailure(repository, failures);
			const repositoryItems = byRepository.get(repository) ?? [];
			if (repositoryItems.length || failure) {
				groups.push({ repository, items: repositoryItems, failure });
			}
		}
		const outside = byRepository.get(undefined);
		if (outside?.length) {
			groups.push({ repository: undefined, items: outside, failure: undefined });
		}
		return groups;
	}

	/** The changes in `repository`. */
	private _filterChangesByRepository<T extends ISessionFileChange>(changes: readonly T[], repositories: readonly IChangesRepository[], repository: IChangesRepository): T[] {
		const getRepository = this._createRepositoryLookup(repositories);
		return changes.filter(change => {
			const changeRepository = getRepository(getChangesEditorFileResource(change));
			return !!changeRepository && this.uriIdentityService.extUri.isEqual(changeRepository.root, repository.root);
		});
	}
}

/**
 * Binds the context keys of the changeset of `changes` that the Changes editor's actions read, such as whether its files
 * can be marked as viewed, on `contextKeyService`: globally for the main window's session, and on the context key service
 * of a host that shows another session, such as a chat window.
 */
export function bindChangesetContextKeys(changes: Pick<IChangesSessionObservables, 'changesetObs' | 'changesetOperationsObs' | 'changesObs' | 'repositoriesObs'>, contextKeyService: IContextKeyService): IDisposable {
	const store = new DisposableStore();
	// One repository is listed only to show why one of its folders failed: there is none to pick
	store.add(bindContextKey<boolean>(ChangesHasRepositoriesContext, contextKeyService, reader => changes.repositoriesObs.read(reader).length > 1));
	store.add(bindContextKey<boolean>(ChangesetReviewSupportContext, contextKeyService, reader => {
		const changeset = changes.changesetObs.read(reader);
		return changeset?.capabilities?.review === true;
	}));

	store.add(bindContextKey<string[]>(ChangesetReviewedFilesContext, contextKeyService, reader => {
		return changes.changesObs.read(reader)
			.filter(change => change.reviewed)
			.map(change => getChangesEditorFileResource(change).toString());
	}));

	const changesetOperationCountObs = derivedObservableWithCache<number>(store, (reader, lastValue) => {
		const changeset = changes.changesetObs.read(reader);
		if (!changeset) {
			return lastValue ?? 0;
		}

		const operations = changes.changesetOperationsObs.read(reader);
		return operations.filter(op => op.scopes.includes(SessionChangesetOperationScope.Changeset)).length;
	});

	store.add(bindContextKey<boolean>(ChangesetHasOperationsContext, contextKeyService, reader => {
		return changesetOperationCountObs.read(reader) > 0;
	}));
	return store;
}

/** What the main window's Changes show: the session and the chat of the main window, which its cached changes are of. */
export function mainWindowChangesOwner(sessionHostService: ISessionHostService): { readonly session: ISession | undefined; readonly chat: IChat | undefined } {
	const host = getMainWindowHost(sessionHostService);
	return { session: host.session.get(), chat: host.chat.get() };
}
