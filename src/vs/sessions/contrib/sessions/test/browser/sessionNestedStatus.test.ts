/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IHoverOptions } from '../../../../../base/browser/ui/hover/hover.js';
import { timeout } from '../../../../../base/common/async.js';
import { IReference, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatMoveSettingId } from '../../../../../platform/agentHost/common/agentHostChatMove.js';
import { defaultAgentMergeConfiguration } from '../../../../../platform/agentHost/common/agentMerge.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService, TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { BlockedSessions } from '../../../../../workbench/contrib/sessions/browser/blockedSessions.js';
import { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { GitHubPullRequestCIModel } from '../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestCIModel.js';
import { GitHubPullRequestModel } from '../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestModel.js';
import { ISessionAgentMergeConfiguration, ISessionAgentMergeService } from '../../../../../workbench/contrib/sessions/browser/sessionAgentMerge.js';
import { IsPhoneLayoutContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { SESSIONS_LIST_NESTED_STATUS_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { GitHubCIOverallStatus, GitHubPullRequestState, IGitHubPullRequest } from '../../../../../workbench/contrib/sessions/common/github/types.js';
import { ISessionGroup } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { isSessionChatItem, SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING, SessionsGrouping, SessionsSorting } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { SessionsListItemReference } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { couldShowSessionHeaderStatus, getChatStatusCategory, getEligibleNestedChats, getNestedStatusSummary, getSessionOwnStatusCategory, getSessionsAggregateStatus, NestedStatusCategory, SessionsListNestedStatusEnabledContext } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListHelpers.js';
import { getSessionListItemId } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListModel.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, ISessionArtifact, SessionArtifactKind, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { TestSessionsList } from '../../../../../workbench/contrib/sessions/test/browser/views/testSessionsList.js';
import { ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { buildTestSession } from '../../../../../workbench/contrib/sessions/test/common/testSessionBuilder.js';
import { createListHarness, IListHarnessOptions } from './sessionsListTestUtils.js';
import '../../../../../workbench/browser/actions/listCommands.js';

class NestedStatusTestList extends TestSessionsList {
	get statusConfig() {
		return this.nestedStatus;
	}

	getItem(item: SessionsListItemReference) {
		return this.findItem(item);
	}

	getFocusedId(): string | undefined {
		const item = this.tree.getFocus()[0];
		return item ? getSessionListItemId(item) : undefined;
	}

	getVisibleChatResources(session: ISession): string[] {
		return this.tree.getNode(session).children.flatMap(child =>
			child.visible && child.element && isSessionChatItem(child.element) ? [child.element.chat.resource.toString()] : []);
	}

	getElementTop(session: ISession): number | undefined {
		return this.tree.hasElement(session) ? this.tree.getElementTop(session) : undefined;
	}

	spyOnHeightUpdates() {
		return sinon.spy(this.tree, 'updateElementHeight');
	}
}

suite('Nested session status', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	function createList(sessions: ISession[], options: {
		readonly enabled?: boolean;
		readonly collapsed?: readonly ISession[];
		readonly groups?: readonly ISessionGroup[];
		readonly memberships?: ReadonlyMap<string, string>;
		readonly cappedGroupIds?: readonly string[];
		readonly activeSession?: IListHarnessOptions['activeSession'];
		readonly hoverService?: IHoverService;
		readonly onChatOpen?: (session: ISession, chat: IChat) => void;
		readonly height?: number;
		readonly enableDrag?: boolean;
		readonly showHeaderStatus?: boolean;
		readonly enableKeyboardCommands?: boolean;
		readonly gitHubService?: IGitHubService;
		readonly agentMergeService?: ISessionAgentMergeService;
		readonly configuration?: TestConfigurationService;
		readonly telemetryService?: ITelemetryService;
		readonly phone?: boolean;
	} = {}) {
		const harness = createListHarness(disposables, sessions, options);
		const context = harness.store.add(new ContextKeyService(new TestConfigurationService()));
		const phone = IsPhoneLayoutContext.bindTo(context);
		phone.set(!!options.phone);
		harness.instantiationService.stub(IContextKeyService, context);
		if (options.telemetryService) {
			harness.instantiationService.stub(ITelemetryService, options.telemetryService);
		}
		if (options.enableKeyboardCommands) {
			harness.instantiationService.stub(IListService, harness.store.add(new ListService()));
		}
		if (options.hoverService) {
			harness.instantiationService.stub(IHoverService, options.hoverService);
		}
		if (options.configuration) {
			harness.store.add(options.configuration.onDidChangeConfigurationEmitter);
			harness.instantiationService.stub(IConfigurationService, options.configuration);
		} else if (options.enabled || options.enableDrag || options.showHeaderStatus) {
			const configuration = new TestConfigurationService({
				[SESSIONS_LIST_NESTED_STATUS_SETTING]: !!options.enabled,
				[ChatMoveSettingId.Enabled]: !!options.enableDrag,
				[SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING]: !!options.showHeaderStatus,
			});
			harness.store.add(configuration.onDidChangeConfigurationEmitter);
			harness.instantiationService.stub(IConfigurationService, configuration);
		}
		if (options.enableDrag) {
			ChatContextKeys.enabled.bindTo(context).set(true);
		}
		if (options.gitHubService) {
			harness.instantiationService.stub(IGitHubService, options.gitHubService);
		}
		if (options.agentMergeService) {
			harness.instantiationService.stub(ISessionAgentMergeService, options.agentMergeService);
		}
		if (options.collapsed) {
			harness.instantiationService.get(IStorageService).store(
				'sessionsListControl.sessionCollapseState',
				JSON.stringify(options.collapsed.map(session => session.resource.toString())),
				StorageScope.PROFILE,
				StorageTarget.USER,
			);
		}
		const container = harness.createContainer(400, options.height ?? 500);
		const findWidgetContainer = mainWindow.document.createElement('div');
		container.appendChild(findWidgetContainer);
		const list = harness.store.add(harness.instantiationService.createInstance(NestedStatusTestList, container, {
			enableNestedStatus: options.enabled,
			grouping: () => SessionsGrouping.Date,
			sorting: () => SessionsSorting.Created,
			compact: () => true,
			findWidgetContainer,
			onSessionOpen: () => { },
			onChatOpen: options.onChatOpen ?? (() => { }),
		}));
		list.layout(options.height ?? 500, 400);
		return { harness, context, phone, container, findWidgetContainer, list };
	}

	function summary(list: NestedStatusTestList, session: ISession) {
		const status = list.statusConfig;
		assert.ok(status);
		return getNestedStatusSummary(status.eligibleChats(session, undefined), undefined, status.isAcknowledged, status.failingCIChatResources.get());
	}

	function setCollapsedByClick(list: NestedStatusTestList, session: ISession, collapsed: boolean): void {
		const row = list.getItemRow({ session: session.resource });
		assert.ok(row);
		if ((row.getAttribute('aria-expanded') === 'false') !== collapsed) {
			const twistie = row.querySelector<HTMLElement>('.monaco-tl-twistie');
			assert.ok(twistie);
			twistie.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
			twistie.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
		}
	}

	/** A working session whose repository has pull request 7. */
	function buildWorkingPullRequestSession(id: string) {
		const fixture = buildTestSession({
			id, title: 'Working', workspace: 'project', repository: 'owner/repo',
			status: SessionStatus.InProgress, chats: [{ id: 'peer', title: 'Peer' }],
		});
		const artifacts = observableValue<readonly ISessionArtifact[]>('artifacts', []);
		const workspace = fixture.session.workspace.get();
		const folder = workspace?.folders[0];
		const gitRepository = folder?.gitRepository;
		assert.ok(workspace && folder && gitRepository);
		const session: ISession = {
			...fixture.session,
			artifacts,
			workspace: constObservable({
				...workspace,
				folders: [{
					...folder,
					gitRepository: {
						...gitRepository,
						gitHubInfo: constObservable({
							owner: 'owner', repo: 'repo',
							pullRequest: { number: 7, uri: URI.parse('https://github.com/owner/repo/pull/7') },
						}),
					},
				}],
			}),
		};
		return { fixture, session, artifacts };
	}

	async function setNestedStatusSetting(configuration: TestConfigurationService, value: boolean): Promise<void> {
		await configuration.setUserConfiguration(SESSIONS_LIST_NESTED_STATUS_SETTING, value);
		configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
			affectsConfiguration: key => key === SESSIONS_LIST_NESTED_STATUS_SETTING,
		}));
	}

	test('ranks categories and acknowledges only actionable updates, keeping drafts idle', () => {
		const fixture = buildTestSession({
			id: 'categories', title: 'Parent', workspace: 'project', chats: [
				{ id: 'working', title: 'Working', status: SessionStatus.InProgress },
				{ id: 'unread', title: 'Unread', isRead: false },
				{ id: 'input-one', title: 'Input one', status: SessionStatus.NeedsInput },
				{ id: 'draft', title: 'Draft', status: SessionStatus.Untitled, isRead: false },
				{ id: 'failed', title: 'Failed', status: SessionStatus.Error },
				{ id: 'input-two', title: 'Input two', status: SessionStatus.NeedsInput },
			],
		});
		const acknowledged = fixture.chats.get('input-one')!.chat;
		const result = getNestedStatusSummary(getEligibleNestedChats(fixture.session, undefined, false), undefined, chat => chat === acknowledged);
		assert.deepStrictEqual({
			ranked: result.ranked.map(entry => [entry.chat.resource.path.split('/').at(-1), entry.category]),
			counts: [...result.counts].sort(([a], [b]) => a - b),
			unacknowledged: result.unacknowledged,
			top: result.top,
		}, {
			ranked: [
				['input-one', NestedStatusCategory.NeedsInput],
				['input-two', NestedStatusCategory.NeedsInput],
				['failed', NestedStatusCategory.Failed],
				['unread', NestedStatusCategory.Unread],
				['working', NestedStatusCategory.Working],
				['draft', NestedStatusCategory.Idle],
			],
			counts: [[NestedStatusCategory.NeedsInput, 2], [NestedStatusCategory.Failed, 1], [NestedStatusCategory.Unread, 1], [NestedStatusCategory.Working, 1]],
			unacknowledged: [
				{ category: NestedStatusCategory.NeedsInput, count: 1 },
				{ category: NestedStatusCategory.Failed, count: 1 },
				{ category: NestedStatusCategory.Unread, count: 1 },
			],
			top: { category: NestedStatusCategory.NeedsInput, count: 1 },
		});
	});

	test('excludes hidden, archived, tool, side and moving chats without acquiring peer details', () => {
		const fixture = buildTestSession({
			id: 'eligibility', title: 'Parent', workspace: 'project', chats: [
				{ id: 'peer', title: 'Peer', status: SessionStatus.Error },
				{ id: 'hidden', title: 'Hidden', interactivity: ChatInteractivity.Hidden },
				{ id: 'archived', title: 'Archived', isArchived: true },
				{ id: 'tool', title: 'Tool' },
				{ id: 'side', title: 'Side' },
				{ id: 'moving', title: 'Moving' },
			],
		});
		let acquisitions = 0;
		const detail = () => { acquisitions++; throw new Error('Lazy peer details must not be read'); };
		const peer: IChat = {
			...fixture.chats.get('peer')!.chat,
			get title() { return detail(); },
			get updatedAt() { return detail(); },
			get lastTurnEnd() { return detail(); },
			get changes() { return detail(); },
		};
		const tool: IChat = { ...fixture.chats.get('tool')!.chat, origin: { kind: ChatOriginKind.Tool, parentChat: fixture.mainChat.chat.resource } };
		const side: IChat = { ...fixture.chats.get('side')!.chat, origin: { kind: ChatOriginKind.SideChat, parentChat: fixture.mainChat.chat.resource } };
		const moving = fixture.chats.get('moving')!.chat;
		const session: ISession = {
			...fixture.session,
			chats: constObservable([fixture.mainChat.chat, peer, fixture.chats.get('hidden')!.chat, fixture.chats.get('archived')!.chat, tool, side, moving]),
		};
		const eligible = getEligibleNestedChats(session, undefined, true, chat => chat === moving);
		const aggregate = getSessionsAggregateStatus([session], undefined, undefined, true, () => eligible);
		assert.deepStrictEqual({
			eligible: eligible.map(chat => chat.resource.toString()),
			summary: getNestedStatusSummary(eligible, undefined, () => false).top,
			aggregate,
			trigger: couldShowSessionHeaderStatus([session], undefined, true, undefined, () => eligible),
			acquisitions,
		}, {
			eligible: [peer.resource.toString()],
			summary: { category: NestedStatusCategory.Failed, count: 1 },
			aggregate: NestedStatusCategory.Failed,
			trigger: true,
			acquisitions: 0,
		});
	});

	test('aggregates all signals, including failing CI on a working parent', () => {
		const working = buildTestSession({ id: 'working', title: 'Working', mainChatStatus: SessionStatus.InProgress, workspace: 'project' });
		const failed = buildTestSession({ id: 'failed', title: 'Failed', workspace: 'project', chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.Error }] });
		const input = buildTestSession({ id: 'input', title: 'Input', workspace: 'project', chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }] });
		const idle = buildTestSession({ id: 'idle', title: 'Idle', workspace: 'project' });
		const archived = buildTestSession({ id: 'archived', title: 'Archived', isArchived: true, mainChatStatus: SessionStatus.NeedsInput });
		const failingCI = new Set([working.session.sessionId]);
		assert.deepStrictEqual({
			own: getSessionOwnStatusCategory(working.session, undefined, failingCI),
			workingWithCI: getSessionsAggregateStatus([working.session], undefined, failingCI, false),
			failure: getSessionsAggregateStatus([working.session, failed.session], undefined, failingCI, false),
			input: getSessionsAggregateStatus([working.session, failed.session, input.session], undefined, failingCI, false),
			archived: getSessionsAggregateStatus([archived.session], undefined, failingCI, false),
			exposure: [
				couldShowSessionHeaderStatus([working.session], undefined, false),
				couldShowSessionHeaderStatus([failed.session], undefined, false),
				couldShowSessionHeaderStatus([idle.session], undefined, false),
				couldShowSessionHeaderStatus([idle.session], undefined, false, new Set([idle.session.sessionId])),
				couldShowSessionHeaderStatus([archived.session], undefined, false, new Set([archived.session.sessionId])),
			],
		}, {
			own: NestedStatusCategory.PullRequestAttention,
			workingWithCI: NestedStatusCategory.PullRequestAttention,
			failure: NestedStatusCategory.Failed,
			input: NestedStatusCategory.NeedsInput,
			archived: undefined,
			exposure: [true, true, false, true, false],
		});
	});

	test('uses failing CI of a working parent without changing blocked-session semantics', () => {
		const { fixture, session, artifacts } = buildWorkingPullRequestSession('working-ci');
		const pullRequest = observableValue<IGitHubPullRequest | undefined>('pullRequest', upcastPartial<IGitHubPullRequest>({
			number: 7, headSha: 'sha7', isDraft: false, state: GitHubPullRequestState.Open,
		}));
		const ci = observableValue('ci', GitHubCIOverallStatus.Failure);
		const merge = observableValue<ISessionAgentMergeConfiguration | undefined>('merge', {
			enabled: false, actions: defaultAgentMergeConfiguration,
		});
		let references = 0;
		const reference = <T>(object: T): IReference<T> => {
			references++;
			const disposable = toDisposable(() => references--);
			return { object, dispose: () => disposable.dispose() };
		};
		const gitHubService = upcastPartial<IGitHubService>({
			createPullRequestModelReference: () => reference(upcastPartial<GitHubPullRequestModel>({ pullRequest })),
			createPullRequestCIModelReference: () => reference(upcastPartial<GitHubPullRequestCIModel>({ overallStatus: ci })),
		});
		const agentMergeService = upcastPartial<ISessionAgentMergeService>({
			getStateObservable: () => constObservable(undefined),
			getConfigurationObservable: () => merge,
		});
		const group: ISessionGroup = { id: 'group', name: 'Group', createdAt: 1 };
		const { list, harness } = createList([session], {
			enabled: true, gitHubService, agentMergeService, showHeaderStatus: true,
			collapsed: [session],
			groups: [group], memberships: new Map([[session.sessionId, group.id]]),
		});
		const blocked = harness.store.add(new BlockedSessions(harness.managementService, gitHubService, new NullLogService(), agentMergeService));
		const failingCI = list.statusConfig!.failingCI;
		harness.store.add(autorun(reader => {
			failingCI.read(reader);
			blocked.failingCISessions.read(reader);
			blocked.blockedSessions.read(reader);
		}));
		const snapshot = () => ({
			nestedCI: [...failingCI.get()],
			blockedCI: blocked.failingCISessions.get().map(value => value.sessionId),
			blocked: blocked.blockedSessions.get().map(value => value.sessionId),
			aggregate: getSessionsAggregateStatus([session], undefined, failingCI.get(), false),
		});
		const failure = snapshot();
		ci.set(GitHubCIOverallStatus.Success, undefined);
		const success = snapshot();
		ci.set(GitHubCIOverallStatus.Failure, undefined);
		merge.set({ enabled: true, actions: defaultAgentMergeConfiguration }, undefined);
		const agentMerge = snapshot();
		merge.set({ enabled: false, actions: defaultAgentMergeConfiguration }, undefined);
		fixture.isArchived.set(true, undefined);
		const archived = snapshot();
		fixture.isArchived.set(false, undefined);
		fixture.status.set(SessionStatus.Completed, undefined);
		fixture.mainChat.status.set(SessionStatus.Completed, undefined);
		const completed = snapshot();
		const attention = () => ({
			parent: list.getItemRow({ session: session.resource })?.getAttribute('aria-label')?.includes('PR needs attention'),
			header: list.getItemRow({ group: group.id })?.getAttribute('aria-label')?.includes('PR needs attention'),
		});
		const primary = attention();
		const pr: ISessionArtifact = { id: 'pr', label: 'PR', kind: SessionArtifactKind.PullRequest, link: URI.parse('https://github.com/owner/repo/pull/7'), isGitHub: true, isArtifact: true };
		const peer = fixture.chats.get('peer')!;
		const nested = { ...pr, chat: peer.chat.resource };
		artifacts.set([nested], undefined);
		const peerOnly = {
			...attention(),
			summary: summary(list, session).top,
			failingCIChats: [...list.statusConfig!.failingCIChatResources.get()],
		};
		list.statusConfig!.expandSession(session);
		const dismissed = summary(list, session).top;
		peer.status.set(SessionStatus.NeedsInput, undefined);
		const needsInput = summary(list, session).top;
		peer.status.set(SessionStatus.Completed, undefined);
		const resurfaced = summary(list, session).top;
		peer.isArchived.set(true, undefined);
		const excludedPeer = {
			...attention(),
			blocked: blocked.failingCISessions.get().includes(session),
			failingCIChats: [...list.statusConfig!.failingCIChatResources.get()],
		};
		list.setItemCollapsed({ group: group.id }, true);
		const hasWarningIcon = () => !!list.getItemRow({ group: group.id })?.querySelector('.session-status-edge .codicon-circle-filled');
		const excludedIcon = hasWarningIcon();
		peer.isArchived.set(false, undefined);
		const restoredIcon = hasWarningIcon();
		list.setItemCollapsed({ group: group.id }, false);
		const restoredPeer = attention();
		artifacts.set([nested, { ...pr, id: 'main-pr' }], undefined);
		const sharedOwners = [...list.statusConfig!.failingCIChatResources.get()];
		peer.isArchived.set(true, undefined);
		const shared = { ...attention(), failingCIChats: [...list.statusConfig!.failingCIChatResources.get()] };
		harness.store.dispose();
		assert.deepStrictEqual({ primary, peerOnly, dismissed, needsInput, resurfaced, excludedPeer, excludedIcon, restoredIcon, restoredPeer, shared }, {
			primary: { parent: true, header: true },
			peerOnly: {
				parent: false, header: true,
				summary: { category: NestedStatusCategory.PullRequestAttention, count: 1 },
				failingCIChats: [peer.chat.resource.toString()],
			},
			dismissed: undefined,
			needsInput: { category: NestedStatusCategory.NeedsInput, count: 1 },
			resurfaced: { category: NestedStatusCategory.PullRequestAttention, count: 1 },
			excludedPeer: { parent: false, header: false, blocked: true, failingCIChats: [] }, excludedIcon: false, restoredIcon: true,
			restoredPeer: { parent: false, header: true },
			shared: { parent: true, header: true, failingCIChats: [] },
		});
		assert.deepStrictEqual(sharedOwners, [peer.chat.resource.toString()]);
		assert.deepStrictEqual({ failure, success, agentMerge, archived, completed, references }, {
			failure: { nestedCI: ['working-ci'], blockedCI: [], blocked: [], aggregate: NestedStatusCategory.PullRequestAttention },
			success: { nestedCI: [], blockedCI: [], blocked: [], aggregate: NestedStatusCategory.Working },
			agentMerge: { nestedCI: [], blockedCI: [], blocked: [], aggregate: NestedStatusCategory.Working },
			archived: { nestedCI: [], blockedCI: [], blocked: [], aggregate: undefined },
			completed: { nestedCI: ['working-ci'], blockedCI: ['working-ci'], blocked: ['working-ci'], aggregate: NestedStatusCategory.PullRequestAttention },
			references: 0,
		});
	});

	test('acknowledges direct gestures and resurfaces category transitions', () => {
		const fixture = buildTestSession({
			id: 'ack', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
		});
		const { list } = createList([fixture.session], { enabled: true, collapsed: [fixture.session] });
		const peer = fixture.chats.get('peer')!;
		const snapshot = () => ({ top: summary(list, fixture.session).top, collapsed: list.statusConfig!.isCollapsed(fixture.session, undefined) });
		const initial = snapshot();
		list.setFocusedItem({ session: fixture.session.resource });
		setCollapsedByClick(list, fixture.session, false);
		const expanded = snapshot();
		peer.status.set(SessionStatus.InProgress, undefined);
		peer.status.set(SessionStatus.NeedsInput, undefined);
		const recurrence = snapshot();
		setCollapsedByClick(list, fixture.session, true);
		const collapsed = snapshot();
		peer.status.set(SessionStatus.Error, undefined);
		const failure = snapshot();
		list.statusConfig!.expandSession(fixture.session);
		const summaryAction = snapshot();
		assert.deepStrictEqual({ initial, expanded, recurrence, collapsed, failure, summaryAction }, {
			initial: { top: { category: NestedStatusCategory.NeedsInput, count: 1 }, collapsed: true },
			expanded: { top: undefined, collapsed: false },
			recurrence: { top: { category: NestedStatusCategory.NeedsInput, count: 1 }, collapsed: false },
			collapsed: { top: undefined, collapsed: true },
			failure: { top: { category: NestedStatusCategory.Failed, count: 1 }, collapsed: true },
			summaryAction: { top: undefined, collapsed: false },
		});
	});

	test('ignores recursive gestures and bulk collapse', async () => {
		const fixture = buildTestSession({
			id: 'recursive', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
		});
		const { list } = createList([fixture.session], { enabled: true });
		const row = list.getItemRow({ session: fixture.session.resource });
		const twistie = row?.querySelector<HTMLElement>('.monaco-tl-twistie');
		assert.ok(twistie);
		twistie.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, altKey: true }));
		twistie.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, altKey: true }));
		const afterRecursive = summary(list, fixture.session).top;
		await Promise.resolve();
		twistie.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
		twistie.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
		const afterDirect = summary(list, fixture.session).top;
		fixture.chats.get('peer')!.status.set(SessionStatus.InProgress, undefined);
		fixture.chats.get('peer')!.status.set(SessionStatus.NeedsInput, undefined);
		list.collapseAllSections();
		assert.deepStrictEqual({ afterRecursive, afterDirect, afterBulk: summary(list, fixture.session).top }, {
			afterRecursive: { category: NestedStatusCategory.NeedsInput, count: 1 },
			afterDirect: undefined,
			afterBulk: { category: NestedStatusCategory.NeedsInput, count: 1 },
		});
	});

	test('does not acknowledge an Alt gesture across a microtask checkpoint', async () => {
		const fixture = buildTestSession({
			id: 'recursive-checkpoint', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
		});
		const { list, harness } = createList([fixture.session], { enabled: true });
		list.setFocusedItem({ session: fixture.session.resource });
		const row = list.getItemRow({ session: fixture.session.resource });
		assert.ok(row);
		const stopAtRow = harness.store.add(addDisposableListener(row, 'keydown', event => event.stopPropagation()));
		row.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: ' ', code: 'Space', keyCode: 32, altKey: true }));
		await Promise.resolve();
		list.setItemCollapsed({ session: fixture.session.resource }, true);
		stopAtRow.dispose();
		assert.deepStrictEqual(summary(list, fixture.session).top, { category: NestedStatusCategory.NeedsInput, count: 1 });
	});

	test('acknowledges direct workbench keyboard commands after tree event propagation', async () => {
		const fixture = buildTestSession({
			id: 'keyboard', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
		});
		const { list, harness } = createList([fixture.session], { enabled: true, collapsed: [fixture.session], enableKeyboardCommands: true });
		const peer = fixture.chats.get('peer')!;
		const keybindingService = harness.instantiationService.get(IKeybindingService);
		sinon.stub(keybindingService, 'softDispatch').callsFake(event => {
			const commandId = event.code === 'ArrowRight' ? 'list.expand' : event.code === 'KeyJ' ? 'list.collapse' : 'test.unrelated';
			return { kind: ResultKind.KbFound, commandId, commandArgs: undefined, isBubble: false };
		});
		const expand = CommandsRegistry.getCommand('list.expand');
		const collapse = CommandsRegistry.getCommand('list.collapse');
		assert.ok(expand && collapse);
		list.setFocusedItem({ session: fixture.session.resource });
		list.focus();
		const row = list.getItemRow({ session: fixture.session.resource });
		const tree = row?.closest<HTMLElement>('.monaco-list');
		assert.ok(tree);
		if (!mainWindow.document.hasFocus()) {
			tree.dispatchEvent(new FocusEvent('focus'));
		}
		harness.store.add(addDisposableListener(mainWindow, 'keydown', (event: KeyboardEvent) => {
			queueMicrotask(() => {
				if (event.code === 'ArrowRight') {
					harness.instantiationService.invokeFunction(expand.handler);
				} else if (event.code === 'KeyJ') {
					harness.instantiationService.invokeFunction(collapse.handler);
				} else if (event.code === 'ArrowLeft') {
					list.setItemCollapsed({ session: fixture.session.resource }, false);
				}
			});
		}));
		const snapshot = () => ({ top: summary(list, fixture.session).top, collapsed: list.statusConfig!.isCollapsed(fixture.session, undefined) });
		tree.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 }));
		await Promise.resolve();
		const afterExpand = snapshot();
		peer.status.set(SessionStatus.Error, undefined);
		tree.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'j', code: 'KeyJ', keyCode: 74 }));
		await Promise.resolve();
		const afterCollapse = snapshot();
		peer.status.set(SessionStatus.NeedsInput, undefined);
		tree.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 }));
		await Promise.resolve();
		assert.deepStrictEqual({ afterExpand, afterCollapse, afterUnrelated: snapshot() }, {
			afterExpand: { top: undefined, collapsed: false },
			afterCollapse: { top: undefined, collapsed: true },
			afterUnrelated: { top: { category: NestedStatusCategory.NeedsInput, count: 1 }, collapsed: false },
		});
	});

	test('unwrapped programmatic expansion does not acknowledge, even with another row focused', () => {
		const target = buildTestSession({
			id: 'unfocused-target', title: 'Target', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
		});
		const other = buildTestSession({ id: 'other', title: 'Other', workspace: 'project' });
		const { list } = createList([target.session, other.session], { enabled: true, collapsed: [target.session] });
		list.setFocusedItem({ session: other.session.resource });
		list.setItemCollapsed({ session: target.session.resource }, false);
		const afterUnfocused = summary(list, target.session).top;
		list.setFocusedItem({ session: target.session.resource });
		list.setItemCollapsed({ session: target.session.resource }, true);
		assert.deepStrictEqual({ afterUnfocused, afterFocused: summary(list, target.session).top }, {
			afterUnfocused: { category: NestedStatusCategory.NeedsInput, count: 1 },
			afterFocused: { category: NestedStatusCategory.NeedsInput, count: 1 },
		});
	});

	for (const endEarly of [false, true]) {
		test(`drag auto-expansion does not acknowledge ${endEarly ? 'after drag end' : 'during the drag'}`, async () => {
			const source = buildTestSession({ id: 'drag-source', title: 'Source', workspace: 'project' });
			const target = buildTestSession({
				id: 'drag-target', title: 'Target', workspace: 'project',
				chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
			});
			const { list, harness, container } = createList([source.session, target.session], {
				enabled: true, collapsed: [target.session], enableDrag: true,
			});
			sinon.stub(harness.managementService, 'canMoveSessionUnder').callsFake(session => session === source.session);
			list.setFocusedItem({ session: target.session.resource });
			const sourceRow = list.getItemRow({ session: source.session.resource });
			const targetRow = list.getItemRow({ session: target.session.resource });
			assert.ok(sourceRow && targetRow);
			const dataTransfer = new DataTransfer();
			sourceRow.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
			const bounds = targetRow.getBoundingClientRect();
			const clientY = bounds.top + bounds.height / 2;
			const dragOver = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientX: bounds.left + 10, clientY });
			Object.defineProperty(dragOver, 'offsetY', { value: clientY - bounds.top });
			targetRow.dispatchEvent(dragOver);
			const accepted = container.querySelector('.sessions-list-control')?.classList.contains('move-drag');
			const endDrag = () => sourceRow.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
			if (endEarly) {
				endDrag();
			}
			await timeout(600);
			const afterAutoExpand = {
				focused: list.getFocusedId(),
				collapsed: list.statusConfig!.isCollapsed(target.session, undefined),
				top: summary(list, target.session).top,
			};
			if (!endEarly) {
				endDrag();
			}
			setCollapsedByClick(list, target.session, true);
			assert.deepStrictEqual({ accepted, afterAutoExpand, afterDirect: summary(list, target.session).top }, {
				accepted: true,
				afterAutoExpand: {
					focused: target.session.resource.toString(),
					collapsed: false,
					top: { category: NestedStatusCategory.NeedsInput, count: 1 },
				},
				afterDirect: undefined,
			});
		});
	}

	test('observes transitions while filtered and forgets acknowledgments when the model removes a chat', () => {
		const fixture = buildTestSession({
			id: 'model', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
		});
		const { list, harness } = createList([fixture.session], { enabled: true, collapsed: [fixture.session] });
		list.setFocusedItem({ session: fixture.session.resource });
		setCollapsedByClick(list, fixture.session, false);
		const acknowledged = summary(list, fixture.session).top;
		fixture.isArchived.set(true, undefined);
		list.refresh();
		fixture.chats.get('peer')!.status.set(SessionStatus.InProgress, undefined);
		fixture.chats.get('peer')!.status.set(SessionStatus.NeedsInput, undefined);
		fixture.isArchived.set(false, undefined);
		list.refresh();
		const afterFiltering = summary(list, fixture.session).top;
		list.setFocusedItem({ session: fixture.session.resource });
		setCollapsedByClick(list, fixture.session, true);
		harness.managementService.sessions = [];
		list.refresh();
		harness.managementService.sessions = [fixture.session];
		list.refresh();
		assert.deepStrictEqual({ acknowledged, afterFiltering, afterRemoval: summary(list, fixture.session).top }, {
			acknowledged: undefined,
			afterFiltering: { category: NestedStatusCategory.NeedsInput, count: 1 },
			afterRemoval: { category: NestedStatusCategory.NeedsInput, count: 1 },
		});
	});

	test('programmatically revealing the active nested chat does not acknowledge it', async () => {
		const fixture = buildTestSession({
			id: 'active', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
		});
		const active = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const { list } = createList([fixture.session], { enabled: true, collapsed: [fixture.session], activeSession: active });
		list.setFocusedItem({ session: fixture.session.resource });
		active.set({ ...fixture.session, activeChat: constObservable(fixture.chats.get('peer')!.chat) }, undefined);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		assert.deepStrictEqual({
			collapsed: list.statusConfig!.isCollapsed(fixture.session, undefined),
			top: summary(list, fixture.session).top,
			focused: list.getFocusedId(),
		}, {
			collapsed: false,
			top: { category: NestedStatusCategory.NeedsInput, count: 1 },
			focused: `chat:${fixture.session.sessionId}:${fixture.chats.get('peer')!.chat.resource.toString()}`,
		});
	});

	test('search expansion does not acknowledge and a gesture acknowledges only visible children', async () => {
		const fixture = buildTestSession({
			id: 'search', title: 'Parent', workspace: 'project', chats: [
				{ id: 'found', title: 'Needle', status: SessionStatus.NeedsInput },
				{ id: 'hidden', title: 'Other', status: SessionStatus.NeedsInput },
			],
		});
		const { list, findWidgetContainer } = createList([fixture.session], { enabled: true, collapsed: [fixture.session] });
		const config = list.statusConfig!;
		list.openFind();
		const input = findWidgetContainer.querySelector<HTMLInputElement>('input')!;
		input.value = 'Needle';
		input.dispatchEvent(new mainWindow.Event('input', { bubbles: true }));
		const before = summary(list, fixture.session).top;
		const visible = list.getVisibleChatResources(fixture.session);
		list.setFocusedItem({ session: fixture.session.resource });
		setCollapsedByClick(list, fixture.session, true);
		const acknowledged = [...fixture.chats.values()].map(({ chat }) => config.isAcknowledged(chat, getChatStatusCategory(chat, undefined)));
		list.closeFind();
		await timeout(350);
		assert.deepStrictEqual({ before, visible, acknowledged, after: summary(list, fixture.session).top }, {
			before: { category: NestedStatusCategory.NeedsInput, count: 2 },
			visible: [fixture.chats.get('found')!.chat.resource.toString()],
			acknowledged: [true, false],
			after: { category: NestedStatusCategory.NeedsInput, count: 1 },
		});
	});

	test('is opt-in and follows phone layout in the scoped command context', () => {
		const session = buildTestSession({ id: 'host', title: 'Parent', workspace: 'project' }).session;
		const disabled = createList([session]);
		const enabled = createList([session], { enabled: true });
		const contextValue = (fixture: ReturnType<typeof createList>) =>
			fixture.context.getContext(fixture.container.querySelector<HTMLElement>('.monaco-list')!).getValue<boolean>(SessionsListNestedStatusEnabledContext.key);
		const desktop = [disabled.list.statusConfig?.enabled.get() ?? false, contextValue(disabled), enabled.list.statusConfig?.enabled.get(), contextValue(enabled)];
		enabled.phone.set(true);
		const phone = [enabled.list.statusConfig?.enabled.get(), contextValue(enabled)];
		enabled.phone.set(false);
		assert.deepStrictEqual({ desktop, phone, restored: [enabled.list.statusConfig?.enabled.get(), contextValue(enabled)] }, {
			desktop: [false, false, true, true],
			phone: [false, false],
			restored: [true, true],
		});
	});

	test('stays off without an assignment and follows the experiment live, including Compact\'s trailing status', async () => {
		const fixture = buildTestSession({
			id: 'setting', title: 'Parent', workspace: 'project', mainChatIsRead: true,
			chats: [{ id: 'child', title: 'Child', status: SessionStatus.NeedsInput, isRead: true }],
		});
		const configuration = new TestExperimentConfigurationService({});
		const { list, context, container } = createList([fixture.session], { enabled: true, collapsed: [fixture.session], configuration });
		const snapshot = () => ({
			enabled: list.statusConfig?.enabled.get(),
			context: context.getContext(container.querySelector<HTMLElement>('.monaco-list')!).getValue<boolean>(SessionsListNestedStatusEnabledContext.key),
			containerClass: !!container.querySelector('.nested-status-enabled'),
			trailingStatus: !!list.getItemRow({ session: fixture.session.resource })?.querySelector('.session-status-edge.visible'),
		});
		const off = snapshot();
		await setNestedStatusSetting(configuration, true);
		assert.deepStrictEqual({ off, on: snapshot() }, {
			off: { enabled: false, context: false, containerClass: false, trailingStatus: false },
			on: { enabled: true, context: true, containerClass: true, trailingStatus: true },
		});
	});

	test('reads no CI for working sessions while its setting is off', async () => {
		const { session } = buildWorkingPullRequestSession('setting-ci');
		const pullRequest = constObservable(upcastPartial<IGitHubPullRequest>({ number: 7, headSha: 'sha7', isDraft: false, state: GitHubPullRequestState.Open }));
		let reads = 0;
		const gitHubService = upcastPartial<IGitHubService>({
			createPullRequestModelReference: () => {
				reads++;
				return { object: upcastPartial<GitHubPullRequestModel>({ pullRequest }), dispose: () => { } };
			},
			createPullRequestCIModelReference: () => ({ object: upcastPartial<GitHubPullRequestCIModel>({ overallStatus: constObservable(GitHubCIOverallStatus.Failure) }), dispose: () => { } }),
		});
		const agentMergeService = upcastPartial<ISessionAgentMergeService>({
			getStateObservable: () => constObservable(undefined),
			getConfigurationObservable: () => constObservable<ISessionAgentMergeConfiguration | undefined>({ enabled: false, actions: defaultAgentMergeConfiguration }),
		});
		// Legacy section status still evaluates CI, but never for working sessions.
		const configuration = new TestConfigurationService({
			[SESSIONS_LIST_NESTED_STATUS_SETTING]: false,
			[SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING]: true,
		});
		const { list } = createList([session], { enabled: true, configuration, gitHubService, agentMergeService });
		const off = reads;
		await setNestedStatusSetting(configuration, true);
		assert.deepStrictEqual({ off, on: { read: reads > 0, failingCI: [...list.statusConfig!.failingCI.get()] } }, {
			off: 0,
			on: { read: true, failingCI: ['setting-ci'] },
		});
	});

	test('resurfaces acknowledged nested status after its setting is turned off and on again', async () => {
		const fixture = buildTestSession({
			id: 'setting-ack', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.NeedsInput }],
		});
		const configuration = new TestConfigurationService({ [SESSIONS_LIST_NESTED_STATUS_SETTING]: true });
		const { list } = createList([fixture.session], { enabled: true, collapsed: [fixture.session], configuration });
		list.setFocusedItem({ session: fixture.session.resource });
		setCollapsedByClick(list, fixture.session, false);
		const acknowledged = summary(list, fixture.session).top;
		await setNestedStatusSetting(configuration, false);
		await setNestedStatusSetting(configuration, true);
		assert.deepStrictEqual({ acknowledged, resurfaced: summary(list, fixture.session).top }, {
			acknowledged: undefined,
			resurfaced: { category: NestedStatusCategory.NeedsInput, count: 1 },
		});
	});

	test('reports the setting\'s experiment trigger in every arm where the list could show nested status', () => {
		const trigger = `config.${SESSIONS_LIST_NESTED_STATUS_SETTING}`;
		const session = buildTestSession({ id: 'trigger', title: 'Parent', workspace: 'project' }).session;
		const triggers = (options: Parameters<typeof createList>[1], configuration: TestConfigurationService) => {
			const telemetryService = new TestExperimentTriggerTelemetryService();
			const fixture = createList([session], { ...options, configuration, telemetryService });
			const before = telemetryService.triggers.filter(name => name === trigger);
			fixture.phone.set(false);
			return { before, desktop: telemetryService.triggers.filter(name => name === trigger) };
		};
		const assigned = (value: boolean) => new TestExperimentConfigurationService({ [SESSIONS_LIST_NESTED_STATUS_SETTING]: value });
		assert.deepStrictEqual({
			treatment: triggers({ enabled: true }, assigned(true)),
			control: triggers({ enabled: true }, assigned(false)),
			phone: triggers({ enabled: true, phone: true }, assigned(true)),
			userConfigured: triggers({ enabled: true }, new TestExperimentConfigurationService({}, { [SESSIONS_LIST_NESTED_STATUS_SETTING]: false })),
			unavailable: triggers({}, assigned(true)),
		}, {
			treatment: { before: [trigger], desktop: [trigger] },
			control: { before: [trigger], desktop: [trigger] },
			phone: { before: [], desktop: [trigger] },
			userConfigured: { before: [], desktop: [] },
			unavailable: { before: [], desktop: [] },
		});
	});

	test('reveals the captured chat identity and returns to the parent for a stale target', () => {
		const fixture = buildTestSession({
			id: 'reveal', title: 'Parent', workspace: 'project', chats: [
				{ id: 'first', title: 'First', status: SessionStatus.NeedsInput },
				{ id: 'second', title: 'Second', status: SessionStatus.InProgress },
			],
		});
		const { list } = createList([fixture.session], { enabled: true, collapsed: [fixture.session] });
		const second = fixture.chats.get('second')!;
		second.status.set(SessionStatus.Error, undefined);
		list.statusConfig!.revealNested(fixture.session, second.chat.resource);
		const revealed = list.getFocusedId();
		const afterReveal = summary(list, fixture.session).top;
		second.isArchived.set(true, undefined);
		list.statusConfig!.revealNested(fixture.session, second.chat.resource);
		assert.deepStrictEqual({ revealed, afterReveal, fallback: list.getFocusedId() }, {
			revealed: `chat:${fixture.session.sessionId}:${second.chat.resource.toString()}`,
			afterReveal: { category: NestedStatusCategory.NeedsInput, count: 1 },
			fallback: fixture.session.resource.toString(),
		});
	});

	test('reveals a capped group member by identity and focuses the header for a stale member', () => {
		const group: ISessionGroup = { id: 'group', name: 'Group', createdAt: 1 };
		const sessions = Array.from({ length: 7 }, (_, index) =>
			buildTestSession({ id: `member-${index}`, title: `Member ${index}`, workspace: 'project' }, Date.now() - index * 1000).session);
		const memberships = new Map(sessions.map(session => [session.sessionId, group.id]));
		const { list } = createList(sessions, { enabled: true, groups: [group], memberships, cappedGroupIds: [group.id] });
		const header = list.getItem({ group: group.id });
		assert.ok(header);
		const headerId = getSessionListItemId(header);
		const target = sessions.find(session => !list.getItem({ session: session.resource }));
		assert.ok(target);
		list.statusConfig!.revealGroupMember(headerId, target.resource);
		const revealed = list.getFocusedId();
		list.statusConfig!.revealGroupMember(headerId, URI.parse('test-session://missing'));
		assert.deepStrictEqual({ revealed, fallback: list.getFocusedId() }, {
			revealed: target.resource.toString(),
			fallback: headerId,
		});
	});

	test('keyboard hover restores focus and closes before navigation', async () => {
		const fixture = buildTestSession({
			id: 'hover', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer' }],
		});
		let shown: IHoverOptions | undefined;
		let focus = false;
		let dismiss: (() => void) | undefined;
		let showCount = 0;
		const actions: string[] = [];
		const hoverService: IHoverService = {
			...NullHoverService,
			showInstantHover: (options, shouldFocus) => {
				showCount++;
				shown = options;
				focus = !!shouldFocus;
				let disposed = false;
				dismiss = () => {
					if (!disposed) {
						disposed = true;
						options.onDidHide?.();
					}
				};
				return { get isDisposed() { return disposed; }, dispose: dismiss };
			},
		};
		const { list, harness } = createList([fixture.session], { enabled: true, hoverService, onChatOpen: () => { actions.push('open'); } });
		const element = list.getItem({ session: fixture.session.resource });
		const row = list.getItemRow({ session: fixture.session.resource });
		assert.ok(element && row);
		const registration = harness.store.add(list.statusConfig!.registerRowHover(element, row, () => ({
			content: 'Details',
			onDidHide: () => actions.push('hide'),
		})));
		list.setFocusedItem({ session: fixture.session.resource });
		list.showFocusedItemHover();
		const opened = { target: shown?.target === row, focus, trap: shown?.trapFocus, sticky: shown?.persistence?.sticky };
		dismiss?.();
		const restored = list.getFocusedId();
		list.showFocusedItemHover();
		list.statusConfig!.openChat(fixture.session, fixture.chats.get('peer')!.chat);
		await Promise.resolve();
		const showsBeforeDisposingRegistration = showCount;
		registration.dispose();
		list.showFocusedItemHover();
		assert.deepStrictEqual({
			opened,
			restored,
			actions,
			originalHoverReused: showCount > showsBeforeDisposingRegistration,
			fallback: harness.commandService.calls.at(-1)?.commandId,
		}, {
			opened: { target: true, focus: true, trap: true, sticky: true },
			restored: fixture.session.resource.toString(),
			actions: ['hide', 'hide', 'open'],
			originalHoverReused: true,
			fallback: undefined,
		});
	});

	test('keyboard hover opens the row hover when nested status is off', () => {
		const fixture = buildTestSession({ id: 'hover-off', title: 'Parent', workspace: 'project' });
		let shown: IHoverOptions | undefined;
		const hoverService: IHoverService = {
			...NullHoverService,
			showInstantHover: options => {
				shown = options;
				return { isDisposed: false, dispose: () => { } };
			},
		};
		const configuration = new TestConfigurationService({ [SESSIONS_LIST_NESTED_STATUS_SETTING]: false });
		const { list, harness } = createList([fixture.session], { enabled: true, configuration, hoverService });
		const element = list.getItem({ session: fixture.session.resource });
		const row = list.getItemRow({ session: fixture.session.resource });
		assert.ok(element && row);
		harness.store.add(list.statusConfig!.registerRowHover(element, row, () => ({ content: 'Details' })));
		list.setFocusedItem({ session: fixture.session.resource });
		list.showFocusedItemHover();
		assert.deepStrictEqual({ target: shown?.target === row, trap: shown?.trapFocus }, { target: true, trap: true });
	});

	test('updates a virtualized session height before scrolling it into view', () => {
		const fixtures = Array.from({ length: 12 }, (_, index) => buildTestSession({
			id: `offscreen-${index}`, title: `Parent ${index}`, workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.InProgress }],
		}, Date.now() - index * 1000));
		const target = fixtures.at(-1)!;
		const { list } = createList(fixtures.map(fixture => fixture.session), {
			enabled: true, collapsed: fixtures.map(fixture => fixture.session), height: 120,
		});
		const updates = list.spyOnHeightUpdates();
		const offscreen = list.getItemRow({ session: target.session.resource }) === undefined;
		target.mainChat.status.set(SessionStatus.NeedsInput, undefined);
		const appliedHeight = updates.getCalls().filter(call => call.args[0] === target.session).at(-1)?.args[1];
		list.revealItem({ session: target.session.resource });
		const row = list.getItemRow({ session: target.session.resource });
		assert.deepStrictEqual({
			offscreen,
			heightApplied: typeof appliedHeight === 'number' && appliedHeight > 30,
			renderedHeight: row && Number.parseFloat(row.style.height),
		}, {
			offscreen: true,
			heightApplied: true,
			renderedHeight: appliedHeight,
		});
	});

	test('does not cache a hidden row height before it is applied', async () => {
		const fixture = buildTestSession({
			id: 'height', title: 'Parent', workspace: 'project',
			chats: [{ id: 'peer', title: 'Peer', status: SessionStatus.InProgress }],
		});
		const { list } = createList([fixture.session], { enabled: true });
		const updates = list.spyOnHeightUpdates();
		list.setHeaderCollapsed('recent', true);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		updates.resetHistory();
		fixture.mainChat.status.set(SessionStatus.NeedsInput, undefined);
		const whileHidden = { top: list.getElementTop(fixture.session), updates: updates.getCalls().filter(call => call.args[0] === fixture.session).length };
		list.setHeaderCollapsed('recent', false);
		await new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
		assert.deepStrictEqual({
			whileHidden,
			revealed: list.getElementTop(fixture.session) !== undefined,
			appliedAfterReveal: updates.getCalls().some(call => call.args[0] === fixture.session),
		}, {
			whileHidden: { top: undefined, updates: 0 },
			revealed: true,
			appliedAfterReveal: true,
		});
	});

	test('opening a collapsed parent still marks the session, not a nested chat, read', async () => {
		const fixture = buildTestSession({
			id: 'read', title: 'Parent', workspace: 'project', mainChatIsRead: false,
			chats: [{ id: 'peer', title: 'Peer', isRead: false }],
		});
		const { list, harness } = createList([fixture.session], { enabled: true, collapsed: [fixture.session] });
		list.openSession(fixture.session);
		await Promise.resolve();
		assert.deepStrictEqual({
			markedSessions: harness.managementService.readSessions.map(session => session.sessionId),
			peerRead: fixture.chats.get('peer')!.isRead.get(),
		}, { markedSessions: ['read'], peerRead: false });
	});
});
