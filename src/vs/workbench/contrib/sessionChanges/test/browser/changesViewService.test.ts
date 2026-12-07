/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { autorun, constObservable, derived, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID } from '../../../../../platform/agentHost/common/agentHostChangesetOperationService.js';
import { readSessionGitState, SESSION_META_GIT_KEY } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IChatDeletedEvent, ISessionsManagementService } from '../../../sessions/common/sessionsManagement.js';
import { BRANCH_CHANGES_CHANGESET_ID, IChat, IGitHubInfo, ISession, ISessionChangeset, ISessionChangesetFolderFailure, ISessionChangesetOperation, ISessionFileChange, ISessionFolder, ISessionGitRepository, ISessionRepository, ISessionWorkspace, SESSION_CHANGES_CHANGESET_ID, SessionRepositoryKind, SessionChangesetOperationScope, SessionChangesetOperationStatus, TURN_CHANGES_CHANGESET_ID, UNCOMMITTED_CHANGES_CHANGESET_ID } from '../../../../services/sessions/common/session.js';
import { IAgentFeedbackService } from '../../../sessions/browser/agentFeedback.js';
import { AgentFeedbackState, IAgentFeedback } from '../../../sessions/browser/agentFeedbackModel.js';
import { ICodeReviewService, PRReviewStateKind } from '../../../sessions/browser/codeReviewService.js';
import { bindChangesetContextKeys, ChangesetReviewedFilesContext, ChangesHasRepositoriesContext, ChangesViewService } from '../../browser/changesViewService.js';
import { createChangesEditorScope, createChangesPickerLabelObservable } from '../../browser/changesView.js';
import { getActiveSessionChanges, getChangesOfSession, IChangesSessionObservables, IChangesSessionScope } from '../../../sessions/common/changesViewService.js';
import { IChangesRepository } from '../../../sessions/common/changesRepositories.js';
import { buildAgentHostSessionWorkspace } from '../../../sessions/common/agentHostSessionWorkspace.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { SessionHost, SessionHostKind } from '../../../../services/sessions/browser/sessionHost.js';
import { ChangesViewMode } from '../../../sessions/common/changes.js';
import { ITestSessionWithChat, sessionHostServiceOf, withCreatedStatus } from '../../../sessions/test/browser/sessionHostTestUtils.js';
import { IChatSessionFileChange2 } from '../../../../common/chatSessionFileChange.js';

suite('ChangesViewService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('binds whether the changes are in several repositories on each host\'s own context key service', () => {
		const changesOf = (repositories: readonly IChangesRepository[]) => upcastPartial<IChangesSessionObservables>({
			changesetObs: constObservable(undefined),
			changesetOperationsObs: constObservable([]),
			changesObs: constObservable([]),
			repositoriesObs: constObservable(repositories),
		});
		// The main window shows a chat in one folder; a chat window, one in two repositories.
		const mainWindow = new MockContextKeyService();
		const chatWindow = new MockContextKeyService();
		disposables.add(bindChangesetContextKeys(changesOf([]), mainWindow));
		disposables.add(bindChangesetContextKeys(changesOf([upcastPartial<IChangesRepository>({ root: URI.file('/api') }), upcastPartial<IChangesRepository>({ root: URI.file('/web') })]), chatWindow));

		assert.deepStrictEqual({
			mainWindow: mainWindow.getContextKeyValue(ChangesHasRepositoriesContext.key),
			chatWindow: chatWindow.getContextKeyValue(ChangesHasRepositoriesContext.key),
		}, { mainWindow: false, chatWindow: true });
	});

	function createSession(id: string, options?: { readonly workspace?: ISessionWorkspace; readonly changesets?: readonly ISessionChangeset[]; readonly activeChat?: IObservable<IChat>; readonly mainChat?: IObservable<IChat>; readonly chats?: IObservable<readonly IChat[]>; readonly loading?: IObservable<boolean>; readonly baseBranchProtected?: boolean; readonly pullRequestState?: 'open' | 'closed' | 'merged'; readonly livePullRequestState?: 'open' | 'closed' | 'merged'; readonly pullRequestIcon?: { readonly id: string } }): ITestSessionWithChat {
		const workspace = options?.workspace ?? (options?.baseBranchProtected === undefined && options?.pullRequestState === undefined && options?.livePullRequestState === undefined && options?.pullRequestIcon === undefined
			? undefined
			: upcastPartial<ISessionWorkspace>({
				folders: [upcastPartial<ISessionFolder>({
					root: URI.file('/repo'),
					name: 'repo',
					gitRepository: upcastPartial<ISessionGitRepository>({
						uri: URI.file('/repo'),
						workTreeUri: URI.file('/repo.worktrees/session'),
						baseBranchName: 'main',
						baseBranchProtected: options.baseBranchProtected,
						gitHubInfo: constObservable(options.pullRequestState || options.livePullRequestState || options.pullRequestIcon ? {
							owner: 'microsoft',
							repo: 'vscode',
							pullRequest: {
								number: 1,
								uri: URI.parse('https://github.com/microsoft/vscode/pull/1'),
								icon: options.pullRequestIcon ?? Codicon.gitPullRequest,
								state: options.pullRequestState,
								liveState: options.livePullRequestState,
							},
						} : undefined),
					}),
				})],
			}));
		const defaultChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: `/${id}` }),
			changes: constObservable([]),
			changesets: constObservable(options?.changesets ?? []),
			workspace: constObservable(workspace),
		});
		return upcastPartial<ITestSessionWithChat>({
			resource: URI.from({ scheme: 'test-session', path: `/${id}` }),
			...withCreatedStatus(constObservable(true)),
			providerId: 'local-agent-host',
			sessionType: 'test',
			loading: options?.loading ?? constObservable(false),
			workspace: constObservable(workspace),
			activeChat: options?.activeChat ?? constObservable(defaultChat),
			mainChat: options?.mainChat ?? constObservable(defaultChat),
			chats: options?.chats ?? constObservable([defaultChat]),
		});
	}

	function createWorkspace(root: string, baseBranchRef?: string): ISessionWorkspace {
		const uri = URI.file(root);
		return upcastPartial<ISessionWorkspace>({
			uri,
			label: root,
			folders: [upcastPartial<ISessionFolder>({
				root: uri,
				workingDirectory: uri,
				name: root,
				gitRepository: upcastPartial<ISessionGitRepository>({
					uri,
					branchName: 'feature',
					baseBranchName: 'main',
					baseBranchRef,
				}),
			})],
		});
	}

	function createChangeset(operations: readonly ISessionChangesetOperation[], options?: {
		readonly isLoadingChanges?: IObservable<boolean>;
		readonly changes?: IObservable<readonly ISessionFileChange[]>;
		readonly resource?: URI;
		readonly folderFailures?: IObservable<readonly ISessionChangesetFolderFailure[]>;
	}): ISessionChangeset {
		return upcastPartial<ISessionChangeset>({
			id: 'branch',
			resource: options?.resource,
			folderFailures: options?.folderFailures,
			label: 'Branch Changes',
			isDefault: constObservable(true),
			isEnabled: constObservable(true),
			isLoadingChanges: options?.isLoadingChanges ?? constObservable(false),
			operations: constObservable(operations),
			changes: options?.changes ?? constObservable([]),
		});
	}

	function createTransientChangeset(): ISessionChangeset {
		return upcastPartial<ISessionChangeset>({
			id: 'turn:request',
			label: 'Turn Changes',
			isDefault: constObservable(false),
			isEnabled: constObservable(true),
			isLoadingChanges: constObservable(false),
			operations: constObservable([]),
			changes: constObservable([]),
		});
	}

	function createHarness(initialSession: ITestSessionWithChat, storageService = disposables.add(new TestStorageService()), windowSessions: readonly ITestSessionWithChat[] = []) {
		const activeSession = observableValue<ITestSessionWithChat | undefined>('test.activeSession', initialSession);
		const onDidReplaceSession = disposables.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		const onDidDeleteSession = disposables.add(new Emitter<ISession>());
		const onDidDeleteChat = disposables.add(new Emitter<IChatDeletedEvent>());
		const onDidDiscardNewSession = disposables.add(new Emitter<ISession>());
		const onDidReplaceNewDraftSession = disposables.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		const sessionsManagementService = new class extends mock<ISessionsManagementService>() {
			override readonly onDidReplaceSession = onDidReplaceSession.event;
			override readonly onDidDeleteSession = onDidDeleteSession.event;
			override readonly onDidDeleteChat = onDidDeleteChat.event;
			override readonly onDidDiscardNewSession = onDidDiscardNewSession.event;
			override readonly onDidReplaceNewDraftSession = onDidReplaceNewDraftSession.event;
		}();
		const feedbackByResource = new Map<string, readonly IAgentFeedback[]>();
		const agentFeedbackService = new class extends mock<IAgentFeedbackService>() {
			override readonly onDidChangeFeedback = Event.None;
			override readonly activeFeedbackSessionResource = constObservable(URI.from({ scheme: 'test-feedback' }));
			override getFeedback(resource: URI) { return feedbackByResource.get(resource.toString()) ?? []; }
		}();
		const codeReviewService = new class extends mock<ICodeReviewService>() {
			override getPRReviewState() {
				return constObservable({ kind: PRReviewStateKind.None } as const);
			}
		}();
		const contextKeyService = disposables.add(new MockContextKeyService());
		const service = disposables.add(new ChangesViewService(
			agentFeedbackService,
			codeReviewService,
			contextKeyService,
			sessionHostServiceOf(disposables, { mainWindowActiveSession: activeSession, gridShown: constObservable([]), windowSessions: constObservable(windowSessions) }),
			storageService,
			sessionsManagementService,
			// Local paths ignore case, as on macOS and Windows; those of an agent host, as on Linux, do not
			new class extends mock<IUriIdentityService>() { override readonly extUri = new ExtUri(uri => uri.scheme === Schemas.file); }(),
		));

		return { activeSession, contextKeyService, feedbackByResource, onDidDeleteChat, onDidDeleteSession, onDidDiscardNewSession, onDidReplaceNewDraftSession, onDidReplaceSession, service, storageService };
	}

	test('restores section collapse state independently per session', () => {
		const sessionA = createSession('a');
		const sessionB = createSession('b');
		const { activeSession, service } = createHarness(sessionA);

		const states = [service.activeSessionSectionCollapseStateObs.get()];
		service.setSectionCollapsed(sessionA.resource, 'checks', false);
		states.push(service.activeSessionSectionCollapseStateObs.get());
		activeSession.set(sessionB, undefined);
		states.push(service.activeSessionSectionCollapseStateObs.get());
		service.setSectionCollapsed(sessionB.resource, 'checks', false);
		states.push(service.activeSessionSectionCollapseStateObs.get());
		activeSession.set(sessionA, undefined);
		states.push(service.activeSessionSectionCollapseStateObs.get());

		assert.deepStrictEqual(states, [
			{ checks: true },
			{ checks: false },
			{ checks: true },
			{ checks: false },
			{ checks: false },
		]);
	});

	test('transfers collapse state on replacement and removes it on deletion', () => {
		const draft = createSession('draft');
		const committed = createSession('committed');
		const { activeSession, onDidDeleteSession, onDidReplaceSession, service } = createHarness(draft);
		const detailsViewState = {
			focus: [],
			selection: [],
			expanded: {},
			scrollTop: 40,
		};

		service.setSectionCollapsed(draft.resource, 'checks', false);
		service.setDetailsViewState(draft.resource, ChangesViewMode.List, detailsViewState);
		activeSession.set(committed, undefined);
		onDidReplaceSession.fire({ from: draft, to: committed });
		const afterReplacement = service.activeSessionSectionCollapseStateObs.get();
		const detailsAfterReplacement = service.getDetailsViewState(committed.resource, ChangesViewMode.List);
		const detailsViewStateTransfer = service.detailsViewStateTransferObs.get();
		onDidDeleteSession.fire(committed);
		const afterDeletion = service.activeSessionSectionCollapseStateObs.get();
		const detailsAfterDeletion = service.getDetailsViewState(committed.resource, ChangesViewMode.List);

		assert.deepStrictEqual({ afterReplacement, detailsAfterReplacement, detailsViewStateTransfer, afterDeletion, detailsAfterDeletion }, {
			afterReplacement: { checks: false },
			detailsAfterReplacement: detailsViewState,
			detailsViewStateTransfer: { from: draft.resource, to: committed.resource },
			afterDeletion: { checks: true },
			detailsAfterDeletion: undefined,
		});
	});

	test('removes collapse state when a draft is discarded or replaced by another draft', () => {
		const firstDraft = createSession('first-draft');
		const secondDraft = createSession('second-draft');
		const { activeSession, onDidDiscardNewSession, onDidReplaceNewDraftSession, service } = createHarness(firstDraft);

		service.setSectionCollapsed(firstDraft.resource, 'checks', false);
		activeSession.set(secondDraft, undefined);
		onDidReplaceNewDraftSession.fire({ from: firstDraft, to: secondDraft });
		const afterReplacement = service.activeSessionSectionCollapseStateObs.get();
		service.setSectionCollapsed(secondDraft.resource, 'checks', false);
		onDidDiscardNewSession.fire(secondDraft);
		const afterDiscard = service.activeSessionSectionCollapseStateObs.get();

		assert.deepStrictEqual({ afterReplacement, afterDiscard }, {
			afterReplacement: { checks: true },
			afterDiscard: { checks: true },
		});
	});

	test('restores details view state independently per session and view mode', () => {
		const sessionA = createSession('a');
		const sessionB = createSession('b');
		const { service } = createHarness(sessionA);
		const listState = {
			focus: ['file:///repo/a.ts'],
			selection: ['file:///repo/a.ts'],
			expanded: {},
			scrollTop: 80,
		};
		const treeState = {
			focus: [],
			selection: [],
			expanded: { 'file:///repo/src': 0 as const },
			scrollTop: 120,
		};

		service.setDetailsViewState(sessionA.resource, ChangesViewMode.List, listState);
		service.setDetailsViewState(sessionA.resource, ChangesViewMode.Tree, treeState);

		assert.deepStrictEqual({
			sessionAList: service.getDetailsViewState(sessionA.resource, ChangesViewMode.List),
			sessionATree: service.getDetailsViewState(sessionA.resource, ChangesViewMode.Tree),
			sessionBList: service.getDetailsViewState(sessionB.resource, ChangesViewMode.List),
		}, {
			sessionAList: listState,
			sessionATree: treeState,
			sessionBList: undefined,
		});
	});

	test('retains details view state for the 100 most recently used sessions', () => {
		const firstSession = createSession('0');
		const { service } = createHarness(firstSession);
		const state = {
			focus: [],
			selection: [],
			expanded: {},
			scrollTop: 0,
		};

		for (let i = 0; i <= 100; i++) {
			service.setDetailsViewState(createSession(`${i}`).resource, ChangesViewMode.List, state);
		}

		assert.deepStrictEqual({
			first: service.getDetailsViewState(firstSession.resource, ChangesViewMode.List),
			last: service.getDetailsViewState(createSession('100').resource, ChangesViewMode.List),
		}, {
			first: undefined,
			last: state,
		});
	});

	test('persists Changes view state mutations immediately', () => {
		const draft = createSession('draft');
		const committed = createSession('committed');
		const storageService = disposables.add(new TestStorageService());
		const firstHarness = createHarness(draft, storageService);
		const detailsViewState = {
			focus: ['file:///repo/a.ts'],
			selection: ['file:///repo/a.ts'],
			expanded: { 'file:///repo/src': 0 as const },
			scrollTop: 64,
		};

		firstHarness.service.setDetailsViewState(draft.resource, ChangesViewMode.Tree, detailsViewState);
		firstHarness.onDidReplaceSession.fire({ from: draft, to: committed });
		firstHarness.service.dispose();

		const restoredService = createHarness(committed, storageService).service;
		assert.deepStrictEqual({
			detailsViewState: restoredService.getDetailsViewState(committed.resource, ChangesViewMode.Tree),
			draftDetailsViewState: restoredService.getDetailsViewState(draft.resource, ChangesViewMode.Tree),
		}, {
			detailsViewState,
			draftDetailsViewState: undefined,
		});
	});

	test('a Changes editor that follows its input, as in an editor window, is of the session of its input whichever session the window shows, of the chat it names, else of the chat the window shows of it while it shows it, as are its diffs, and is not of the main window, whose workspace is the one mounted', () => {
		const createChat = (id: string) => upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: `/${id}` }),
			changes: constObservable([]),
			workspace: constObservable(undefined),
			changesets: constObservable([createChangeset([])]),
		});
		const chatA1 = createChat('a1');
		const chatA2 = createChat('a2');
		const chatB = createChat('b');
		const sessionA = createSession('a', { chats: constObservable([chatA1, chatA2]), activeChat: constObservable(chatA1), mainChat: constObservable(chatA1) });
		const sessionB = createSession('b', { chats: constObservable([chatB]), activeChat: constObservable(chatB), mainChat: constObservable(chatB) });
		const { service } = createHarness(sessionA);
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, getSession: resource => [sessionA, sessionB].find(session => session.resource.toString() === resource.toString()) });
		const windowSession = observableValue<ITestSessionWithChat | undefined>('windowSession', sessionA);
		const windowChat = observableValue<IChat | undefined>('windowChat', chatA2);
		const mainWindowHost = new SessionHost({ kind: SessionHostKind.MainWindow, parent: undefined, session: windowSession, chat: windowChat, contextKeyService: upcastPartial<IContextKeyService>({}) });
		const ofSession = createChangesEditorScope(service, sessionsManagementService, mainWindowHost, constObservable({ session: sessionA.resource, chat: undefined }), true);
		const ofChat = createChangesEditorScope(service, sessionsManagementService, mainWindowHost, constObservable({ session: sessionA.resource, chat: chatA2.resource }), true);
		const describe = (scope: IChangesSessionScope) => ({ session: scope.session.get()?.resource.path, chat: scope.chat.get()?.resource.path, isMainWindow: scope.isMainWindow });
		const describeAll = () => ({ ofSession: describe(ofSession), ofChat: describe(ofChat) });

		const shown = describeAll();
		windowSession.set(sessionB, undefined);
		windowChat.set(chatB, undefined);
		const anotherShown = describeAll();
		windowSession.set(sessionA, undefined);
		windowChat.set(chatA1, undefined);
		const mainChatShown = describeAll();

		const a = sessionA.resource.path;
		assert.deepStrictEqual({ shown, anotherShown, mainChatShown }, {
			shown: { ofSession: { session: a, chat: '/a2', isMainWindow: false }, ofChat: { session: a, chat: '/a2', isMainWindow: false } },
			anotherShown: { ofSession: { session: undefined, chat: undefined, isMainWindow: false }, ofChat: { session: a, chat: '/a2', isMainWindow: false } },
			mainChatShown: { ofSession: { session: a, chat: '/a1', isMainWindow: false }, ofChat: { session: a, chat: '/a2', isMainWindow: false } },
		});
	});

	test('a Changes editor of a chat in a chat window keeps the scope of that chat, and selects its changesets, while the window shows another chat; one of the session follows the window, and the main window\'s is unchanged', () => {
		const createChat = (id: string) => upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: `/${id}` }),
			changes: constObservable([]),
			workspace: constObservable(undefined),
			changesets: constObservable([
				createChangeset([]),
				upcastPartial<ISessionChangeset>({ ...createChangeset([]), id: SESSION_CHANGES_CHANGESET_ID, label: 'Session Changes', isDefault: constObservable(false) }),
			]),
		});
		const chatA = createChat('a');
		const chatB = createChat('b');
		const session = createSession('s', { chats: constObservable([chatA, chatB]), activeChat: constObservable(chatA), mainChat: constObservable(chatA) });
		const { service } = createHarness(session);
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, getSession: resource => resource.toString() === session.resource.toString() ? session : undefined });
		const contextKeyService = upcastPartial<IContextKeyService>({});
		const windowChat = observableValue<IChat | undefined>('windowChat', chatB);
		const chatWindowHost = new SessionHost({ kind: SessionHostKind.ChatWindow, parent: undefined, session: constObservable<ITestSessionWithChat | undefined>(session), chat: windowChat, contextKeyService });
		const mainWindowHost = new SessionHost({ kind: SessionHostKind.MainWindow, parent: undefined, session: constObservable<ITestSessionWithChat | undefined>(session), chat: constObservable(chatA), contextKeyService });
		const naming = (chat: IChat | undefined) => constObservable({ session: session.resource, chat: chat?.resource });
		const ofNestedChat = createChangesEditorScope(service, sessionsManagementService, chatWindowHost, naming(chatB));
		const ofWindowChat = createChangesEditorScope(service, sessionsManagementService, chatWindowHost, naming(chatA));
		const ofSession = createChangesEditorScope(service, sessionsManagementService, chatWindowHost, naming(undefined));
		const ofMainWindow = createChangesEditorScope(service, sessionsManagementService, mainWindowHost, naming(chatB));
		const describe = (scope: IChangesSessionScope) => ({ chat: scope.chat.get()?.resource.path, changeset: scope.changes.changesetObs.get()?.id, isMainWindow: scope.isMainWindow });
		const describeAll = () => ({ ofNestedChat: describe(ofNestedChat), ofWindowChat: describe(ofWindowChat), ofSession: describe(ofSession), ofMainWindow: describe(ofMainWindow) });

		const nestedChatShown = describeAll();
		windowChat.set(chatA, undefined);
		// As the changeset picker of the editor of the nested chat selects one.
		service.setChangesetId(SESSION_CHANGES_CHANGESET_ID, ofNestedChat.session.get(), ofNestedChat.chat.get());
		const windowChatShown = describeAll();
		windowChat.set(chatB, undefined);
		const nestedChatShownAgain = describeAll();

		assert.deepStrictEqual({ nestedChatShown, windowChatShown, nestedChatShownAgain }, {
			nestedChatShown: {
				ofNestedChat: { chat: '/b', changeset: 'branch', isMainWindow: false },
				ofWindowChat: { chat: '/a', changeset: 'branch', isMainWindow: false },
				ofSession: { chat: '/b', changeset: 'branch', isMainWindow: false },
				ofMainWindow: { chat: '/a', changeset: 'branch', isMainWindow: true },
			},
			windowChatShown: {
				ofNestedChat: { chat: '/b', changeset: SESSION_CHANGES_CHANGESET_ID, isMainWindow: false },
				ofWindowChat: { chat: '/a', changeset: 'branch', isMainWindow: false },
				ofSession: { chat: '/a', changeset: 'branch', isMainWindow: false },
				ofMainWindow: { chat: '/a', changeset: 'branch', isMainWindow: true },
			},
			nestedChatShownAgain: {
				ofNestedChat: { chat: '/b', changeset: SESSION_CHANGES_CHANGESET_ID, isMainWindow: false },
				ofWindowChat: { chat: '/a', changeset: 'branch', isMainWindow: false },
				ofSession: { chat: '/b', changeset: SESSION_CHANGES_CHANGESET_ID, isMainWindow: false },
				ofMainWindow: { chat: '/a', changeset: 'branch', isMainWindow: true },
			},
		});
	});

	test('getSessionChanges observes its own session independently of the active session', () => {
		const changesetA = createChangeset([upcastPartial<ISessionChangesetOperation>({ id: 'op-a', scopes: [] })]);
		const changesetB = createChangeset([upcastPartial<ISessionChangesetOperation>({ id: 'op-b', scopes: [] })]);
		const sessionA = createSession('a', { changesets: [changesetA] });
		const sessionB = createSession('b', { changesets: [changesetB] });
		const { activeSession, service } = createHarness(sessionA);
		const scopedSession = observableValue<ITestSessionWithChat | undefined>('test.scopedSession', sessionB);

		const scoped = service.getSessionChanges(scopedSession, derived(reader => scopedSession.read(reader)?.activeChat.read(reader)));
		const read = () => ({
			scopedResource: scoped.resourceObs.get()?.toString(),
			scopedChangeset: scoped.changesetOperationsObs.get().map(o => o.id).join(),
			activeResource: service.activeSessionResourceObs.get()?.toString(),
			activeChangeset: service.activeSessionChangesetOperationsObs.get().map(o => o.id).join(),
		});
		const initial = read();
		activeSession.set(sessionB, undefined);
		const activeSwitched = read();
		scopedSession.set(sessionA, undefined);
		const scopedSwitched = read();
		scopedSession.set(undefined, undefined);
		const scopedCleared = { resource: scoped.resourceObs.get(), changeset: scoped.changesetOperationsObs.get().map(o => o.id).join() };

		assert.deepStrictEqual({ initial, activeSwitched, scopedSwitched, scopedCleared }, {
			initial: { scopedResource: sessionB.resource.toString(), scopedChangeset: 'op-b', activeResource: sessionA.resource.toString(), activeChangeset: 'op-a' },
			activeSwitched: { scopedResource: sessionB.resource.toString(), scopedChangeset: 'op-b', activeResource: sessionB.resource.toString(), activeChangeset: 'op-b' },
			scopedSwitched: { scopedResource: sessionA.resource.toString(), scopedChangeset: 'op-a', activeResource: sessionB.resource.toString(), activeChangeset: 'op-b' },
			scopedCleared: { resource: undefined, changeset: '' },
		});
	});

	test('getSessionChanges counts agent feedback of its own session', () => {
		const sessionA = createSession('a');
		const sessionB = createSession('b');
		const { feedbackByResource, service } = createHarness(sessionA);
		const feedbackItem = (path: string) => upcastPartial<IAgentFeedback>({ resourceUri: URI.file(path), state: AgentFeedbackState.Created });
		feedbackByResource.set(sessionB.resource.toString(), [feedbackItem('/b.ts'), feedbackItem('/b.ts')]);
		const scopedSession = observableValue<ITestSessionWithChat | undefined>('test.scopedSession', sessionB);

		const scoped = service.getSessionChanges(scopedSession, derived(reader => scopedSession.read(reader)?.activeChat.read(reader)));

		assert.deepStrictEqual({
			scoped: [...scoped.agentFeedbackCountByFileObs.get()],
			active: [...service.activeSessionAgentFeedbackCountByFileObs.get()],
		}, {
			scoped: [[URI.file('/b.ts').fsPath, 2]],
			active: [],
		});
	});

	test('scopes a transient changeset to its session and clears it on provider selection', () => {
		const branchChangeset = createChangeset([]);
		const transientChangeset = createTransientChangeset();
		const sessionA = createSession('a', { changesets: [branchChangeset] });
		const sessionB = createSession('b', { changesets: [branchChangeset] });
		const { activeSession, service } = createHarness(sessionA);

		service.showChangeset(transientChangeset);
		const transientSelection = {
			changesets: service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id),
			selected: service.activeSessionChangesetObs.get()?.id,
		};
		service.setChangesetId(branchChangeset.id);
		const providerSelection = {
			changesets: service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id),
			selected: service.activeSessionChangesetObs.get()?.id,
		};
		service.showChangeset(transientChangeset);
		activeSession.set(sessionB, undefined);
		const afterSessionSwitch = {
			changesets: service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id),
			selected: service.activeSessionChangesetObs.get()?.id,
		};
		activeSession.set(sessionA, undefined);
		const afterSwitchingBack = {
			changesets: service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id),
			selected: service.activeSessionChangesetObs.get()?.id,
		};

		assert.deepStrictEqual({ transientSelection, providerSelection, afterSessionSwitch, afterSwitchingBack }, {
			transientSelection: {
				changesets: ['branch', 'turn:request'],
				selected: 'turn:request',
			},
			providerSelection: {
				changesets: ['branch'],
				selected: 'branch',
			},
			afterSessionSwitch: {
				changesets: ['branch'],
				selected: 'branch',
			},
			afterSwitchingBack: {
				changesets: ['branch', 'turn:request'],
				selected: 'turn:request',
			},
		});
	});

	test('publishes reviewed files by their file resource, including deleted files', () => {
		const changes: readonly IChatSessionFileChange2[] = [
			{ uri: URI.file('/repo/modified.ts'), modifiedUri: URI.file('/repo/modified.ts'), originalUri: URI.parse('git-blob:/repo/modified.ts'), insertions: 1, deletions: 1, reviewed: true },
			{ uri: URI.file('/repo/deleted.ts'), modifiedUri: undefined, originalUri: URI.parse('git-blob:/repo/deleted.ts'), insertions: 0, deletions: 3, reviewed: true },
			{ uri: URI.file('/repo/unreviewed.ts'), modifiedUri: URI.file('/repo/unreviewed.ts'), originalUri: undefined, insertions: 2, deletions: 0, reviewed: false },
		];
		const changeset = createChangeset([], { changes: constObservable(changes) });
		const { contextKeyService } = createHarness(createSession('reviewed', { changesets: [changeset] }));

		assert.deepStrictEqual(contextKeyService.getContextKeyValue(ChangesetReviewedFilesContext.key), [
			'file:///repo/modified.ts',
			'file:///repo/deleted.ts',
		]);
	});

	test('tracks changeset snapshot availability independently of the file count', () => {
		const cachedChange = upcastPartial<ISessionFileChange>({
			modifiedUri: URI.file('/repo/cached.ts'),
		});
		const isLoadingChanges = observableValue('isLoadingChanges', true);
		const changes = observableValue<readonly ISessionFileChange[]>('changes', [cachedChange]);
		const changeset = createChangeset([], { isLoadingChanges, changes });
		const { service } = createHarness(createSession('cached', { changesets: [changeset] }));

		const beforeSnapshot = {
			changesetLoading: service.activeSessionChangesetLoadingObs.get(),
			sessionLoading: service.activeSessionLoadingObs.get(),
			changes: service.activeSessionChangesObs.get().map(change => change.modifiedUri?.toString()),
		};
		isLoadingChanges.set(false, undefined);
		const populatedSnapshot = {
			changesetLoading: service.activeSessionChangesetLoadingObs.get(),
			sessionLoading: service.activeSessionLoadingObs.get(),
			changes: service.activeSessionChangesObs.get().map(change => change.modifiedUri?.toString()),
		};
		changes.set([], undefined);
		const emptySnapshot = {
			changesetLoading: service.activeSessionChangesetLoadingObs.get(),
			sessionLoading: service.activeSessionLoadingObs.get(),
			changes: service.activeSessionChangesObs.get().map(change => change.modifiedUri?.toString()),
		};

		assert.deepStrictEqual({ beforeSnapshot, populatedSnapshot, emptySnapshot }, {
			beforeSnapshot: {
				changesetLoading: true,
				sessionLoading: true,
				changes: [],
			},
			populatedSnapshot: {
				changesetLoading: false,
				sessionLoading: false,
				changes: ['file:///repo/cached.ts'],
			},
			emptySnapshot: {
				changesetLoading: false,
				sessionLoading: false,
				changes: [],
			},
		});
	});

	test('preserves the changes summary while changes are loading', () => {
		const isLoadingChanges = observableValue('isLoadingChanges', false);
		const changes = observableValue<readonly ISessionFileChange[]>('changes', [
			upcastPartial<ISessionFileChange>({ insertions: 5, deletions: 7 }),
			upcastPartial<ISessionFileChange>({ insertions: 6, deletions: 3 }),
		]);
		const changeset = createChangeset([], { isLoadingChanges, changes });
		const { service } = createHarness(createSession('summary', { changesets: [changeset] }));

		const summaries = [service.activeSessionChangesSummaryObs.get()];
		isLoadingChanges.set(true, undefined);
		changes.set([], undefined);
		summaries.push(service.activeSessionChangesSummaryObs.get());
		isLoadingChanges.set(false, undefined);
		summaries.push(service.activeSessionChangesSummaryObs.get());

		assert.deepStrictEqual(summaries, [
			{ additions: 11, deletions: 10, files: 2 },
			{ additions: 11, deletions: 10, files: 2 },
			undefined,
		]);
	});

	test('keeps the changes of a loaded changeset while it loads again and replaces them once loaded, but publishes none for a changeset loading for the first time', () => {
		const change = (path: string) => upcastPartial<ISessionFileChange>({ modifiedUri: URI.file(path), insertions: 1, deletions: 0 });
		const isLoadingChanges = observableValue('isLoadingChanges', false);
		const changes = observableValue<readonly ISessionFileChange[]>('changes', [change('/repo/old-base.ts')]);
		const branchChangeset = createChangeset([], { isLoadingChanges, changes });
		const otherChangeset = { ...createChangeset([], { isLoadingChanges: constObservable(true), changes: constObservable([change('/repo/other.ts')]) }), id: 'other', isDefault: constObservable(false) };
		const { service } = createHarness(createSession('reload', { changesets: [branchChangeset, otherChangeset] }));
		const snapshot = () => ({ loading: service.activeSessionChangesetLoadingObs.get(), changes: service.activeSessionChangesObs.get().map(change => change.modifiedUri?.path) });

		const loaded = snapshot();
		// E.g. the base branch of Branch Changes changed: the changeset loads with the files it had.
		isLoadingChanges.set(true, undefined);
		const reloading = snapshot();
		changes.set([change('/repo/new-base.ts')], undefined);
		const changedWhileReloading = snapshot();
		isLoadingChanges.set(false, undefined);
		const reloaded = snapshot();
		service.setChangesetId('other');
		const otherLoading = snapshot();

		assert.deepStrictEqual({ loaded, reloading, changedWhileReloading, reloaded, otherLoading }, {
			loaded: { loading: false, changes: ['/repo/old-base.ts'] },
			reloading: { loading: true, changes: ['/repo/old-base.ts'] },
			changedWhileReloading: { loading: true, changes: ['/repo/old-base.ts'] },
			reloaded: { loading: false, changes: ['/repo/new-base.ts'] },
			otherLoading: { loading: true, changes: [] },
		});
	});

	test('shows only the active chat catalogue including projected session changes', () => {
		const branchChangeset = { ...createChangeset([]), id: 'branch' };
		const uncommittedChangeset = { ...createChangeset([]), id: UNCOMMITTED_CHANGES_CHANGESET_ID };
		const sessionResource = URI.parse('changeset:/session');
		const mainSessionChangeset = { ...createChangeset([], { resource: sessionResource }), id: SESSION_CHANGES_CHANGESET_ID };
		const peerSessionChangeset = { ...createChangeset([], { resource: sessionResource }), id: SESSION_CHANGES_CHANGESET_ID };
		const lastTurnChangeset = { ...createChangeset([]), id: TURN_CHANGES_CHANGESET_ID };
		const firstChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/first' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([branchChangeset, uncommittedChangeset, mainSessionChangeset, lastTurnChangeset]),
		});
		const secondChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/second' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([peerSessionChangeset, lastTurnChangeset]),
		});
		const activeChat = observableValue<IChat>('test.activeChat', firstChat);
		const { service } = createHarness(createSession('a', {
			activeChat,
			mainChat: constObservable(firstChat),
			chats: constObservable([firstChat, secondChat]),
		}));

		const first = service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id);
		activeChat.set(secondChat, undefined);
		const second = service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id);

		assert.deepStrictEqual({ first, second }, {
			first: ['branch', UNCOMMITTED_CHANGES_CHANGESET_ID, SESSION_CHANGES_CHANGESET_ID, TURN_CHANGES_CHANGESET_ID],
			second: [SESSION_CHANGES_CHANGESET_ID, TURN_CHANGES_CHANGESET_ID],
		});
	});

	test('retains changeset preferences independently per chat', () => {
		const branchChangeset = { ...createChangeset([]), id: 'branch' };
		const sessionResource = URI.parse('changeset:/session');
		const mainSessionChangeset = { ...createChangeset([], { resource: sessionResource }), id: SESSION_CHANGES_CHANGESET_ID, isDefault: constObservable(false) };
		const peerSessionChangeset = { ...createChangeset([], { resource: sessionResource }), id: SESSION_CHANGES_CHANGESET_ID };
		const lastTurnChangeset = { ...createChangeset([]), id: TURN_CHANGES_CHANGESET_ID, isDefault: constObservable(false) };
		const mainChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/main' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([branchChangeset, mainSessionChangeset, lastTurnChangeset]),
		});

		const peerChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/peer' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([peerSessionChangeset, lastTurnChangeset]),
		});
		const unvisitedChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/unvisited' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([peerSessionChangeset, lastTurnChangeset]),
		});
		const activeChat = observableValue<IChat>('test.activeChat', mainChat);
		const { activeSession, service } = createHarness(createSession('a', {
			activeChat,
			mainChat: constObservable(mainChat),
			chats: constObservable([mainChat, peerChat, unvisitedChat]),
		}));

		service.setChangesetId('branch');
		const mainSelection = service.activeSessionChangesetObs.get()?.id;
		activeChat.set(peerChat, undefined);
		const peerFallback = service.activeSessionChangesetObs.get()?.id;
		service.setChangesetId(TURN_CHANGES_CHANGESET_ID);
		const peerSelection = service.activeSessionChangesetObs.get()?.id;
		activeChat.set(mainChat, undefined);
		const restoredMainSelection = service.activeSessionChangesetObs.get()?.id;
		activeChat.set(peerChat, undefined);
		const restoredPeerSelection = service.activeSessionChangesetObs.get()?.id;
		activeChat.set(unvisitedChat, undefined);
		const unvisitedSelection = service.activeSessionChangesetObs.get()?.id;
		activeSession.set(createSession('b', {
			changesets: [branchChangeset, lastTurnChangeset],
		}), undefined);
		const unrelatedSessionSelection = service.activeSessionChangesetObs.get()?.id;

		assert.deepStrictEqual({
			mainSelection,
			peerFallback,
			peerSelection,
			restoredMainSelection,
			restoredPeerSelection,
			unvisitedSelection,
			unrelatedSessionSelection,
		}, {
			mainSelection: 'branch',
			peerFallback: SESSION_CHANGES_CHANGESET_ID,
			peerSelection: TURN_CHANGES_CHANGESET_ID,
			restoredMainSelection: 'branch',
			restoredPeerSelection: TURN_CHANGES_CHANGESET_ID,
			unvisitedSelection: SESSION_CHANGES_CHANGESET_ID,
			unrelatedSessionSelection: 'branch',
		});
	});

	test('the changes of a known session that no host shows, without view state, are those of its main chat', () => {
		const changeset = createChangeset([upcastPartial<ISessionChangesetOperation>({ id: 'op-hidden', scopes: [] })]);
		const { service } = createHarness(createSession('a'));
		// A session as the management service has it: no active chat, as no host shows it
		const { activeChat: _activeChat, ...hidden } = createSession('hidden', { changesets: [changeset] });

		const changes = getChangesOfSession(service, { session: undefined, chat: undefined }, upcastPartial<ISession>(hidden));

		assert.deepStrictEqual({ resource: changes.resourceObs.get()?.toString(), operations: changes.changesetOperationsObs.get().map(operation => operation.id) }, {
			resource: hidden.resource.toString(),
			operations: ['op-hidden'],
		});
	});

	test('an explicit chat of the active session other than the one it shows has its own changes, and its own review state', () => {
		const reviewed: string[] = [];
		const changesetOf = (id: string) => ({ ...createChangeset([upcastPartial<ISessionChangesetOperation>({ id: `op-${id}`, scopes: [] })]), id, setReviewState: () => reviewed.push(id) });
		const chatOf = (id: string) => upcastPartial<IChat>({ resource: URI.from({ scheme: 'test-chat', path: `/${id}` }), changes: constObservable([]), changesets: constObservable([changesetOf(id)]), workspace: constObservable(undefined) });
		const chatA = chatOf('a');
		const chatB = chatOf('b');
		const session = createSession('session', { activeChat: constObservable(chatA), mainChat: constObservable(chatA), chats: constObservable([chatA, chatB]) });
		const { service } = createHarness(session);
		const owner = { session, chat: chatA };

		const ofB = getChangesOfSession(service, owner, session, chatB).changesetOperationsObs.get().map(operation => operation.id);
		const ofA = getChangesOfSession(service, owner, session, chatA).changesetOperationsObs.get().map(operation => operation.id);
		service.setChangesetFilesReviewState([URI.file('/repo/file.ts')], true, session, chatB);

		assert.deepStrictEqual({ ofA, ofB, reviewed }, { ofA: ['op-a'], ofB: ['op-b'], reviewed: ['b'] });
	});

	test('selects a changeset of an explicit session without affecting the active session', () => {
		const branchChangeset = { ...createChangeset([]), id: 'branch' };
		const turnChangeset = { ...createChangeset([]), id: TURN_CHANGES_CHANGESET_ID, isDefault: constObservable(false) };
		const { service } = createHarness(createSession('a', { changesets: [branchChangeset, turnChangeset] }));
		const other = createSession('b', { changesets: [branchChangeset, turnChangeset] });

		service.setChangesetId(TURN_CHANGES_CHANGESET_ID, other, other.activeChat.get());
		const otherSelection = service.getSessionChanges(constObservable(other), other.activeChat).changesetObs.get()?.id;
		const activeSelection = service.activeSessionChangesetObs.get()?.id;

		assert.deepStrictEqual({ otherSelection, activeSelection }, { otherSelection: TURN_CHANGES_CHANGESET_ID, activeSelection: 'branch' });
	});

	test('confirmed deletion removes only the exact owner when the chat catalogue is incomplete or stale', () => {
		const branch = { ...createChangeset([]), id: 'branch' };
		const turn = { ...createChangeset([]), id: TURN_CHANGES_CHANGESET_ID, isDefault: constObservable(false) };
		const main = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/main'), workspace: constObservable(undefined),
			changes: constObservable([]), changesets: constObservable([branch, turn]),
		});
		const peer = { ...main, resource: URI.parse('test-chat:/peer') };
		const third = { ...main, resource: URI.parse('test-chat:/third') };
		const activeChat = observableValue<IChat>('activeChat', main);
		const chats = observableValue<readonly IChat[]>('chats', [main, peer, third]);
		const session = createSession('a', { activeChat, chats, mainChat: constObservable(main) });
		const { service, onDidDeleteChat } = createHarness(session);
		service.setChangesetId(TURN_CHANGES_CHANGESET_ID);
		activeChat.set(peer, undefined);
		service.setChangesetId('branch');
		activeChat.set(third, undefined);
		service.setChangesetId(TURN_CHANGES_CHANGESET_ID);
		activeChat.set(peer, undefined);
		chats.set([], undefined);
		onDidDeleteChat.fire({ session, sessionResource: session.resource, chatResource: main.resource });
		const retainedPeer = service.activeSessionChangesetObs.get()?.id;
		chats.set([main, peer, third], undefined);
		activeChat.set(main, undefined);
		const deletedMain = service.activeSessionChangesetObs.get()?.id;
		assert.deepStrictEqual({ retainedPeer, deletedMain }, {
			retainedPeer: 'branch', deletedMain: 'branch',
		});
	});

	test('falls back to each chat\'s own default rather than another chat\'s selection', () => {
		const createChat = (path: string, defaultId: string) => upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([BRANCH_CHANGES_CHANGESET_ID, UNCOMMITTED_CHANGES_CHANGESET_ID, SESSION_CHANGES_CHANGESET_ID].map(id => ({
				...createChangeset([]),
				id,
				isDefault: constObservable(id === defaultId),
			}))),
		});
		const mainChat = createChat('/main', BRANCH_CHANGES_CHANGESET_ID);
		const nestedChat = createChat('/nested', SESSION_CHANGES_CHANGESET_ID);
		const activeChat = observableValue<IChat>('test.activeChat', mainChat);
		const { service } = createHarness(createSession('a', {
			activeChat,
			mainChat: constObservable(mainChat),
			chats: constObservable([mainChat, nestedChat]),
		}));
		const selected = () => service.activeSessionChangesetObs.get()?.id;

		const mainDefault = selected();
		activeChat.set(nestedChat, undefined);
		const nestedDefault = selected();
		service.setChangesetId(UNCOMMITTED_CHANGES_CHANGESET_ID);
		activeChat.set(mainChat, undefined);
		const mainAfterNestedPick = selected();
		service.setChangesetId(SESSION_CHANGES_CHANGESET_ID);
		activeChat.set(nestedChat, undefined);
		const nestedAfterMainPick = selected();

		assert.deepStrictEqual({ mainDefault, nestedDefault, mainAfterNestedPick, nestedAfterMainPick }, {
			mainDefault: BRANCH_CHANGES_CHANGESET_ID,
			nestedDefault: SESSION_CHANGES_CHANGESET_ID,
			mainAfterNestedPick: BRANCH_CHANGES_CHANGESET_ID,
			nestedAfterMainPick: UNCOMMITTED_CHANGES_CHANGESET_ID,
		});
	});

	test('preserves resolved changes while equivalent chat projections hand off', () => {
		const sharedResource = URI.parse('changeset:/shared-branch');
		const cachedChange = upcastPartial<ISessionFileChange>({
			modifiedUri: URI.file('/repo/cached.ts'),
			insertions: 1,
			deletions: 0,
		});
		const firstChangeset = createChangeset([], {
			resource: sharedResource,
			changes: constObservable([cachedChange]),
		});
		const sharedLoadingChangeset = createChangeset([], {
			resource: sharedResource,
			isLoadingChanges: constObservable(true),
			changes: constObservable([]),
		});
		const differentLoadingChangeset = createChangeset([], {
			resource: URI.parse('changeset:/different-branch'),
			isLoadingChanges: constObservable(true),
			changes: constObservable([]),
		});
		const firstChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/first' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([firstChangeset]),
		});
		const sharedChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/shared' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([sharedLoadingChangeset]),
		});
		const differentChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/different' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable([differentLoadingChangeset]),
		});
		const activeChat = observableValue<IChat>('test.activeChat', firstChat);
		const { service } = createHarness(createSession('a', {
			activeChat,
			mainChat: constObservable(firstChat),
			chats: constObservable([firstChat, sharedChat, differentChat]),
		}));
		const snapshot = () => ({
			loading: service.activeSessionChangesetLoadingObs.get(),
			changes: service.activeSessionChangesObs.get().map(change => change.modifiedUri?.toString()),
		});

		const beforeSwitch = snapshot();
		activeChat.set(sharedChat, undefined);
		const sharedSwitch = snapshot();
		activeChat.set(differentChat, undefined);
		const differentSwitch = snapshot();

		assert.deepStrictEqual({ beforeSwitch, sharedSwitch, differentSwitch }, {
			beforeSwitch: { loading: false, changes: ['file:///repo/cached.ts'] },
			sharedSwitch: { loading: false, changes: ['file:///repo/cached.ts'] },
			differentSwitch: { loading: true, changes: [] },
		});
	});

	test('preserves branch changes while a same-scope chat that selected them loads its catalogue', () => {
		const workspace = createWorkspace('/repo');
		const sharedResource = URI.parse('changeset:/shared-branch');
		const cachedChange = upcastPartial<ISessionFileChange>({
			modifiedUri: URI.file('/repo/cached.ts'),
			insertions: 1,
			deletions: 0,
		});
		const resolvedChange = upcastPartial<ISessionFileChange>({
			modifiedUri: URI.file('/repo/resolved.ts'),
			insertions: 1,
			deletions: 0,
		});
		const incomingLoading = observableValue('test.incomingLoading', true);
		const incomingChanges = observableValue<readonly ISessionFileChange[]>('test.incomingChanges', []);
		const mainChangeset = createChangeset([], {
			resource: sharedResource,
			changes: constObservable([cachedChange]),
		});
		const peerChangeset = createChangeset([], {
			resource: sharedResource,
			isLoadingChanges: incomingLoading,
			changes: incomingChanges,
		});
		const peerChangesets = observableValue<readonly ISessionChangeset[] | undefined>('test.peerChangesets', undefined);
		const mainChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/main' }),
			workspace: constObservable(workspace),
			changes: constObservable([]),
			changesets: constObservable([mainChangeset]),
		});
		const peerChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/peer' }),
			workspace: constObservable(workspace),
			changes: constObservable([]),
			changesets: peerChangesets,
		});
		const activeChat = observableValue<IChat>('test.activeChat', mainChat);
		const { service } = createHarness(createSession('a', {
			workspace,
			activeChat,
			mainChat: constObservable(mainChat),
			chats: constObservable([mainChat, peerChat]),
		}));
		const snapshot = () => ({
			changeset: service.activeSessionChangesetObs.get()?.id,
			catalogueLoading: service.activeSessionChangesetsLoadingObs.get(),
			sessionLoading: service.activeSessionLoadingObs.get(),
			changes: service.activeSessionChangesObs.get().map(change => change.modifiedUri?.toString()),
		});

		activeChat.set(peerChat, undefined);
		service.setChangesetId(BRANCH_CHANGES_CHANGESET_ID);
		activeChat.set(mainChat, undefined);
		const beforeSwitch = snapshot();
		activeChat.set(peerChat, undefined);
		const pendingCatalogue = snapshot();
		peerChangesets.set([peerChangeset], undefined);
		const subscribed = snapshot();
		incomingChanges.set([resolvedChange], undefined);
		incomingLoading.set(false, undefined);
		const resolved = snapshot();

		assert.deepStrictEqual({ beforeSwitch, pendingCatalogue, subscribed, resolved }, {
			beforeSwitch: {
				changeset: BRANCH_CHANGES_CHANGESET_ID,
				catalogueLoading: false,
				sessionLoading: false,
				changes: ['file:///repo/cached.ts'],
			},
			pendingCatalogue: {
				changeset: BRANCH_CHANGES_CHANGESET_ID,
				catalogueLoading: true,
				sessionLoading: false,
				changes: ['file:///repo/cached.ts'],
			},
			subscribed: {
				changeset: BRANCH_CHANGES_CHANGESET_ID,
				catalogueLoading: false,
				sessionLoading: false,
				changes: ['file:///repo/cached.ts'],
			},
			resolved: {
				changeset: BRANCH_CHANGES_CHANGESET_ID,
				catalogueLoading: false,
				sessionLoading: false,
				changes: ['file:///repo/resolved.ts'],
			},
		});
	});

	test('preserves unresolved catalogues only for same-scope Branch Changes', () => {
		const mainWorkspace = createWorkspace('/repo');
		const otherWorkspace = createWorkspace('/other');
		const cachedChange = upcastPartial<ISessionFileChange>({
			modifiedUri: URI.file('/repo/cached.ts'),
			insertions: 1,
			deletions: 0,
		});
		const branchChangeset = createChangeset([], {
			resource: URI.parse('changeset:/shared-branch'),
			changes: constObservable([cachedChange]),
		});
		const sessionChangeset = {
			...createChangeset([], {
				resource: URI.parse('changeset:/session'),
				changes: constObservable([cachedChange]),
			}),
			id: SESSION_CHANGES_CHANGESET_ID,
		};
		const uncommittedChangeset = {
			...createChangeset([], {
				resource: URI.parse('changeset:/main-uncommitted'),
				changes: constObservable([cachedChange]),
			}),
			id: UNCOMMITTED_CHANGES_CHANGESET_ID,
		};
		const mainChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/main' }),
			workspace: constObservable(mainWorkspace),
			changes: constObservable([]),
			changesets: constObservable([branchChangeset, uncommittedChangeset, sessionChangeset]),
		});
		const sameScopePeer = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/same-scope-peer' }),
			workspace: constObservable(mainWorkspace),
			changes: constObservable([]),
			changesets: constObservable(undefined),
		});
		const otherScopePeer = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/other-scope-peer' }),
			workspace: constObservable(otherWorkspace),
			changes: constObservable([]),
			changesets: constObservable(undefined),
		});
		const activeChat = observableValue<IChat>('test.activeChat', mainChat);
		const { service } = createHarness(createSession('a', {
			workspace: mainWorkspace,
			activeChat,
			mainChat: constObservable(mainChat),
			chats: constObservable([mainChat, sameScopePeer, otherScopePeer]),
		}));
		const snapshot = () => ({
			changeset: service.activeSessionChangesetObs.get()?.id,
			loading: service.activeSessionLoadingObs.get(),
			changes: service.activeSessionChangesObs.get().map(change => change.modifiedUri?.toString()),
		});

		service.setChangesetId(SESSION_CHANGES_CHANGESET_ID);
		activeChat.set(sameScopePeer, undefined);
		const sessionOwnedChanges = snapshot();
		activeChat.set(mainChat, undefined);
		service.setChangesetId(UNCOMMITTED_CHANGES_CHANGESET_ID);
		activeChat.set(sameScopePeer, undefined);
		const uncommittedChanges = snapshot();
		activeChat.set(mainChat, undefined);
		service.setChangesetId(BRANCH_CHANGES_CHANGESET_ID);
		activeChat.set(otherScopePeer, undefined);
		const differentWorkspace = snapshot();
		activeChat.set(mainChat, undefined);
		activeChat.set(sameScopePeer, undefined);
		const unselectedSameScope = snapshot();

		assert.deepStrictEqual({ sessionOwnedChanges, uncommittedChanges, differentWorkspace, unselectedSameScope }, {
			sessionOwnedChanges: {
				changeset: undefined,
				loading: true,
				changes: [],
			},
			uncommittedChanges: {
				changeset: undefined,
				loading: true,
				changes: [],
			},
			differentWorkspace: {
				changeset: undefined,
				loading: true,
				changes: [],
			},
			unselectedSameScope: {
				changeset: undefined,
				loading: true,
				changes: [],
			},
		});
	});

	test('shows projected session changes when the main chat is the only chat', () => {
		const branchChangeset = { ...createChangeset([]), id: 'branch' };
		const uncommittedChangeset = { ...createChangeset([]), id: UNCOMMITTED_CHANGES_CHANGESET_ID };
		const sessionChangeset = { ...createChangeset([], { resource: URI.parse('changeset:/session') }), id: SESSION_CHANGES_CHANGESET_ID };
		const lastTurnChangeset = { ...createChangeset([]), id: TURN_CHANGES_CHANGESET_ID };
		const { service } = createHarness(createSession('a', {
			changesets: [branchChangeset, uncommittedChangeset, sessionChangeset, lastTurnChangeset],
		}));

		assert.deepStrictEqual(
			service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id),
			['branch', UNCOMMITTED_CHANGES_CHANGESET_ID, SESSION_CHANGES_CHANGESET_ID, TURN_CHANGES_CHANGESET_ID],
		);
	});

	test('keeps projected session changes for multi-folder sessions', () => {
		const branchChangeset = { ...createChangeset([]), id: BRANCH_CHANGES_CHANGESET_ID };
		const sessionChangeset = { ...createChangeset([], { resource: URI.parse('changeset:/session') }), id: SESSION_CHANGES_CHANGESET_ID };
		const turnChangeset = { ...createChangeset([]), id: TURN_CHANGES_CHANGESET_ID };
		const chatWorkspace = createWorkspace('/repo-a');
		const multiFolderWorkspace = upcastPartial<ISessionWorkspace>({
			folders: [
				...chatWorkspace.folders,
				...createWorkspace('/repo-b').folders,
			],
		});
		const chat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/multi-folder' }),
			workspace: constObservable(chatWorkspace),
			changes: constObservable([]),
			changesets: constObservable([branchChangeset, sessionChangeset, turnChangeset]),
		});
		const { service } = createHarness(createSession('multi-folder', {
			workspace: multiFolderWorkspace,
			activeChat: constObservable(chat),
			mainChat: constObservable(chat),
			chats: constObservable([chat]),
		}));

		assert.deepStrictEqual(
			service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id),
			[BRANCH_CHANGES_CHANGESET_ID, SESSION_CHANGES_CHANGESET_ID, TURN_CHANGES_CHANGESET_ID],
		);
	});

	test('waits while the active chat has not published changesets', () => {
		const activeChat = upcastPartial<IChat>({
			resource: URI.from({ scheme: 'test-chat', path: '/active' }),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: constObservable(undefined),
		});
		const { service } = createHarness(createSession('a', {
			activeChat: constObservable(activeChat),
		}));

		assert.deepStrictEqual({
			changesets: service.activeSessionChangesetsObs.get(),
			loading: service.activeSessionChangesetsLoadingObs.get(),
		}, {
			changesets: undefined,
			loading: true,
		});
	});

	test('keeps the changeset loading while the next session catalogue is unpublished', () => {
		const cachedChange = upcastPartial<ISessionFileChange>({
			modifiedUri: URI.file('/repo/cached.ts'),
		});
		const firstChangeset = createChangeset([], {
			changes: constObservable([cachedChange]),
		});
		const pendingChangesets = observableValue<readonly ISessionChangeset[] | undefined>('test.pendingChangesets', undefined);
		const nextChat = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/next'),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: pendingChangesets,
		});
		const nextSession = createSession('next', {
			activeChat: constObservable(nextChat),
			mainChat: constObservable(nextChat),
			chats: constObservable([nextChat]),
		});
		const { activeSession, service } = createHarness(createSession('first', { changesets: [firstChangeset] }));
		const snapshot = () => ({
			loading: service.activeSessionChangesetLoadingObs.get(),
			changes: service.activeSessionChangesObs.get().map(change => change.modifiedUri?.toString()),
		});

		const beforeSwitch = snapshot();
		activeSession.set(nextSession, undefined);
		const unpublished = snapshot();
		pendingChangesets.set([], undefined);
		const authoritativeEmpty = snapshot();

		assert.deepStrictEqual({ beforeSwitch, unpublished, authoritativeEmpty }, {
			beforeSwitch: { loading: false, changes: ['file:///repo/cached.ts'] },
			unpublished: { loading: true, changes: [] },
			authoritativeEmpty: { loading: false, changes: [] },
		});
	});

	test('retains picker data until the next session publishes its catalogue', () => {
		const branchChangeset = createChangeset([]);
		const selectedChangeset = { ...createChangeset([]), id: 'selected', label: 'Selected Changes', isDefault: constObservable(false) };
		const nextChangeset = { ...createChangeset([]), id: 'next', label: 'Next Changes' };
		const pendingChangesets = observableValue<readonly ISessionChangeset[] | undefined>('test.pendingChangesets', undefined);
		const loading = observableValue('test.loading', true);
		const nextChat = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/next'),
			workspace: constObservable(undefined),
			changes: constObservable([]),
			changesets: pendingChangesets,
		});
		const nextSession = createSession('next', {
			activeChat: constObservable(nextChat),
			mainChat: constObservable(nextChat),
			chats: constObservable([nextChat]),
			loading,
		});
		const firstSession = createSession('first', {
			workspace: createWorkspace('/repo'),
			changesets: [branchChangeset, selectedChangeset],
		});
		const { activeSession, service } = createHarness(firstSession);
		service.setChangesetId(selectedChangeset.id);
		const pickerState = () => ({
			changesets: service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id),
			catalogueLoading: service.activeSessionChangesetsLoadingObs.get(),
			selected: service.activeSessionChangesetObs.get()?.id,
		});

		const beforeSwitch = pickerState();
		activeSession.set(nextSession, undefined);
		const unpublished = pickerState();
		pendingChangesets.set([], undefined);
		const emptyWhileLoading = pickerState();
		pendingChangesets.set([nextChangeset], undefined);
		const publishedWhileLoading = pickerState();
		loading.set(false, undefined);
		const published = pickerState();
		pendingChangesets.set([], undefined);
		const authoritativeEmpty = pickerState();
		activeSession.set(firstSession, undefined);
		const restored = pickerState();
		activeSession.set(undefined, undefined);
		const noSession = pickerState();

		assert.deepStrictEqual({ beforeSwitch, unpublished, emptyWhileLoading, publishedWhileLoading, published, authoritativeEmpty, restored, noSession }, {
			beforeSwitch: { changesets: ['branch', 'selected'], catalogueLoading: false, selected: 'selected' },
			unpublished: { changesets: ['branch', 'selected'], catalogueLoading: true, selected: undefined },
			emptyWhileLoading: { changesets: [], catalogueLoading: false, selected: undefined },
			publishedWhileLoading: { changesets: ['next'], catalogueLoading: false, selected: 'next' },
			published: { changesets: ['next'], catalogueLoading: false, selected: 'next' },
			authoritativeEmpty: { changesets: [], catalogueLoading: false, selected: undefined },
			restored: { changesets: ['branch', 'selected'], catalogueLoading: false, selected: 'selected' },
			noSession: { changesets: undefined, catalogueLoading: true, selected: undefined },
		});
	});

	test('reads the recorded base branch of the chat it switched to while that chat\'s catalogue loads', () => {
		const nextChat = upcastPartial<IChat>({
			resource: URI.parse('test-chat:/next'),
			workspace: constObservable(createWorkspace('/next', 'origin/release')),
			changes: constObservable([]),
			changesets: constObservable<readonly ISessionChangeset[] | undefined>(undefined),
		});
		const nextSession = createSession('next', {
			activeChat: constObservable(nextChat),
			mainChat: constObservable(nextChat),
			chats: constObservable([nextChat]),
		});
		const { activeSession, service } = createHarness(createSession('first', { workspace: createWorkspace('/repo', 'origin/main'), changesets: [createChangeset([])] }));
		const snapshot = () => ({
			baseBranch: service.activeSessionBaseBranchRefObs.get(),
			catalogueLoading: service.activeSessionChangesetsLoadingObs.get(),
			changesets: service.activeSessionChangesetsObs.get()?.map(changeset => changeset.id),
		});

		const beforeSwitch = snapshot();
		activeSession.set(nextSession, undefined);
		const loadingCatalogue = snapshot();

		assert.deepStrictEqual({ beforeSwitch, loadingCatalogue }, {
			beforeSwitch: { baseBranch: 'origin/main', catalogueLoading: false, changesets: ['branch'] },
			loadingCatalogue: { baseBranch: 'origin/release', catalogueLoading: true, changesets: ['branch'] },
		});
	});

	test('labels Branch Changes with the base branch ref a host reports, and plainly when the host omits it', () => {
		const options = { providerLabel: undefined, fallbackIcon: Codicon.folder, requiresWorkspaceTrust: true, description: undefined, branchProtectionPatterns: [], group: undefined };
		const createHostSession = (id: string, git: Record<string, unknown>) => createSession(id, {
			workspace: buildAgentHostSessionWorkspace(undefined, [URI.file(`/${id}`)], options, constObservable(undefined), readSessionGitState({ [SESSION_META_GIT_KEY]: git })),
			changesets: [createChangeset([])],
		});
		const omitted = createHostSession('omitted', { branchName: 'feature', baseBranchName: 'main' });
		const reported = createHostSession('reported', { branchName: 'feature', baseBranchName: 'main', baseBranchRef: 'refs/remotes/origin/main' });
		const { activeSession, service } = createHarness(omitted);
		const label = createChangesPickerLabelObservable({}, getActiveSessionChanges(service));
		const snapshot = () => ({ baseBranchRef: service.activeSessionBaseBranchRefObs.get(), label: label.get()?.label });

		const withoutRef = snapshot();
		activeSession.set(reported, undefined);
		const withRef = snapshot();

		assert.deepStrictEqual({ withoutRef, withRef }, {
			withoutRef: { baseBranchRef: undefined, label: 'Branch Changes' },
			withRef: { baseBranchRef: 'refs/remotes/origin/main', label: 'Branch Changes → origin/main' },
		});
	});

	test('hides checkout from generic changeset operations', () => {
		const changeset = createChangeset([
			{
				id: AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID,
				label: 'Checkout',
				scopes: [SessionChangesetOperationScope.Changeset],
				status: SessionChangesetOperationStatus.Idle,
			},
			{
				id: 'create-pr',
				label: 'Create PR',
				scopes: [SessionChangesetOperationScope.Changeset],
				status: SessionChangesetOperationStatus.Idle,
			},
		]);
		const { service } = createHarness(createSession('draft', { changesets: [changeset] }));

		assert.deepStrictEqual(service.activeSessionChangesetOperationsObs.get().map(operation => operation.id), ['create-pr']);
	});

	test('shows the Agent Host merge operation only when the base branch is known to be unprotected', () => {
		const operations: readonly ISessionChangesetOperation[] = [
			{
				id: 'merge',
				label: 'Merge Changes',
				scopes: [SessionChangesetOperationScope.Changeset],
				status: SessionChangesetOperationStatus.Idle,
			},
			{
				id: 'create-pr',
				label: 'Create PR',
				scopes: [SessionChangesetOperationScope.Changeset],
				status: SessionChangesetOperationStatus.Idle,
			},
		];
		const changeset = createChangeset(operations);
		const unprotected = createSession('unprotected', { changesets: [changeset], baseBranchProtected: false });
		const protectedSession = createSession('protected', { changesets: [changeset], baseBranchProtected: true });
		const unknown = createSession('unknown', { changesets: [changeset] });
		const { activeSession, service } = createHarness(protectedSession);

		const visibleOperations = [service.activeSessionChangesetOperationsObs.get().map(operation => operation.id)];
		activeSession.set(unknown, undefined);
		visibleOperations.push(service.activeSessionChangesetOperationsObs.get().map(operation => operation.id));
		activeSession.set(unprotected, undefined);
		visibleOperations.push(service.activeSessionChangesetOperationsObs.get().map(operation => operation.id));

		assert.deepStrictEqual(visibleOperations, [
			['create-pr'],
			['create-pr'],
			['merge', 'create-pr'],
		]);
	});

	suite('repositories', () => {
		const api = URI.file('/work/api');
		const web = URI.file('/work/web');
		const docs = URI.file('/work/docs');
		const lib = URI.file('/work/api/packages/lib');

		function gitRepository(uri: URI, branchName: string): ISessionGitRepository {
			return { uri, workTreeUri: undefined, baseBranchName: 'main', branchName, isRepository: constObservable(true), gitHubInfo: constObservable<IGitHubInfo | undefined>(undefined) };
		}

		function folder(uri: URI, repository?: ISessionGitRepository): ISessionFolder {
			return { root: uri, workingDirectory: uri, name: uri.path.split('/').pop()!, description: undefined, gitRepository: repository };
		}

		function repositoriesOf(folders: ISessionFolder[], repositories?: ISessionRepository[], changesets?: readonly ISessionChangeset[]) {
			const workspace: ISessionWorkspace = { uri: folders[0].workingDirectory, label: 'api', icon: Codicon.folder, folders, repositories, requiresWorkspaceTrust: true, isVirtualWorkspace: false };
			const { service } = createHarness(createSession('repositories', { workspace, changesets }));
			return { service, repositories: service.activeSessionRepositoriesObs.get() };
		}

		const resourceOf = (change: ISessionFileChange) => (change as { modifiedUri: URI }).modifiedUri;
		const change = (path: string, scheme?: string, authority?: string): ISessionFileChange => ({ modifiedUri: scheme ? URI.file(path).with({ scheme, authority }) : URI.file(path), insertions: 1, deletions: 0 });

		test('lists each folder\'s repository, then those found in it, and a folder in none; not for one repository', () => {
			const { repositories } = repositoriesOf(
				[folder(api, gitRepository(api, 'feature/api')), folder(web, gitRepository(web, 'feature/web')), folder(docs)],
				[
					{ root: api, folder: api, kind: SessionRepositoryKind.Folder },
					{ root: lib, folder: api, kind: SessionRepositoryKind.Nested, gitRepository: gitRepository(lib, 'lib-branch') },
					{ root: web, folder: web, kind: SessionRepositoryKind.Folder },
				],
			);
			assert.deepStrictEqual({
				repositories: repositories.map(repository => ({ root: repository.root.path, name: repository.name, description: repository.description, kind: repository.kind, branch: repository.gitRepository?.branchName })),
				single: repositoriesOf([folder(api, gitRepository(api, 'main'))]).repositories,
			}, {
				repositories: [
					{ root: '/work/api', name: 'api', description: undefined, kind: SessionRepositoryKind.Folder, branch: 'feature/api' },
					{ root: '/work/api/packages/lib', name: 'lib', description: 'packages/lib', kind: SessionRepositoryKind.Nested, branch: 'lib-branch' },
					{ root: '/work/web', name: 'web', description: undefined, kind: SessionRepositoryKind.Folder, branch: 'feature/web' },
					{ root: '/work/docs', name: 'docs', description: undefined, kind: undefined, branch: undefined },
				],
				single: [],
			});
		});

		test('groups changes by the deepest repository, failed repositories in place and other changes last', () => {
			const { service, repositories } = repositoriesOf(
				[folder(api, gitRepository(api, 'a')), folder(web, gitRepository(web, 'w')), folder(docs)],
				[
					{ root: api, folder: api, kind: SessionRepositoryKind.Folder },
					{ root: lib, folder: api, kind: SessionRepositoryKind.Nested },
					{ root: web, folder: web, kind: SessionRepositoryKind.Folder },
				],
			);
			const changes = [change('/work/api/packages/lib/index.ts'), change('/work/api/src/a.ts'), change('/elsewhere/x.ts'), change('/work/api/README.md')];
			// The host reports a folder's own repository by the folder, and one found in it by its root
			const failures = [{ workingDirectory: web, message: 'Not loaded' }];
			const groups = service.groupByRepository(changes, resourceOf, repositories, failures);
			assert.deepStrictEqual({
				groups: groups.map(group => ({ repository: group.repository?.name, items: group.items.map(item => resourceOf(item).path), failure: group.failure?.message })),
				nestedByFolder: service.findRepositoryFailure(repositories[1], [{ workingDirectory: api, message: 'Folder' }])?.message,
			}, {
				groups: [
					{ repository: 'api', items: ['/work/api/src/a.ts', '/work/api/README.md'], failure: undefined },
					{ repository: 'lib', items: ['/work/api/packages/lib/index.ts'], failure: undefined },
					{ repository: 'web', items: [], failure: 'Not loaded' },
					{ repository: undefined, items: ['/elsewhere/x.ts'], failure: undefined },
				],
				// A failure of its folder is not a failure of a repository found in it
				nestedByFolder: undefined,
			});
		});

		/**
		 * A session whose chats each work in their own folders: api, web with docs (in no repository), web's packages/ui
		 * (a repository recorded for web) and a folder of another host at api's path. Like the host's chat workspaces, each
		 * chat keeps all the session's repository records.
		 */
		function createChatsSession(sessionChangesetOf: (chat: string) => ISessionChangeset) {
			const uncApi = URI.from({ scheme: Schemas.file, authority: 'server', path: '/work/api' });
			const ui = URI.file('/work/web/packages/ui');
			const repositories: ISessionRepository[] = [
				{ root: api, folder: api, kind: SessionRepositoryKind.Folder },
				{ root: web, folder: web, kind: SessionRepositoryKind.Folder },
				{ root: ui, folder: web, kind: SessionRepositoryKind.Nested },
				{ root: uncApi, folder: uncApi, kind: SessionRepositoryKind.Folder },
			];
			const workspaceOf = (folders: ISessionFolder[]): ISessionWorkspace => ({ uri: folders[0].workingDirectory, label: folders[0].name, icon: Codicon.folder, folders, repositories, requiresWorkspaceTrust: true, isVirtualWorkspace: false });
			const chatIn = (id: string, folders: ISessionFolder[]) => upcastPartial<IChat>({
				resource: URI.from({ scheme: 'test-chat', path: `/${id}` }),
				changes: constObservable([]),
				changesets: constObservable([sessionChangesetOf(id)]),
				workspace: constObservable(workspaceOf(folders)),
			});
			const apiChat = chatIn('api', [folder(api, gitRepository(api, 'a'))]);
			const multiFolderChat = chatIn('multi', [folder(web, gitRepository(web, 'w')), folder(docs)]);
			const uncChat = chatIn('unc', [folder(uncApi, gitRepository(uncApi, 'u'))]);
			const uiChat = chatIn('ui', [folder(ui, gitRepository(ui, 'ui'))]);
			const activeChat = observableValue<IChat>('test.activeChat', apiChat);
			const session = createSession('chats', {
				workspace: workspaceOf([folder(api, gitRepository(api, 'a')), folder(web, gitRepository(web, 'w')), folder(docs), folder(ui, gitRepository(ui, 'ui')), folder(uncApi, gitRepository(uncApi, 'u'))]),
				activeChat,
				mainChat: constObservable(apiChat),
				chats: constObservable([apiChat, multiFolderChat, uiChat, uncChat]),
			});
			const { service } = createHarness(session);
			const summarizeActive = () => ({
				repositories: service.activeSessionRepositoriesObs.get().map(repository => repository.name),
				changes: service.activeSessionChangesObs.get().map(change => resourceOf(change).toString()),
				loading: service.activeSessionChangesetLoadingObs.get(),
				selected: service.activeSessionRepositoryObs.get()?.name,
			});
			return { service, session, activeChat, apiChat, multiFolderChat, uiChat, uncChat, summarizeActive };
		}
		const sessionChanges = [
			change('/work/api/a.ts'), change('/work/web/w.ts'), change('/work/web/packages/ui/u.ts'), change('/work/docs/d.md'), change('/elsewhere/x.ts'),
			upcastPartial<ISessionFileChange>({ modifiedUri: URI.from({ scheme: Schemas.file, authority: 'server', path: '/work/api/z.ts' }), insertions: 1, deletions: 0 }),
		];
		const sessionChangesetWith = (options: Parameters<typeof createChangeset>[1]) => upcastPartial<ISessionChangeset>({ ...createChangeset([], { resource: URI.parse('changeset:/session'), ...options }), id: SESSION_CHANGES_CHANGESET_ID, label: 'Session Changes' });

		test('scopes the Session Changes of a chat to its own folders, not those of the other chats of the session', () => {
			const resolved = sessionChangesetWith({ changes: constObservable(sessionChanges) });
			const { service, session, activeChat, multiFolderChat, uiChat, uncChat, summarizeActive } = createChatsSession(() => resolved);

			const ofSingleFolderChat = summarizeActive();
			activeChat.set(multiFolderChat, undefined);
			// A folder in no repository is never picked, not even when chosen before
			service.setRepository(docs, session, multiFolderChat);
			const ofMultiFolderChat = summarizeActive();
			activeChat.set(uiChat, undefined);
			const ofNestedFolderChat = summarizeActive();
			activeChat.set(uncChat, undefined);
			const ofOtherHostChat = summarizeActive();

			assert.deepStrictEqual({ ofSingleFolderChat, ofMultiFolderChat, ofNestedFolderChat, ofOtherHostChat }, {
				ofSingleFolderChat: { repositories: [], changes: ['file:///work/api/a.ts', 'file:///elsewhere/x.ts'], loading: false, selected: undefined },
				ofMultiFolderChat: { repositories: ['web', 'ui', 'docs'], changes: ['file:///work/web/w.ts', 'file:///work/docs/d.md', 'file:///elsewhere/x.ts'], loading: false, selected: undefined },
				ofNestedFolderChat: { repositories: [], changes: ['file:///work/web/packages/ui/u.ts', 'file:///elsewhere/x.ts'], loading: false, selected: undefined },
				ofOtherHostChat: { repositories: [], changes: ['file:///elsewhere/x.ts', 'file://server/work/api/z.ts'], loading: false, selected: undefined },
			});
		});

		test('scopes the Session Changes kept while another chat\'s Session Changes load to that chat\'s folders', () => {
			// Each chat has its own Session Changes for the one of the session; the api chat's are resolved, the others' load
			const { activeChat, multiFolderChat, apiChat, summarizeActive } = createChatsSession(chat => chat === 'api'
				? sessionChangesetWith({ changes: constObservable(sessionChanges) })
				: sessionChangesetWith({ isLoadingChanges: constObservable(true), changes: constObservable([]) }));

			const ofApiChat = summarizeActive();
			activeChat.set(multiFolderChat, undefined);
			const ofLoadingMultiFolderChat = summarizeActive();
			activeChat.set(apiChat, undefined);
			const backInApiChat = summarizeActive();

			assert.deepStrictEqual({ ofApiChat, ofLoadingMultiFolderChat, backInApiChat }, {
				ofApiChat: { repositories: [], changes: ['file:///work/api/a.ts', 'file:///elsewhere/x.ts'], loading: false, selected: undefined },
				ofLoadingMultiFolderChat: { repositories: ['web', 'ui', 'docs'], changes: ['file:///work/web/w.ts', 'file:///work/docs/d.md', 'file:///elsewhere/x.ts'], loading: false, selected: undefined },
				backInApiChat: { repositories: [], changes: ['file:///work/api/a.ts', 'file:///elsewhere/x.ts'], loading: false, selected: undefined },
			});
		});

		test('notices a folder stop being a repository without the workspace changing', () => {
			const isRepository = observableValue('test.isRepository', true);
			const { service } = repositoriesOf([folder(api, { ...gitRepository(api, 'a'), isRepository }), folder(web, gitRepository(web, 'w'))]);
			const kinds: (SessionRepositoryKind | undefined)[][] = [];
			disposables.add(autorun(reader => { kinds.push(service.activeSessionRepositoriesObs.read(reader).map(repository => repository.kind)); }));
			isRepository.set(false, undefined);
			assert.deepStrictEqual(kinds, [
				[SessionRepositoryKind.Folder, SessionRepositoryKind.Folder],
				[undefined, SessionRepositoryKind.Folder],
			]);
		});

		test('matches the changes of a remote host to its repositories, and not the same path on another host', () => {
			const remote = (uri: URI) => uri.with({ scheme: 'vscode-agent-host', authority: 'remote' });
			const { service, repositories } = repositoriesOf([folder(remote(api), gitRepository(remote(api), 'a')), folder(remote(web), gitRepository(remote(web), 'w'))]);
			const remoteChange = change('/work/web/index.ts', 'vscode-agent-host', 'remote');
			const otherHostChange = change('/work/web/other.ts', 'vscode-agent-host', 'other');
			const groups = service.groupByRepository([remoteChange, otherHostChange, change('/work/web/local.ts')], resourceOf, repositories);
			assert.deepStrictEqual(groups.map(group => ({ repository: group.repository?.name, items: group.items.map(item => resourceOf(item).toString()) })), [
				{ repository: 'web', items: [resourceOf(remoteChange).toString()] },
				{ repository: undefined, items: [resourceOf(otherHostChange).toString(), URI.file('/work/web/local.ts').toString()] },
			]);
		});

		const summarize = (repositories: readonly IChangesRepository[]) => repositories.map(repository => ({ root: repository.root.toString(), name: repository.name, description: repository.description, folders: repository.folders.map(folder => folder.toString()) }));

		test('lists a repository several folders are in once, with all of them, named by its root when it is above them', () => {
			const mono = URI.file('/work/mono');
			const [monoA, monoB] = [URI.file('/work/mono/a'), URI.file('/work/mono/b')];
			const apiSub = URI.file('/work/api/sub');
			// The host lists a repository once, under the first of its folders, as withSessionFolderState reads its records (see agentHostSessionFolders.test.ts)
			const foldersOfOneRepository = repositoriesOf(
				[folder(monoA, gitRepository(monoA, 'm')), folder(monoB, gitRepository(monoB, 'm')), folder(web, gitRepository(web, 'w'))],
				[{ root: mono, folder: monoA, kind: SessionRepositoryKind.Folder }, { root: web, folder: web, kind: SessionRepositoryKind.Folder }],
			);
			const folderAndSubfolder = repositoriesOf(
				[folder(api, gitRepository(api, 'a')), folder(apiSub, gitRepository(apiSub, 'a')), folder(web, gitRepository(web, 'w'))],
				[{ root: api, folder: api, kind: SessionRepositoryKind.Folder }, { root: web, folder: web, kind: SessionRepositoryKind.Folder }],
			);
			const groups = folderAndSubfolder.service.groupByRepository([change('/work/api/sub/x.ts'), change('/work/api/y.ts')], resourceOf, folderAndSubfolder.repositories);
			assert.deepStrictEqual({
				foldersOfOneRepository: summarize(foldersOfOneRepository.repositories),
				failureOfSecondFolder: foldersOfOneRepository.service.findRepositoryFailure(foldersOfOneRepository.repositories[0], [{ workingDirectory: monoB, message: 'Not loaded' }])?.message,
				folderAndSubfolder: summarize(folderAndSubfolder.repositories),
				groups: groups.map(group => ({ repository: group.repository?.name, items: group.items.map(item => resourceOf(item).path) })),
				// Folders of one repository only are not grouped
				oneRepository: repositoriesOf([folder(api, gitRepository(api, 'a')), folder(apiSub, gitRepository(apiSub, 'a'))], [{ root: api, folder: api, kind: SessionRepositoryKind.Folder }]).repositories,
			}, {
				foldersOfOneRepository: [
					{ root: mono.toString(), name: 'mono', description: undefined, folders: [monoA.toString(), monoB.toString()] },
					{ root: web.toString(), name: 'web', description: undefined, folders: [web.toString()] },
				],
				failureOfSecondFolder: 'Not loaded',
				folderAndSubfolder: [
					{ root: api.toString(), name: 'api', description: undefined, folders: [api.toString(), apiSub.toString()] },
					{ root: web.toString(), name: 'web', description: undefined, folders: [web.toString()] },
				],
				groups: [{ repository: 'api', items: ['/work/api/sub/x.ts', '/work/api/y.ts'] }],
				oneRepository: [],
			});
		});

		test('lists a repository once for a chat of some of the session\'s folders, also when the folder it is recorded under is not one of them', () => {
			const mono = URI.file('/work/mono');
			const [monoA, monoB, monoC] = [URI.file('/work/mono/a'), URI.file('/work/mono/b'), URI.file('/work/mono/c')];
			// The chat's workspace has its own folders and all the session's repository records
			const { service, repositories } = repositoriesOf(
				[folder(monoB, gitRepository(monoB, 'm')), folder(monoC, gitRepository(monoC, 'm')), folder(web, gitRepository(web, 'w'))],
				[{ root: mono, folder: monoA, kind: SessionRepositoryKind.Folder }, { root: web, folder: web, kind: SessionRepositoryKind.Folder }],
			);
			assert.deepStrictEqual({
				repositories: summarize(repositories),
				branch: repositories[0]?.gitRepository?.branchName,
				groups: service.groupByRepository([change('/work/mono/b/x.ts'), change('/work/mono/c/y.ts')], resourceOf, repositories).map(group => group.repository?.name),
			}, {
				repositories: [
					{ root: mono.toString(), name: 'mono', description: undefined, folders: [monoB.toString(), monoC.toString()] },
					{ root: web.toString(), name: 'web', description: undefined, folders: [web.toString()] },
				],
				branch: 'm',
				groups: ['mono'],
			});
		});

		test('lists the one repository of several folders while one of them failed, to show why, without making it pickable; not one of one folder', () => {
			const mono = URI.file('/work/mono');
			const [monoA, monoB] = [URI.file('/work/mono/a'), URI.file('/work/mono/b')];
			const failures = observableValue<readonly ISessionChangesetFolderFailure[]>('test.failures', []);
			const changeset = createChangeset([], { folderFailures: failures });
			const listed = (folders: URI[]) => {
				const workspace: ISessionWorkspace = { uri: folders[0], label: 'mono', icon: Codicon.folder, folders: folders.map(uri => folder(uri, gitRepository(uri, 'm'))), repositories: [{ root: mono, folder: folders[0], kind: SessionRepositoryKind.Folder }], requiresWorkspaceTrust: true, isVirtualWorkspace: false };
				const session = createSession('failures', { workspace, changesets: [changeset] });
				return createHarness({ ...session, getRepositoryChangeset: () => createChangeset([]) });
			};
			const shared = listed([monoA, monoB]);
			const single = listed([monoA]);
			// A repository picked before stays unpicked: none can be picked
			shared.service.setRepository(mono);
			const snapshot = () => ({
				shared: shared.service.activeSessionRepositoriesObs.get().map(repository => repository.name),
				pickable: shared.contextKeyService.getContextKeyValue(ChangesHasRepositoriesContext.key),
				picked: shared.service.activeSessionRepositoryObs.get()?.name,
				chatOperations: shared.service.activeSessionOperationsChangesetObs.get() === changeset,
				single: single.service.activeSessionRepositoriesObs.get().map(repository => repository.name),
			});
			const before = snapshot();
			failures.set([{ workingDirectory: monoB, message: 'Not loaded' }, { workingDirectory: monoA, message: 'Not loaded' }], undefined);
			const failed = snapshot();
			failures.set([], undefined);
			const recovered = snapshot();
			assert.deepStrictEqual({ before, failed, recovered }, {
				before: { shared: [], pickable: false, picked: undefined, chatOperations: true, single: [] },
				failed: { shared: ['mono'], pickable: false, picked: undefined, chatOperations: true, single: [] },
				recovered: { shared: [], pickable: false, picked: undefined, chatOperations: true, single: [] },
			});
		});

		test('finds the one repository all of several folders are in, to label their changes, and none for several repositories or one folder', () => {
			const mono = URI.file('/work/mono');
			const [monoA, monoB] = [URI.file('/work/mono/a'), URI.file('/work/mono/b')];
			const rootOf = (folders: URI[], records: ISessionRepository[]) => {
				const { service } = repositoriesOf(folders.map(uri => folder(uri, gitRepository(uri, 'm'))), records);
				return service.getSharedRepositoryRoot({ uri: folders[0], label: 'mono', icon: Codicon.folder, folders: folders.map(uri => folder(uri, gitRepository(uri, 'm'))), repositories: records, requiresWorkspaceTrust: true, isVirtualWorkspace: false })?.path;
			};
			assert.deepStrictEqual({
				// The host lists mono once, under its first folder
				shared: rootOf([monoA, monoB], [{ root: mono, folder: monoA, kind: SessionRepositoryKind.Folder }]),
				several: rootOf([monoA, web], [{ root: mono, folder: monoA, kind: SessionRepositoryKind.Folder }, { root: web, folder: web, kind: SessionRepositoryKind.Folder }]),
				oneFolder: rootOf([monoA], [{ root: mono, folder: monoA, kind: SessionRepositoryKind.Folder }]),
				withoutRecords: rootOf([monoA, monoB], []),
			}, { shared: '/work/mono', several: undefined, oneFolder: undefined, withoutRecords: undefined });
		});

		test('shows the failure of a folder that joined a repository found in another folder, not that of the folder it was found in', () => {
			const work = URI.file('/work');
			const mono = URI.file('/work/mono');
			const monoLib = URI.file('/work/mono/lib');
			const { service, repositories } = repositoriesOf(
				[folder(work), folder(monoLib, gitRepository(monoLib, 'm')), folder(web, gitRepository(web, 'w'))],
				// The host lists mono once, under the folder it was found in; lib is in it without a record of its own
				[{ root: mono, folder: work, kind: SessionRepositoryKind.Nested }, { root: web, folder: web, kind: SessionRepositoryKind.Folder }],
			);
			const monoRepository = repositories.find(repository => repository.name === 'mono')!;
			assert.deepStrictEqual({
				folders: monoRepository.folders.map(uri => uri.path),
				ofJoinedFolder: service.findRepositoryFailure(monoRepository, [{ workingDirectory: monoLib, message: 'Not loaded' }])?.message,
				ofFolderItWasFoundIn: service.findRepositoryFailure(monoRepository, [{ workingDirectory: work, message: 'Folder' }])?.message,
			}, {
				folders: ['/work', '/work/mono/lib'],
				ofJoinedFolder: 'Not loaded',
				ofFolderItWasFoundIn: undefined,
			});
		});

		test('compares a folder with a repository root by the case rules of its file system', () => {
			const remote = (uri: URI) => uri.with({ scheme: 'vscode-agent-host', authority: 'remote' });
			const [upper, lowerSub] = [URI.file('/work/Mono'), URI.file('/work/mono/sub')];
			const of = (map: (uri: URI) => URI) => summarize(repositoriesOf(
				[folder(map(upper), gitRepository(map(upper), 'm')), folder(map(lowerSub), gitRepository(map(lowerSub), 'm')), folder(map(web), gitRepository(map(web), 'w'))],
				[{ root: map(upper), folder: map(upper), kind: SessionRepositoryKind.Folder }, { root: map(web), folder: map(web), kind: SessionRepositoryKind.Folder }],
			).repositories).map(repository => repository.name);
			assert.deepStrictEqual({ local: of(uri => uri), remote: of(remote) }, {
				// Local paths ignore case: the subfolder is in the repository
				local: ['Mono', 'web'],
				// An agent host's paths do not: it is another folder
				remote: ['Mono', 'sub', 'web'],
			});
		});

		test('groups and selects the repositories of an agent host by the case of their paths', () => {
			const remote = (path: string) => URI.file(path).with({ scheme: 'vscode-agent-host', authority: 'remote' });
			const [upper, lower] = [remote('/work/Mono'), remote('/work/mono')];
			const { service, repositories } = repositoriesOf(
				[folder(upper, gitRepository(upper, 'u')), folder(lower, gitRepository(lower, 'l'))],
				[{ root: upper, folder: upper, kind: SessionRepositoryKind.Folder }, { root: lower, folder: lower, kind: SessionRepositoryKind.Folder }],
			);
			const lowerChange = change('/work/mono/x.ts', 'vscode-agent-host', 'remote');
			service.setRepository(lower);
			assert.deepStrictEqual({
				groups: service.groupByRepository([lowerChange], resourceOf, repositories).map(group => group.repository?.name),
				selected: service.activeSessionRepositoryObs.get()?.name,
				failure: service.findRepositoryFailure(repositories[0], [{ workingDirectory: lower, message: 'Not loaded' }])?.message,
			}, {
				groups: ['mono'],
				selected: 'mono',
				failure: undefined,
			});
		});

		test('shows the Branch Changes of the repository of the default folder when none is picked, the deepest that contains it, else the first', () => {
			const mono = URI.file('/work/mono');
			const monoA = URI.file('/work/mono/a');
			const selectedOf = (folders: ISessionFolder[], records?: ISessionRepository[]) => repositoriesOf(folders, records, [createChangeset([])]).service.activeSessionRepositoryObs.get()?.name;
			assert.deepStrictEqual({
				ownRepository: selectedOf([folder(web, gitRepository(web, 'w')), folder(api, gitRepository(api, 'a'))]),
				// lib is listed first, but is found in the default folder rather than containing it
				besideNestedRepository: selectedOf(
					[folder(api, gitRepository(api, 'a')), folder(web, gitRepository(web, 'w'))],
					[{ root: lib, folder: api, kind: SessionRepositoryKind.Nested }, { root: api, folder: api, kind: SessionRepositoryKind.Folder }, { root: web, folder: web, kind: SessionRepositoryKind.Folder }],
				),
				repositoryAboveFolder: selectedOf(
					[folder(monoA, gitRepository(monoA, 'm')), folder(web, gitRepository(web, 'w'))],
					[{ root: mono, folder: monoA, kind: SessionRepositoryKind.Folder }, { root: web, folder: web, kind: SessionRepositoryKind.Folder }],
				),
				folderInNoRepository: selectedOf([folder(docs), folder(web, gitRepository(web, 'w')), folder(api, gitRepository(api, 'a'))]),
			}, {
				ownRepository: 'web',
				besideNestedRepository: 'api',
				repositoryAboveFolder: 'mono',
				folderInNoRepository: 'web',
			});
		});

		test('keeps a picked repository between Branch and Uncommitted Changes, else shows all repositories, or their default one, again when another changeset is selected or the picked one is gone', () => {
			const changesetOf = (id: string) => upcastPartial<ISessionChangeset>({ ...createChangeset([]), id, label: id, isDefault: constObservable(id === SESSION_CHANGES_CHANGESET_ID) });
			const workspaceOf = (folders: ISessionFolder[]): ISessionWorkspace => ({ uri: folders[0].workingDirectory, label: folders[0].name, icon: Codicon.folder, folders, requiresWorkspaceTrust: true, isVirtualWorkspace: false });
			const workspace = observableValue<ISessionWorkspace>('test.workspace', workspaceOf([folder(web, gitRepository(web, 'w')), folder(api, gitRepository(api, 'a')), folder(docs, gitRepository(docs, 'd'))]));
			const changesets = [SESSION_CHANGES_CHANGESET_ID, BRANCH_CHANGES_CHANGESET_ID, UNCOMMITTED_CHANGES_CHANGESET_ID].map(changesetOf);
			const chat = upcastPartial<IChat>({ resource: URI.from({ scheme: 'test-chat', path: '/picked' }), changes: constObservable([]), changesets: constObservable(changesets), workspace });
			const { service } = createHarness(createSession('picked', { workspace: workspace.get(), activeChat: constObservable(chat), mainChat: constObservable(chat), chats: constObservable([chat]) }));
			const selected = () => service.activeSessionRepositoryObs.get()?.name ?? 'all';

			const steps: Record<string, string> = { session: selected() };
			service.setRepository(api);
			steps.sessionPicked = selected();
			service.setChangesetId(BRANCH_CHANGES_CHANGESET_ID);
			steps.branch = selected();
			service.setRepository(api);
			steps.branchPicked = selected();
			// Selecting the shown changeset again keeps the pick
			service.setChangesetId(BRANCH_CHANGES_CHANGESET_ID);
			steps.branchAgain = selected();
			// Both are shown one repository at a time: the pick stays
			service.setChangesetId(UNCOMMITTED_CHANGES_CHANGESET_ID);
			steps.uncommitted = selected();
			service.setChangesetId(BRANCH_CHANGES_CHANGESET_ID);
			steps.branchFromUncommitted = selected();
			service.setChangesetId(undefined);
			steps.defaultSession = selected();
			service.setChangesetId(UNCOMMITTED_CHANGES_CHANGESET_ID);
			service.setRepository(api);
			workspace.set(workspaceOf([folder(web, gitRepository(web, 'w')), folder(docs, gitRepository(docs, 'd'))]), undefined);
			steps.uncommittedPickedGone = selected();
			service.setRepository(docs);
			service.setChangesetId(TURN_CHANGES_CHANGESET_ID);
			steps.lastTurn = selected();

			assert.deepStrictEqual(steps, {
				session: 'all',
				sessionPicked: 'api',
				branch: 'web',
				branchPicked: 'api',
				branchAgain: 'api',
				uncommitted: 'api',
				branchFromUncommitted: 'api',
				defaultSession: 'all',
				uncommittedPickedGone: 'web',
				lastTurn: 'all',
			});
		});
	});

	test('shows the changes of one repository of the chat\'s changeset, with that repository\'s own operations and Git state', () => {
		const repository = (path: string, branchName: string) => {
			const uri = URI.file(path);
			return upcastPartial<ISessionFolder>({ root: uri, workingDirectory: uri, name: path.split('/').pop(), gitRepository: upcastPartial<ISessionGitRepository>({ uri, branchName, baseBranchName: 'main', gitHubInfo: constObservable(undefined) }) });
		};
		const workspace = upcastPartial<ISessionWorkspace>({ uri: URI.file('/work/api'), folders: [repository('/work/api', 'feature/api'), repository('/work/web', 'feature/web')] });
		const changes = [URI.file('/work/api/a.ts'), URI.file('/work/web/b.ts')].map(modifiedUri => ({ modifiedUri, insertions: 1, deletions: 0 }));
		const operation = (id: string, scope: SessionChangesetOperationScope): ISessionChangesetOperation => ({ id, label: id, scopes: [scope], status: SessionChangesetOperationStatus.Idle });
		const changeset = createChangeset([operation('commit', SessionChangesetOperationScope.Changeset), operation('discard', SessionChangesetOperationScope.Resource)], { changes: constObservable(changes) });
		const webChangeset = createChangeset([operation('create-pr', SessionChangesetOperationScope.Changeset)]);
		const asked: string[] = [];
		const providesRepositoryChangeset = observableValue('test.providesRepositoryChangeset', true);
		const session = createSession('repositories', { workspace, changesets: [changeset] });
		const withRepositories: ITestSessionWithChat = {
			...session,
			getRepositoryChangeset: (root, changesetId) => {
				asked.push(`${root.path} ${changesetId}`);
				return providesRepositoryChangeset.get() && root.path === '/work/web' ? webChangeset : undefined;
			},
		};
		const { service } = createHarness(withRepositories);
		const snapshot = () => ({
			repositories: service.activeSessionRepositoriesObs.get().map(candidate => candidate.name),
			repository: service.activeSessionRepositoryObs.get()?.name,
			changes: service.activeSessionChangesObs.get().map(change => (change as { modifiedUri: URI }).modifiedUri.path),
			operations: service.activeSessionChangesetOperationsObs.get().map(candidate => candidate.id),
			operationsChangeset: service.activeSessionOperationsChangesetObs.get() === webChangeset ? 'web' : 'chat',
			branch: service.activeSessionStateObs.get()?.branchName,
		});

		// The repository of the default folder, which has no changeset of its own here, so offers the operations on its files only
		const byDefault = snapshot();
		service.setRepository(URI.file('/work/web'));
		const web = snapshot();
		providesRepositoryChangeset.set(false, undefined);
		service.setRepository(undefined);
		service.setRepository(URI.file('/work/web'));
		const webWithoutOwnChangeset = snapshot();
		service.setRepository(undefined);

		assert.deepStrictEqual({ byDefault, web, webWithoutOwnChangeset, defaultAgain: snapshot().repository, asked: [...new Set(asked)] }, {
			byDefault: { repositories: ['api', 'web'], repository: 'api', changes: ['/work/api/a.ts'], operations: ['discard'], operationsChangeset: 'chat', branch: 'feature/api' },
			web: { repositories: ['api', 'web'], repository: 'web', changes: ['/work/web/b.ts'], operations: ['create-pr'], operationsChangeset: 'web', branch: 'feature/web' },
			webWithoutOwnChangeset: { repositories: ['api', 'web'], repository: 'web', changes: ['/work/web/b.ts'], operations: ['discard'], operationsChangeset: 'chat', branch: 'feature/web' },
			defaultAgain: 'api',
			asked: ['/work/api branch', '/work/web branch'],
		});
	});

	test('shows the Uncommitted Changes of a picked repository with that repository\'s own Commit, and the Last Turn Changes of one repository with the chat\'s operations on its files', () => {
		const repository = (path: string) => {
			const uri = URI.file(path);
			return upcastPartial<ISessionFolder>({ root: uri, workingDirectory: uri, name: path.split('/').pop(), gitRepository: upcastPartial<ISessionGitRepository>({ uri, branchName: 'feature', baseBranchName: 'main', gitHubInfo: constObservable(undefined) }) });
		};
		const workspace = upcastPartial<ISessionWorkspace>({ uri: URI.file('/work/api'), folders: [repository('/work/api'), repository('/work/web')] });
		const changes = constObservable([URI.file('/work/api/a.ts'), URI.file('/work/web/b.ts')].map(modifiedUri => ({ modifiedUri, insertions: 1, deletions: 0 })));
		const operation = (id: string, scope: SessionChangesetOperationScope): ISessionChangesetOperation => ({ id, label: id, scopes: [scope], status: SessionChangesetOperationStatus.Idle });
		const changesetOf = (id: string, operations: readonly ISessionChangesetOperation[]) => upcastPartial<ISessionChangeset>({ ...createChangeset(operations, { changes }), id, label: id, isDefault: constObservable(id === UNCOMMITTED_CHANGES_CHANGESET_ID) });
		// The chat's changesets cover both repositories: their Commit, which commits the first only, is not offered for one
		const chatChangesets = [changesetOf(UNCOMMITTED_CHANGES_CHANGESET_ID, [operation('discard', SessionChangesetOperationScope.Resource)]), changesetOf(TURN_CHANGES_CHANGESET_ID, [operation('discard', SessionChangesetOperationScope.Resource), operation('keep', SessionChangesetOperationScope.Changeset)])];
		// As an agent host gives each repository: its own Branch and Uncommitted changesets only
		const repositoryChangesets = new Map(['/work/api', '/work/web'].map(path => [path, createChangeset([operation('commit', SessionChangesetOperationScope.Changeset), operation('discard', SessionChangesetOperationScope.Resource)])]));
		const asked: string[] = [];
		const session = createSession('uncommitted', { workspace, changesets: chatChangesets });
		const { service } = createHarness({
			...session,
			getRepositoryChangeset: (root, changesetId) => {
				asked.push(`${root.path} ${changesetId}`);
				return changesetId === UNCOMMITTED_CHANGES_CHANGESET_ID ? repositoryChangesets.get(root.path) : undefined;
			},
		});
		const snapshot = () => {
			const operationsChangeset = service.activeSessionOperationsChangesetObs.get();
			return {
				repository: service.activeSessionRepositoryObs.get()?.name ?? 'all',
				changes: service.activeSessionChangesObs.get().map(change => (change as { modifiedUri: URI }).modifiedUri.path),
				operations: service.activeSessionChangesetOperationsObs.get().map(candidate => candidate.id),
				operationsOf: [...repositoryChangesets].find(([, changeset]) => changeset === operationsChangeset)?.[0] ?? 'chat',
			};
		};

		const steps: Record<string, ReturnType<typeof snapshot>> = { uncommitted: snapshot() };
		service.setRepository(URI.file('/work/web'));
		steps.uncommittedWeb = snapshot();
		service.setChangesetId(TURN_CHANGES_CHANGESET_ID);
		steps.turn = snapshot();
		service.setRepository(URI.file('/work/web'));
		steps.turnWeb = snapshot();

		assert.deepStrictEqual({ steps, asked: [...new Set(asked)] }, {
			steps: {
				// The repository of the default folder, as Uncommitted is shown one repository at a time
				uncommitted: { repository: 'api', changes: ['/work/api/a.ts'], operations: ['commit', 'discard'], operationsOf: '/work/api' },
				uncommittedWeb: { repository: 'web', changes: ['/work/web/b.ts'], operations: ['commit', 'discard'], operationsOf: '/work/web' },
				turn: { repository: 'all', changes: ['/work/api/a.ts', '/work/web/b.ts'], operations: ['discard', 'keep'], operationsOf: 'chat' },
				turnWeb: { repository: 'web', changes: ['/work/web/b.ts'], operations: ['discard'], operationsOf: 'chat' },
			},
			asked: ['/work/api uncommitted', '/work/web uncommitted', '/work/web turn'],
		});
	});

	test('labels the changes of the default repository and of a picked repository with their own base branches', () => {
		const repository = (path: string, baseBranchRef: string) => {
			const uri = URI.file(path);
			return upcastPartial<ISessionFolder>({ root: uri, workingDirectory: uri, name: path.split('/').pop(), gitRepository: upcastPartial<ISessionGitRepository>({ uri, branchName: `feature${path}`, baseBranchName: 'main', baseBranchRef, gitHubInfo: constObservable(undefined) }) });
		};
		const workspace = upcastPartial<ISessionWorkspace>({ uri: URI.file('/work/api'), folders: [repository('/work/api', 'refs/remotes/origin/api-base'), repository('/work/web', 'refs/remotes/origin/web-base')] });
		const changeset = { ...createChangeset([]), description: 'feature/work/api → origin/api-base' };
		const apiChangeset = { ...createChangeset([]), description: 'feature/work/api → origin/api-base' };
		const webChangeset = { ...createChangeset([]), description: 'feature/work/web → origin/web-base' };
		const session = createSession('repositories', { workspace, changesets: [changeset] });
		const { service } = createHarness({ ...session, getRepositoryChangeset: root => root.path === '/work/web' ? webChangeset : apiChangeset });
		const label = createChangesPickerLabelObservable({}, getActiveSessionChanges(service));
		const snapshot = () => ({ label: label.get()?.label, tooltip: label.get()?.tooltip });

		const byDefault = snapshot();
		service.setRepository(URI.file('/work/web'));
		const web = snapshot();
		service.setRepository(undefined);

		assert.deepStrictEqual({ byDefault, web }, {
			byDefault: { label: 'Branch Changes → origin/api-base', tooltip: 'feature/work/api → origin/api-base' },
			web: { label: 'Branch Changes → origin/web-base', tooltip: 'feature/work/web → origin/web-base' },
		});
	});

	test('reconciles host pull request state with the live icon', () => {
		const openSession = createSession('open', { pullRequestState: 'open' });
		const mergedSession = createSession('merged', { pullRequestState: 'merged', livePullRequestState: 'open' });
		const cachedTerminalSession = createSession('cached-terminal', { pullRequestState: 'open', pullRequestIcon: Codicon.gitPullRequestDone });
		const liveTerminalSession = createSession('live-terminal', { pullRequestState: 'open', livePullRequestState: 'merged', pullRequestIcon: Codicon.gitPullRequestDone });
		const { activeSession, service } = createHarness(openSession);

		const hasOpenPullRequest = [service.activeSessionStateObs.get()?.hasOpenPullRequest];
		activeSession.set(mergedSession, undefined);
		hasOpenPullRequest.push(service.activeSessionStateObs.get()?.hasOpenPullRequest);
		activeSession.set(cachedTerminalSession, undefined);
		hasOpenPullRequest.push(service.activeSessionStateObs.get()?.hasOpenPullRequest);
		activeSession.set(liveTerminalSession, undefined);
		hasOpenPullRequest.push(service.activeSessionStateObs.get()?.hasOpenPullRequest);

		assert.deepStrictEqual(hasOpenPullRequest, [true, false, true, false]);
	});
});
