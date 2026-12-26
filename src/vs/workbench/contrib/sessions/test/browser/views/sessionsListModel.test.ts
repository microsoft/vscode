/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IObjectTreeElement, ObjectTreeElementCollapseState } from '../../../../../../base/browser/ui/tree/tree.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { extUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { ChatInteractivity, IChat, ISession, ISessionWorkspace, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { ISessionGroup, SessionGroupTree } from '../../../browser/sessionGroupsService.js';
import { isSessionGroupItem, isSessionItem, isSessionPlaceholder, isSessionSection, isSessionShowMore, SessionListItem, SessionsGrouping, SessionsSorting } from '../../../browser/views/sessionsListCommon.js';
import { GROUPS_SECTION_ID, QUICK_CHATS_SECTION_ID, RECENTLY_UPDATED_SESSION_THRESHOLD_MS, WORKSPACES_SECTION_ID } from '../../../browser/views/sessionsListHelpers.js';
import { SessionsListFilters } from '../../../browser/views/sessionsListFilters.js';
import { buildSessionsListModel, computeRenderValidUntil, EMPTY_SESSIONS_LIST_RENDER_SNAPSHOT, FOUR_DAYS_MS, getSessionListItemId, ISessionsListModelGroups, ISessionsListModelInput, SCOPE_EMPTY_PLACEHOLDER_ID } from '../../../browser/views/sessionsListModel.js';
import { IInboxSessionAttention, InboxNotificationPriority, InboxTab } from '../../../common/sessionAttentionService.js';
import { ISessionComparison, SessionComparisonParticipantRole } from '../../../common/sessionComparison.js';
import { InboxPriorityOrder } from '../../../common/sessionConfig.js';
import { SessionInboxSection } from '../../../common/sessionInbox.js';
import { IRecentSessionWorkspace } from '../../../../../services/sessions/common/sessionWorkspaces.js';
import { EDIT_INBOX_PRIORITIES_COMMAND_ID, HIDE_INBOX_PRIORITIES_HINT_COMMAND_ID } from '../../../common/sessionInboxDecisions.js';

suite('Sessions - SessionsListModel', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime();

	function createSession(id: string, opts?: {
		readonly title?: string;
		readonly workspaceLabel?: string;
		readonly workspaceUri?: URI;
		readonly createdAt?: number;
		readonly updatedAt?: number;
		readonly archived?: boolean;
		readonly external?: boolean;
		readonly quickChat?: boolean;
		readonly status?: SessionStatus;
		readonly isRead?: boolean;
		readonly extraChats?: readonly IChat[];
	}): ISession {
		const resource = URI.parse(`session://test/${id}`);
		const createdAt = new Date(opts?.createdAt ?? NOW - 60_000);
		const updatedAt = new Date(opts?.updatedAt ?? NOW - 60_000);
		const mainChat = upcastPartial<IChat>({
			resource: URI.parse(`chat://test/${id}/main`),
			title: constObservable(opts?.title ?? id),
			createdAt,
			updatedAt: constObservable(updatedAt),
			status: constObservable(opts?.status ?? SessionStatus.Completed),
			isArchived: constObservable(opts?.archived ?? false),
			isRead: constObservable(opts?.isRead ?? true),
			interactivity: constObservable(ChatInteractivity.Full),
		});
		const workspaceUri = opts?.workspaceUri ?? (opts?.workspaceLabel ? URI.parse(`file:///workspaces/${opts.workspaceLabel}`) : undefined);
		const workspace: ISessionWorkspace | undefined = opts?.workspaceLabel && workspaceUri
			? upcastPartial<ISessionWorkspace>({
				label: opts.workspaceLabel,
				uri: workspaceUri,
				folders: [{ root: workspaceUri, workingDirectory: workspaceUri, name: opts.workspaceLabel, description: undefined }],
			})
			: undefined;
		return upcastPartial<ISession>({
			sessionId: id,
			resource,
			providerId: 'test-provider',
			sessionType: 'local',
			environment: 'local',
			title: constObservable(opts?.title ?? id),
			createdAt,
			updatedAt: constObservable(updatedAt),
			status: constObservable(opts?.status ?? SessionStatus.Completed),
			isArchived: constObservable(opts?.archived ?? false),
			isRead: constObservable(opts?.isRead ?? true),
			isExternal: constObservable(opts?.external ?? false),
			isQuickChat: constObservable(opts?.quickChat ?? false),
			workspace: constObservable(workspace),
			mainChat: constObservable(mainChat),
			chats: constObservable([mainChat, ...(opts?.extraChats ?? [])]),
		});
	}

	function createGroups(groups: readonly ISessionGroup[] = [], sessionMemberships = new Map<string, string>(), sectionMemberships = new Map<string, string>()): ISessionsListModelGroups {
		const byId = new Map(groups.map(group => [group.id, group]));
		const tree = new SessionGroupTree(groups);
		return {
			getTree: () => tree,
			getGroup: id => byId.get(id),
			getGroupOfSession: sessionId => sessionMemberships.get(sessionId),
			getGroupOfSection: sectionId => sectionMemberships.get(sectionId),
			getChildIds: groupId => [
				...tree.getSubgroups(groupId).map(group => group.id),
				...[...sectionMemberships].filter(([, parent]) => parent === groupId).map(([sectionId]) => sectionId),
			],
			getSessionIdsInGroup: groupId => [...sessionMemberships].filter(([, id]) => id === groupId).map(([sessionId]) => sessionId),
			getSectionIdsInGroup: groupId => [...sectionMemberships].filter(([, id]) => id === groupId).map(([sectionId]) => sectionId),
		};
	}

	function createInput(overrides: Partial<ISessionsListModelInput> = {}): ISessionsListModelInput {
		const sessions = overrides.sessions ?? [];
		const byResource = new Map(sessions.map(session => [session.resource.toString(), session]));
		const byChatResource = new Map(sessions.flatMap(session => session.chats.get().map(chat => [chat.resource.toString(), session] as const)));
		return {
			now: NOW,
			sessions,
			previousSnapshot: EMPTY_SESSIONS_LIST_RENDER_SNAPSHOT,
			grouping: SessionsGrouping.Workspace,
			sorting: SessionsSorting.Updated,
			separateGroupsAndWorkspaces: false,
			listWorkspaces: undefined,
			listedWorkspaces: [],
			labelWorkspaces: undefined,
			scoped: false,
			hasSessionScope: false,
			appliesScopeFilters: false,
			appliesScopeBarPick: false,
			ignoreEnvironmentExclusions: false,
			hasQuickChatsSection: true,
			listsQuickChats: true,
			quickChatsInTimeGrouping: false,
			offersWorktreeFilter: true,
			excludeArchived: true,
			excludeArchivedIsDefault: false,
			archivedSessionsAvailable: false,
			archivedSectionLabel: 'Done',
			hideSideChats: false,
			groupExternalSessions: false,
			showEmptyDefaultGroups: false,
			someProviderSupportsQuickChats: false,
			workspaceGroupCapped: true,
			sessionGroupLimit: 5,
			expandedMoreFolders: false,
			openWindowSourceFolder: undefined,
			editingGroupId: undefined,
			activeSession: undefined,
			onboardingSession: undefined,
			scopedProviderIds: undefined,
			matchesFilter: () => true,
			matchesInboxScope: () => true,
			hasInboxScope: false,
			scheduledOnly: false,
			scheduledSessionResources: undefined,
			draftsLabel: 'Drafts',
			pendingDraftItems: [],
			pendingSessionMoves: new Map(),
			showNavigationShortcuts: false,
			showAutomations: false,
			showsCanvasesSection: false,
			canvasesSection: undefined,
			pinnedCanvasSections: [],
			isSessionInScope: () => true,
			isSessionPinned: () => false,
			pinnedSectionIds: [],
			headerAliases: new Map(),
			getSortKey: (entry, sorting) => sorting === SessionsSorting.Updated ? entry.updatedAt.get().getTime() : entry.createdAt.getTime(),
			groups: createGroups(),
			sectionOrder: { resolveOrder: ids => [...ids], isPromoted: () => false },
			comparisons: [],
			getComparisonForSession: () => undefined,
			getSessionByResource: resource => byResource.get(resource.toString()),
			getSessionForChatResource: chatResource => byChatResource.get(chatResource.toString()),
			getComparisonConfiguration: () => '',
			getWorkspaceLabel: uri => uri.path.split('/').at(-1) ?? uri.toString(),
			environments: [],
			getProviderEnvironmentId: () => undefined,
			inboxAttention: new Map(),
			getInboxState: () => undefined,
			inboxPriorityOrder: InboxPriorityOrder.HeadStart,
			savedSectionCollapseState: new Map(),
			collapsedSessionResources: new Set(),
			sessionGroupExpansion: new Map(),
			hasFindPattern: false,
			expandForSearch: false,
			collapseStateToRestore: undefined,
			matchesSearch: undefined,
			extUri,
			...overrides,
		};
	}

	function describeNodes(nodes: readonly IObjectTreeElement<SessionListItem>[]): unknown[] {
		return nodes.map(node => {
			const el = node.element;
			const children = node.children ? describeNodes([...node.children]) : undefined;
			if (isSessionSection(el)) {
				return { section: el.id, children };
			}
			if (isSessionGroupItem(el)) {
				return { group: el.group.id, depth: el.depth, ...(el.comparison ? { comparison: el.comparison.id } : {}), children };
			}
			if (isSessionShowMore(el)) {
				return { showMore: el.kind, mode: el.mode, remaining: el.remainingCount };
			}
			if (isSessionPlaceholder(el)) {
				return { placeholder: el.sectionId };
			}
			if (isSessionItem(el)) {
				return children?.length ? { session: el.sessionId, children } : { session: el.sessionId };
			}
			return { other: true };
		});
	}

	test('starts Inbox with the priorities hint, which runs its command and can be hidden', () => {
		const ready = createSession('r1', { status: SessionStatus.NeedsInput, updatedAt: NOW - 500 });
		const build = (inboxPrioritiesHint: boolean) => buildSessionsListModel(createInput({ grouping: SessionsGrouping.Inbox, sessions: [ready], inboxPrioritiesHint })).children;
		const hint = [...build(true)[0].children ?? []][0].element;
		assert.deepStrictEqual({
			withHint: describeNodes(build(true))[0],
			withoutHint: describeNodes(build(false))[0],
			commands: isSessionPlaceholder(hint) ? [hint.notification?.action.id, hint.notification?.dismiss.id] : undefined,
		}, {
			withHint: { section: SessionInboxSection.ReadyForYou, children: [{ placeholder: SessionInboxSection.ReadyForYou }, { session: 'r1' }] },
			withoutHint: { section: SessionInboxSection.ReadyForYou, children: [{ session: 'r1' }] },
			commands: [EDIT_INBOX_PRIORITIES_COMMAND_ID, HIDE_INBOX_PRIORITIES_HINT_COMMAND_ID],
		});
	});

	test('the priorities hint in an empty Inbox has its own identity, apart from the empty state', () => {
		const section = buildSessionsListModel(createInput({ grouping: SessionsGrouping.Inbox, sessions: [], inboxPrioritiesHint: true })).children[0];
		const ids = [...section.children ?? []].map(child => getSessionListItemId(child.element));
		assert.deepStrictEqual({ rows: ids.length, unique: new Set(ids).size }, { rows: 2, unique: 2 });
	});

	test('caps older workspace sections into "+N more" and populates snapshot metadata without DOM', () => {
		const recentA = createSession('a1', { workspaceLabel: 'Alpha', updatedAt: NOW - 10_000 });
		const oldB = createSession('b1', { workspaceLabel: 'Beta', updatedAt: NOW - FOUR_DAYS_MS - 10_000 });
		const oldC = createSession('c1', { workspaceLabel: 'Gamma', updatedAt: NOW - FOUR_DAYS_MS - 20_000 });

		const result = buildSessionsListModel(createInput({
			sessions: [recentA, oldB, oldC],
		}));

		assert.deepStrictEqual({
			tree: describeNodes(result.children),
			topLevelOrder: result.snapshot.topLevelOrder,
			moreFolders: [...result.snapshot.moreFolderSectionIds],
			hiddenSections: result.snapshot.hiddenGroupingSections.map(s => s.id),
		}, {
			tree: [
				{ section: 'workspace:Alpha', children: [{ session: 'a1' }] },
				{ showMore: 'folders', mode: 'more', remaining: 2 },
			],
			topLevelOrder: ['workspace:Alpha'],
			moreFolders: ['workspace:Beta', 'workspace:Gamma'],
			hiddenSections: ['workspace:Beta', 'workspace:Gamma'],
		});
	});

	test('builds Date grouping with custom groups and computes next time boundary', () => {
		const recent = createSession('r1', { updatedAt: NOW - 1_000 });
		const older = createSession('o1', { createdAt: NOW - 20 * 86_400_000, updatedAt: NOW - 20 * 86_400_000 });
		const groupedUpdatedAt = NOW - 20 * 3_600_000;
		const grouped = createSession('g1', { updatedAt: groupedUpdatedAt });
		const group: ISessionGroup = { id: 'grp1', name: 'Focus', createdAt: NOW };

		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Date,
			sessions: [recent, older, grouped],
			groups: createGroups([group], new Map([['g1', 'grp1']])),
		}));

		const expectedBoundary = computeRenderValidUntil([recent, older, grouped], NOW);
		assert.deepStrictEqual({
			tree: describeNodes(result.children),
			topLevelOrder: result.snapshot.topLevelOrder,
			groupDepth: result.snapshot.groupDepths.get('grp1'),
			validUntilIsRecentThreshold: result.snapshot.renderValidUntil === expectedBoundary && expectedBoundary === groupedUpdatedAt + RECENTLY_UPDATED_SESSION_THRESHOLD_MS + 1,
		}, {
			tree: [
				{ group: 'grp1', depth: 0, children: [{ session: 'g1' }] },
				{ section: 'recent', children: [{ session: 'r1' }] },
				{ section: 'older', children: [{ session: 'o1' }] },
			],
			topLevelOrder: ['group:grp1', 'recent', 'older'],
			groupDepth: 0,
			validUntilIsRecentThreshold: true,
		});
	});

	test('builds Inbox grouping with placements and collapses Working when ReadyForYou populates', () => {
		const working = createSession('w1', { status: SessionStatus.InProgress, updatedAt: NOW - 1_000 });
		const ready = createSession('r1', { status: SessionStatus.NeedsInput, updatedAt: NOW - 500 });
		const attention = new Map<string, IInboxSessionAttention>([
			['r1', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n1'], isHistoricalCompletion: false }],
			['w1', { tab: InboxTab.Working, priority: InboxNotificationPriority.Later, notificationIds: [], isHistoricalCompletion: false }],
		]);

		const emptyInbox = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sessions: [working],
			inboxAttention: attention,
		}));

		const populatedInbox = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sessions: [working, ready],
			previousSnapshot: emptyInbox.snapshot,
			inboxAttention: attention,
		}));

		const workingNode = populatedInbox.children.find(child => isSessionSection(child.element) && child.element.id === SessionInboxSection.Working);
		assert.deepStrictEqual({
			emptyTree: describeNodes(emptyInbox.children),
			emptyHadInbox: emptyInbox.snapshot.hadInboxSessions,
			populatedTree: describeNodes(populatedInbox.children),
			populatedHadInbox: populatedInbox.snapshot.hadInboxSessions,
			workingCollapsed: workingNode?.collapsed,
			readySection: populatedInbox.snapshot.inboxPlacements?.get('r1')?.section,
		}, {
			emptyTree: [
				{ section: SessionInboxSection.ReadyForYou, children: [{ placeholder: SessionInboxSection.ReadyForYou }] },
				{ section: SessionInboxSection.Working, children: [{ session: 'w1' }] },
			],
			emptyHadInbox: false,
			populatedTree: [
				{ section: SessionInboxSection.ReadyForYou, children: [{ session: 'r1' }] },
				{ section: SessionInboxSection.Working, children: [{ session: 'w1' }] },
			],
			populatedHadInbox: true,
			workingCollapsed: ObjectTreeElementCollapseState.Collapsed,
			readySection: SessionInboxSection.ReadyForYou,
		});
	});

	test('Inbox tabs show only the selected category without its header and retain pinned sessions', () => {
		const ready = createSession('ready');
		const working = createSession('working', { status: SessionStatus.InProgress });
		const pinned = createSession('pinned');
		const input = createInput({
			grouping: SessionsGrouping.Inbox,
			sessions: [ready, working, pinned],
			isSessionPinned: session => session === pinned,
			savedSectionCollapseState: new Map([[SessionInboxSection.Working, true]]),
			activeSession: ready,
		});
		const build = (inboxSection: ISessionsListModelInput['inboxSection']) => describeNodes(buildSessionsListModel({ ...input, inboxSection }).children);
		assert.deepStrictEqual({
			inbox: build(SessionInboxSection.ReadyForYou),
			working: build(SessionInboxSection.Working),
			empty: build(SessionInboxSection.OnHold),
		}, {
			inbox: [{ section: 'pinned', children: [{ session: 'pinned' }] }, { session: 'ready' }],
			working: [{ section: 'pinned', children: [{ session: 'pinned' }] }, { session: 'working' }],
			empty: [{ section: 'pinned', children: [{ session: 'pinned' }] }, { placeholder: SessionInboxSection.OnHold }],
		});
	});

	test('Inbox tabs retain comparison groups and apply search within the selected category', () => {
		const working = createSession('working', { status: SessionStatus.InProgress });
		const ready = createSession('ready');
		const group: ISessionGroup = { id: 'comparison', name: 'Comparison', createdAt: NOW };
		const comparison: ISessionComparison = {
			id: 'comparison', groupId: group.id, title: 'Comparison', prompt: 'Compare', createdAt: NOW,
			participants: [{
				id: 'attempt', role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'test', sessionTypeId: 'test', label: 'Test' }, sessionResource: working.resource,
			}],
		};
		const input = createInput({
			grouping: SessionsGrouping.Inbox,
			inboxSection: SessionInboxSection.Working,
			sessions: [working, ready],
			groups: createGroups([group], new Map([[working.sessionId, group.id]])),
			comparisons: [comparison],
		});
		assert.deepStrictEqual({
			comparison: describeNodes(buildSessionsListModel(input).children),
			search: describeNodes(buildSessionsListModel({ ...input, comparisons: [], groups: createGroups(), hasFindPattern: true, matchesSearch: () => false }).children),
		}, {
			comparison: [{ group: group.id, depth: 0, comparison: comparison.id, children: [{ session: working.sessionId }] }],
			search: [{ placeholder: SessionInboxSection.Working }],
		});
	});

	test('reports legacy collapse migrations and experiment triggers without mutating input state', () => {
		const archived = createSession('arch', { workspaceLabel: 'Repo', archived: true });
		const external = createSession('ext', { workspaceLabel: 'Repo', external: true });
		const savedCollapse = new Map<string, boolean>([['workspace:Repo', true]]);

		const result = buildSessionsListModel(createInput({
			sessions: [archived, external],
			excludeArchived: true,
			excludeArchivedIsDefault: true,
			savedSectionCollapseState: savedCollapse,
		}));

		assert.deepStrictEqual({
			inputUnchanged: [...savedCollapse.entries()],
			migrations: result.migratedCollapseStateKeys,
			triggers: result.triggers,
		}, {
			inputUnchanged: [['workspace:Repo', true]],
			migrations: [{ from: 'workspace:Repo', to: 'workspace:file:///workspaces/Repo', collapsed: true }],
			triggers: { showArchivedByDefault: true, groupExternalSessions: true },
		});
	});

	test('attaches comparison groups to their originating session and records snapshot maps', () => {
		const caller = createSession('caller', { workspaceLabel: 'Repo', updatedAt: NOW - 5_000 });
		const attempt1 = createSession('att1', { workspaceLabel: 'Repo', updatedAt: NOW - 2_000 });
		const attempt2 = createSession('att2', { workspaceLabel: 'Repo', updatedAt: NOW - 1_000 });
		const cmpGroup: ISessionGroup = { id: 'cmp-group', name: 'Compare', createdAt: NOW - 3_000 };
		const comparison: ISessionComparison = {
			id: 'cmp-1',
			groupId: 'cmp-group',
			title: 'Compare models',
			prompt: 'test',
			createdAt: NOW - 3_000,
			workspace: URI.parse('file:///workspaces/Repo'),
			originatingChatResource: caller.mainChat.get().resource,
			participants: [
				{ id: 'p1', role: SessionComparisonParticipantRole.Attempt, sessionResource: attempt1.resource, harness: { providerId: 'p1', sessionTypeId: 't1', label: 'Harness', modelId: 'm1', modelLabel: 'Model A' } },
				{ id: 'p2', role: SessionComparisonParticipantRole.Attempt, sessionResource: attempt2.resource, harness: { providerId: 'p1', sessionTypeId: 't1', label: 'Harness', modelId: 'm2', modelLabel: 'Model B' } },
			],
		};

		const result = buildSessionsListModel(createInput({
			sessions: [caller, attempt1, attempt2],
			groups: createGroups([cmpGroup], new Map([['att1', 'cmp-group'], ['att2', 'cmp-group']])),
			comparisons: [comparison],
			getComparisonForSession: resource => resource.toString() === attempt1.resource.toString() || resource.toString() === attempt2.resource.toString() ? comparison : undefined,
		}));

		assert.deepStrictEqual({
			tree: describeNodes(result.children),
			parents: [...result.snapshot.comparisonParentSessionIds],
			attached: [...result.snapshot.attachedComparisonSessionIds],
			nested: [...result.snapshot.nestedSessionResources],
			connectors: [...result.snapshot.comparisonParticipantConnectorPositions.entries()],
			labels: [...result.snapshot.comparisonAttemptLabels.entries()],
		}, {
			tree: [
				{
					section: 'workspace:Repo',
					children: [
						{
							session: 'caller',
							children: [
								{
									group: 'cmp-group',
									depth: 1,
									comparison: 'cmp-1',
									children: [
										{ session: 'att1' },
										{ session: 'att2' },
									],
								},
							],
						},
					],
				},
			],
			parents: ['caller'],
			attached: ['att1', 'att2'],
			nested: [caller.resource.toString()],
			connectors: [['att1', 'middle'], ['att2', 'last']],
			labels: [['att1', 'Model A'], ['att2', 'Model B']],
		});
	});

	test('applies resolved scope policy and list-side session scope consistently across filtering, quick chats, and empty placeholder', () => {
		const here = createSession('here', { workspaceLabel: 'Repo', updatedAt: NOW - 2_000 });
		const other = createSession('other', { workspaceLabel: 'Other', updatedAt: NOW - 1_000 });
		const quick = createSession('quick', { quickChat: true, updatedAt: NOW - 500 });
		const observedIgnoreEnvExclusions: boolean[] = [];

		const barQuickOnly = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Workspace,
			sessions: [here, other, quick],
			scoped: true,
			appliesScopeFilters: true,
			appliesScopeBarPick: true,
			ignoreEnvironmentExclusions: true,
			hasQuickChatsSection: true,
			activeSession: other,
			isSessionInScope: session => session.sessionId === 'quick',
			matchesFilter: (_session, ignoreEnvExclusions) => {
				observedIgnoreEnvExclusions.push(ignoreEnvExclusions);
				return true;
			},
			matchesInboxScope: session => session.sessionId === 'quick',
		}));

		const emptySessionScope = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Date,
			sessions: [here],
			hasSessionScope: true,
			isSessionInScope: () => false,
		}));

		const chipsEnvFlag: boolean[] = [];
		const chipsEmpty = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Workspace,
			sessions: [here],
			appliesScopeFilters: true,
			appliesScopeBarPick: true,
			ignoreEnvironmentExclusions: false,
			matchesFilter: (_session, ignoreEnvExclusions) => {
				chipsEnvFlag.push(ignoreEnvExclusions);
				return true;
			},
			matchesInboxScope: () => false,
		}));

		assert.deepStrictEqual({
			barTree: describeNodes(barQuickOnly.children),
			ignoreEnvExclusions: observedIgnoreEnvExclusions,
			chipsEnvFlag,
			chipsTree: describeNodes(chipsEmpty.children),
			emptyTree: describeNodes(emptySessionScope.children),
		}, {
			barTree: [{ section: QUICK_CHATS_SECTION_ID, children: [{ session: 'quick' }] }],
			ignoreEnvExclusions: [true],
			chipsEnvFlag: [false],
			chipsTree: [{ placeholder: SCOPE_EMPTY_PLACEHOLDER_ID }],
			emptyTree: [{ placeholder: SCOPE_EMPTY_PLACEHOLDER_ID }],
		});
	});

	test('renders pinned groups and workspace sections at the top of Pinned while preserving topLevelOrder', () => {
		const grouped = createSession('g1', { workspaceLabel: 'Alpha', updatedAt: NOW - 2_000 });
		const folderSession = createSession('f1', { workspaceLabel: 'Beta', updatedAt: NOW - 1_000 });
		const group: ISessionGroup = { id: 'grp1', name: 'Focus', createdAt: NOW };

		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Workspace,
			sessions: [grouped, folderSession],
			groups: createGroups([group], new Map([['g1', 'grp1']])),
			pinnedSectionIds: ['group:grp1', 'workspace:Beta'],
		}));

		const pinnedNode = result.children.find(child => isSessionSection(child.element) && child.element.id === 'pinned');
		const pinnedSection = pinnedNode && isSessionSection(pinnedNode.element) ? pinnedNode.element : undefined;

		assert.deepStrictEqual({
			tree: describeNodes(result.children),
			topLevelOrder: result.snapshot.topLevelOrder,
			renderedPinned: [...result.snapshot.renderedPinnedHeaderIds],
			summaryIds: pinnedSection?.summarySessions?.map(s => s.sessionId),
		}, {
			tree: [
				{
					section: 'pinned',
					children: [
						{ group: 'grp1', depth: 1, children: [{ session: 'g1' }] },
						{ section: 'workspace:Beta', children: [{ session: 'f1' }] },
					],
				},
			],
			topLevelOrder: ['group:grp1', 'workspace:Beta'],
			renderedPinned: ['group:grp1', 'workspace:Beta'],
			summaryIds: ['g1', 'f1'],
		});
	});

	test('separates Groups and Workspaces sections with muted/spaced header metadata', () => {
		const grouped = createSession('g1', { workspaceLabel: 'Alpha', updatedAt: NOW - 2_000 });
		const inWorkspace = createSession('w1', { workspaceLabel: 'Alpha', updatedAt: NOW - 1_000 });
		const group: ISessionGroup = { id: 'grp1', name: 'Focus', createdAt: NOW };
		const emptyWsUri = URI.parse('file:///workspaces/EmptyWs');
		const alphaWsUri = URI.parse('file:///workspaces/Alpha');

		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Workspace,
			separateGroupsAndWorkspaces: true,
			listWorkspaces: {
				getWorkspace: uri => uri.toString() === emptyWsUri.toString()
					? { uri: emptyWsUri, name: 'EmptyWs', folders: [], owned: true }
					: uri.toString() === alphaWsUri.toString()
						? { uri: alphaWsUri, name: 'Alpha', folders: [], owned: true }
						: undefined,
				getKey: uri => uri.toString(),
				listed: [{ uri: emptyWsUri, name: 'EmptyWs', folders: [], owned: true }],
			},
			sessions: [grouped, inWorkspace],
			groups: createGroups([group], new Map([['g1', 'grp1']])),
		}));

		assert.deepStrictEqual({
			tree: describeNodes(result.children),
			topLevelOrder: result.snapshot.topLevelOrder,
			muted: [...result.snapshot.mutedHeaderIds],
			spaced: [...result.snapshot.spacedHeaderIds],
		}, {
			tree: [
				{
					section: GROUPS_SECTION_ID,
					children: [{ group: 'grp1', depth: 0, children: [{ session: 'g1' }] }],
				},
				{
					section: WORKSPACES_SECTION_ID,
					children: [
						{ section: `workspace:${alphaWsUri.toString()}`, children: [{ session: 'w1' }] },
						{ section: `workspace:${emptyWsUri.toString()}`, children: [{ placeholder: `workspace:${emptyWsUri.toString()}` }] },
					],
				},
			],
			topLevelOrder: ['group:grp1'],
			muted: [GROUPS_SECTION_ID, WORKSPACES_SECTION_ID],
			spaced: [WORKSPACES_SECTION_ID],
		});
	});

	test('resolves header pin and collapse-state aliases into Pinned and section collapse state', () => {
		const alpha = createSession('a1', { workspaceLabel: 'Alpha', updatedAt: NOW - 1_000 });
		const beta = createSession('b1', { workspaceLabel: 'Beta', updatedAt: NOW - 2_000 });

		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Workspace,
			sessions: [alpha, beta],
			pinnedSectionIds: ['workspace:old-alpha'],
			savedSectionCollapseState: new Map([['workspace:old-beta', true]]),
			headerAliases: new Map([
				['workspace:Alpha', { pin: ['workspace:old-alpha'], state: [] }],
				['workspace:Beta', { pin: [], state: ['workspace:old-beta'] }],
			]),
		}));

		const betaNode = result.children.find(child => isSessionSection(child.element) && child.element.id === 'workspace:Beta');
		assert.deepStrictEqual({
			tree: describeNodes(result.children),
			renderedPinned: [...result.snapshot.renderedPinnedHeaderIds],
			betaCollapsed: betaNode?.collapsed,
		}, {
			tree: [
				{ section: 'pinned', children: [{ section: 'workspace:Alpha', children: [{ session: 'a1' }] }] },
				{ section: 'workspace:Beta', children: [{ session: 'b1' }] },
			],
			renderedPinned: ['workspace:Alpha'],
			betaCollapsed: true,
		});
	});

	test('orders Inbox rows using inboxPriorityOrder (HeadStart vs Strict) with NeedsInput always first', () => {
		const needsInputOld = createSession('input', { status: SessionStatus.NeedsInput, updatedAt: NOW - 5 * 86_400_000 });
		const failingOld = createSession('failing', { status: SessionStatus.Completed, updatedAt: NOW - 3 * 86_400_000 });
		const recentLater = createSession('recent', { status: SessionStatus.Completed, updatedAt: NOW - 1_000 });
		const attention = new Map<string, IInboxSessionAttention>([
			['input', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n1'], isHistoricalCompletion: false }],
			['failing', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n2'], isHistoricalCompletion: false }],
			['recent', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Later, notificationIds: ['n3'], isHistoricalCompletion: false }],
		]);

		const headStart = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sorting: SessionsSorting.Updated,
			sessions: [needsInputOld, failingOld, recentLater],
			inboxAttention: attention,
			inboxPriorityOrder: InboxPriorityOrder.HeadStart,
		}));
		const strict = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sorting: SessionsSorting.Updated,
			sessions: [needsInputOld, failingOld, recentLater],
			inboxAttention: attention,
			inboxPriorityOrder: InboxPriorityOrder.Strict,
		}));

		assert.deepStrictEqual({
			headStart: describeNodes(headStart.children),
			strict: describeNodes(strict.children),
		}, {
			headStart: [{ section: SessionInboxSection.ReadyForYou, children: [{ session: 'input' }, { session: 'recent' }, { session: 'failing' }] }],
			strict: [{ section: SessionInboxSection.ReadyForYou, children: [{ session: 'failing' }, { session: 'input' }, { session: 'recent' }] }],
		});
	});

	test('marked sessions rise only within their Inbox section, preserving the order within each tier', () => {
		const sections = ['pinned', 'inbox', 'working', 'held', 'acknowledged', 'archived'];
		const sessions = sections.flatMap(section => ['new', 'old', 'oldest'].map((age, index) => createSession(`${section}-${age}`, {
			updatedAt: NOW - index * 86_400_000,
			status: section === 'working' ? SessionStatus.InProgress : section === 'inbox' && index === 0 ? SessionStatus.NeedsInput : SessionStatus.Completed,
			archived: section === 'archived',
		})));
		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox, sessions, excludeArchived: false,
			highPrioritySessionIds: new Set(sessions.filter(s => !s.sessionId.endsWith('-new')).map(s => s.sessionId)),
			isSessionPinned: s => s.sessionId.startsWith('pinned-'),
			getInboxState: s => s.sessionId.startsWith('held-') ? { kind: 'hold' } : s.sessionId.startsWith('acknowledged-') ? { kind: 'done', activity: '' } : undefined,
		}));
		assert.deepStrictEqual(describeNodes(result.children), [
			'pinned', SessionInboxSection.ReadyForYou, SessionInboxSection.Working, SessionInboxSection.OnHold, SessionInboxSection.Acknowledged, 'archived',
		].map((section, index) => ({ section, children: ['old', 'oldest', 'new'].map(age => ({ session: `${sections[index]}-${age}` })) })));
	});

	test('orders Inbox rows waiting for input by when their oldest pending prompt started waiting, newest first', () => {
		const updatedFirst = createSession('updatedFirst', { status: SessionStatus.NeedsInput, updatedAt: NOW - 1_000 });
		const invokedFirst = createSession('invokedFirst', { status: SessionStatus.NeedsInput, updatedAt: NOW - 5_000 });
		const attention = new Map<string, IInboxSessionAttention>([
			['updatedFirst', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n1'], isHistoricalCompletion: false, needsInputSince: NOW - 60_000 }],
			['invokedFirst', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n2'], isHistoricalCompletion: false, needsInputSince: NOW - 30_000 }],
		]);
		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sessions: [updatedFirst, invokedFirst],
			inboxAttention: attention,
		}));
		assert.deepStrictEqual(describeNodes(result.children), [
			{ section: SessionInboxSection.ReadyForYou, children: [{ session: 'invokedFirst' }, { session: 'updatedFirst' }] },
		]);
	});

	test('orders Inbox comparison groups by the oldest of their participants waiting for input', () => {
		const invokedFirst = createSession('invokedFirst', { status: SessionStatus.NeedsInput, updatedAt: NOW - 5_000 });
		const updatedFirst = createSession('updatedFirst', { status: SessionStatus.NeedsInput, updatedAt: NOW - 1_000 });
		const invokedGroup: ISessionGroup = { id: 'cmp-invoked', name: 'Invoked', createdAt: NOW };
		const updatedGroup: ISessionGroup = { id: 'cmp-updated', name: 'Updated', createdAt: NOW };
		const comparison = (group: ISessionGroup, session: ISession, id: string): ISessionComparison => ({
			id, groupId: group.id, title: id, prompt: 'Compare', createdAt: NOW,
			participants: [{
				id: 'attempt', role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'test', sessionTypeId: 'test', label: 'Test' }, sessionResource: session.resource,
			}],
		});
		const attention = new Map<string, IInboxSessionAttention>([
			['invokedFirst', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n1'], isHistoricalCompletion: false, needsInputSince: NOW - 30_000 }],
			['updatedFirst', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n2'], isHistoricalCompletion: false, needsInputSince: NOW - 60_000 }],
		]);
		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sessions: [invokedFirst, updatedFirst],
			groups: createGroups([invokedGroup, updatedGroup], new Map([['invokedFirst', invokedGroup.id], ['updatedFirst', updatedGroup.id]])),
			comparisons: [comparison(updatedGroup, updatedFirst, 'cmp-u'), comparison(invokedGroup, invokedFirst, 'cmp-i')],
			inboxAttention: attention,
		}));
		assert.deepStrictEqual(describeNodes(result.children), [
			{
				section: SessionInboxSection.ReadyForYou,
				children: [
					{ group: 'cmp-invoked', depth: 0, comparison: 'cmp-i', children: [{ session: 'invokedFirst' }] },
					{ group: 'cmp-updated', depth: 0, comparison: 'cmp-u', children: [{ session: 'updatedFirst' }] },
				],
			},
		]);
	});

	test('lists sessions waiting for input in a Needs your input section below Pinned when needsInputFirst is enabled', () => {
		const pinnedWait = createSession('pinnedWait', { status: SessionStatus.NeedsInput, updatedAt: NOW - 3_000 });
		const waitOld = createSession('waitOld', { status: SessionStatus.NeedsInput, updatedAt: NOW - 1_000, workspaceLabel: 'Alpha' });
		const waitNew = createSession('waitNew', { status: SessionStatus.NeedsInput, updatedAt: NOW - 5_000, workspaceLabel: 'Beta' });
		const done = createSession('done', { updatedAt: NOW - 2_000, workspaceLabel: 'Alpha' });
		const attention = new Map<string, IInboxSessionAttention>([
			['waitOld', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n1'], isHistoricalCompletion: false, needsInputSince: NOW - 60_000 }],
			['waitNew', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n2'], isHistoricalCompletion: false, needsInputSince: NOW - 30_000 }],
		]);
		const input = createInput({
			sessions: [pinnedWait, waitOld, waitNew, done],
			isSessionPinned: session => session === pinnedWait,
			inboxAttention: attention,
		});
		assert.deepStrictEqual({
			enabled: describeNodes(buildSessionsListModel({ ...input, needsInputFirst: true }).children),
			disabled: describeNodes(buildSessionsListModel(input).children),
		}, {
			enabled: [
				{ section: 'pinned', children: [{ session: 'pinnedWait' }] },
				{ section: 'needs-input', children: [{ session: 'waitNew' }, { session: 'waitOld' }] },
				{ section: 'workspace:Alpha', children: [{ session: 'done' }] },
			],
			disabled: [
				{ section: 'pinned', children: [{ session: 'pinnedWait' }] },
				{ section: 'workspace:Alpha', children: [{ session: 'waitOld' }, { session: 'done' }] },
				{ section: 'workspace:Beta', children: [{ session: 'waitNew' }] },
			],
		});
	});

	test('orders waiting Inbox rows by their pending prompt consistently among other attention under Strict and Created sorting', () => {
		const updatedFirst = createSession('updatedFirst', { status: SessionStatus.NeedsInput, updatedAt: NOW - 1_000, createdAt: NOW - 1_000 });
		const invokedFirst = createSession('invokedFirst', { status: SessionStatus.NeedsInput, updatedAt: NOW - 3_000, createdAt: NOW - 3_000 });
		const failing = createSession('failing', { updatedAt: NOW - 2_000, createdAt: NOW - 2_000 });
		const attention = new Map<string, IInboxSessionAttention>([
			['updatedFirst', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n1'], isHistoricalCompletion: false, needsInputSince: NOW - 3_000 }],
			['invokedFirst', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n2'], isHistoricalCompletion: false, needsInputSince: NOW - 1_000 }],
			['failing', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n3'], isHistoricalCompletion: false }],
		]);
		const order = (sorting: SessionsSorting, priorityOrder: InboxPriorityOrder, sessions: readonly ISession[]) =>
			describeNodes(buildSessionsListModel(createInput({
				grouping: SessionsGrouping.Inbox, sorting, sessions, inboxAttention: attention, inboxPriorityOrder: priorityOrder,
			})).children);
		const strict = [{ section: SessionInboxSection.ReadyForYou, children: [{ session: 'invokedFirst' }, { session: 'failing' }, { session: 'updatedFirst' }] }];
		assert.deepStrictEqual({
			headStart: order(SessionsSorting.Updated, InboxPriorityOrder.HeadStart, [updatedFirst, failing, invokedFirst]),
			strict: order(SessionsSorting.Updated, InboxPriorityOrder.Strict, [updatedFirst, failing, invokedFirst]),
			strictReversed: order(SessionsSorting.Updated, InboxPriorityOrder.Strict, [invokedFirst, failing, updatedFirst]),
			created: order(SessionsSorting.Created, InboxPriorityOrder.HeadStart, [updatedFirst, failing, invokedFirst]),
		}, {
			headStart: [{ section: SessionInboxSection.ReadyForYou, children: [{ session: 'invokedFirst' }, { session: 'updatedFirst' }, { session: 'failing' }] }],
			strict,
			strictReversed: strict,
			created: strict,
		});
	});

	test('lists waiting sessions in Needs your input instead of a date section without taking a Recent place', () => {
		const waiting = createSession('waiting', { status: SessionStatus.NeedsInput, updatedAt: NOW - 1_000, workspaceLabel: 'Alpha' });
		const recent = Array.from({ length: 10 }, (_, index) => createSession(`recent${index}`, { updatedAt: NOW - 2_000 - index * 1_000, workspaceLabel: 'Alpha' }));
		const attention = new Map<string, IInboxSessionAttention>([
			['waiting', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n1'], isHistoricalCompletion: false, needsInputSince: NOW - 500 }],
		]);
		const tree = (needsInputFirst: boolean) => describeNodes(buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Date,
			sorting: SessionsSorting.Updated,
			sessions: [waiting, ...recent],
			inboxAttention: attention,
			needsInputFirst,
		})).children);
		assert.deepStrictEqual({
			enabled: tree(true),
			disabled: tree(false),
		}, {
			enabled: [
				{ section: 'needs-input', children: [{ session: 'waiting' }] },
				{ section: 'recent', children: recent.map(session => ({ session: session.sessionId })) },
			],
			disabled: [
				{ section: 'recent', children: [{ session: 'waiting' }, ...recent.slice(0, 9).map(session => ({ session: session.sessionId }))] },
				{ section: 'older', children: [{ session: 'recent9' }] },
			],
		});
	});

	test('lists empty listedWorkspaces with placeholder without capping them behind "+N more"', () => {
		const oldA = createSession('a1', { workspaceLabel: 'Alpha', updatedAt: NOW - FOUR_DAYS_MS - 10_000 });
		const oldB = createSession('b1', { workspaceLabel: 'Beta', updatedAt: NOW - FOUR_DAYS_MS - 20_000 });

		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Workspace,
			sessions: [oldA, oldB],
			// Two workspaces of the same name list in one row, which keeps both to start a session in
			listedWorkspaces: [
				{ label: 'FreshEmpty', uri: URI.file('/FreshEmpty.code-workspace') },
				{ label: 'Product', uri: URI.file('/a/Product.code-workspace') },
				{ label: 'Product', uri: URI.file('/b/Product.code-workspace') },
				// A workspace named like the row of sessions without a workspace, which lists last
				{ label: 'Unknown', uri: URI.file('/Unknown.code-workspace') },
			],
		}));

		assert.deepStrictEqual({
			tree: describeNodes(result.children),
			moreFolders: [...result.snapshot.moreFolderSectionIds],
			listed: result.children.map(node => node.element).filter(isSessionSection).map(section => [section.id, section.listedWorkspaces?.map(uri => uri.path)]),
		}, {
			tree: [
				{ section: 'workspace:Alpha', children: [{ session: 'a1' }] },
				{ section: 'workspace:Beta', children: [{ session: 'b1' }] },
				{ section: 'workspace:FreshEmpty', children: [{ placeholder: 'workspace:FreshEmpty' }] },
				{ section: 'workspace:Product', children: [{ placeholder: 'workspace:Product' }] },
				{ section: 'workspace:Unknown', children: [{ placeholder: 'workspace:Unknown' }] },
			],
			moreFolders: [],
			listed: [
				['workspace:Alpha', undefined],
				['workspace:Beta', undefined],
				['workspace:FreshEmpty', ['/FreshEmpty.code-workspace']],
				['workspace:Product', ['/a/Product.code-workspace', '/b/Product.code-workspace']],
				['workspace:Unknown', ['/Unknown.code-workspace']],
			],
		});
	});

	test('gives a workspace section that lists by label its label\'s one workspace, unless a comparison in it is of another', () => {
		const workspace = (name: string, extra?: Partial<IRecentSessionWorkspace>): IRecentSessionWorkspace => ({ uri: URI.file(`/workspaces/${name}`), name, folders: [URI.file(`/workspaces/${name}`)], owned: true, ...extra });
		const known = [
			workspace('Personal', { icon: 'comment', color: 'charts.blue' }),
			workspace('Fresh'),
			workspace('Repo'),
		];
		// A comparison in a folder that has the managed Repo workspace's name, whose sessions are not available
		const comparisonGroup: ISessionGroup = { id: 'cmp-group', name: 'Compare', createdAt: NOW - 3_000 };
		const comparison: ISessionComparison = {
			id: 'cmp-1',
			groupId: 'cmp-group',
			title: 'Compare models',
			prompt: 'test',
			createdAt: NOW - 3_000,
			workspace: URI.file('/elsewhere/Repo'),
			participants: [{ id: 'p1', role: SessionComparisonParticipantRole.Attempt, sessionResource: URI.parse('session://test/missing'), harness: { providerId: 'p1', sessionTypeId: 't1', label: 'Harness' } }],
		};
		const result = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Workspace,
			sessions: [
				createSession('personal', { workspaceLabel: 'Personal' }),
				createSession('folder', { workspaceLabel: 'vscode' }),
			],
			listedWorkspaces: [
				{ label: 'Fresh', uri: URI.file('/workspaces/Fresh') },
				{ label: 'Repo', uri: URI.file('/workspaces/Repo') },
			],
			groups: createGroups([comparisonGroup]),
			comparisons: [comparison],
			labelWorkspaces: {
				getWorkspace: uri => known.find(candidate => extUri.isEqual(candidate.uri, uri)),
				getKey: uri => extUri.getComparisonKey(uri),
				getSectionWorkspace: sectionId => known.find(candidate => `workspace:${candidate.name}` === sectionId),
			},
		}));

		assert.deepStrictEqual(result.children.map(node => node.element).filter(isSessionSection).map(section => ({ id: section.id, workspace: section.workspace && { ...section.workspace, uri: section.workspace.uri.path } })), [
			{ id: 'workspace:Fresh', workspace: { uri: '/workspaces/Fresh', icon: undefined, color: undefined, known: true } },
			{ id: 'workspace:Personal', workspace: { uri: '/workspaces/Personal', icon: 'comment', color: 'charts.blue', known: true } },
			{ id: 'workspace:Repo', workspace: undefined },
			{ id: 'workspace:vscode', workspace: undefined },
		]);
	});

	test('applies appliesScopeBarPick consistently to Inbox filtering and empty placeholder', () => {
		const ready = createSession('r1', { status: SessionStatus.NeedsInput, updatedAt: NOW - 500 });
		const attention = new Map<string, IInboxSessionAttention>([
			['r1', { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now, notificationIds: ['n1'], isHistoricalCompletion: false }],
		]);

		const hiddenBarPopulated = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sessions: [ready],
			inboxAttention: attention,
			appliesScopeBarPick: false,
			hasInboxScope: true,
			matchesInboxScope: () => false,
		}));

		const hiddenBarEmpty = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sessions: [],
			appliesScopeBarPick: false,
			hasInboxScope: true,
		}));
		const hiddenEmptyPlaceholder = [...(hiddenBarEmpty.children[0]?.children ?? [])][0]?.element;

		const shownBarEmpty = buildSessionsListModel(createInput({
			grouping: SessionsGrouping.Inbox,
			sessions: [ready],
			inboxAttention: attention,
			appliesScopeBarPick: true,
			hasInboxScope: true,
			matchesInboxScope: () => false,
		}));
		const shownEmptyPlaceholder = [...(shownBarEmpty.children[0]?.children ?? [])][0]?.element;

		assert.deepStrictEqual({
			populatedTree: describeNodes(hiddenBarPopulated.children),
			hiddenEmptyLabel: hiddenEmptyPlaceholder && isSessionPlaceholder(hiddenEmptyPlaceholder) ? hiddenEmptyPlaceholder.label : undefined,
			shownEmptyLabel: shownEmptyPlaceholder && isSessionPlaceholder(shownEmptyPlaceholder) ? shownEmptyPlaceholder.label : undefined,
		}, {
			populatedTree: [{ section: SessionInboxSection.ReadyForYou, children: [{ session: 'r1' }] }],
			hiddenEmptyLabel: 'Your inbox is clear',
			shownEmptyLabel: 'No Inbox activity matches this scope.',
		});
	});

	test('lists only the window\'s own chats without a workspace, capped, and all chats without window chats', () => {
		const own = ['o1', 'o2', 'o3', 'o4'].map((id, i) => createSession(id, { quickChat: true, updatedAt: NOW - 1_000 * (i + 1) }));
		const others = ['x1', 'x2'].map(id => createSession(id, { quickChat: true, updatedAt: NOW - 500 }));
		const repo = createSession('r1', { workspaceLabel: 'Repo', updatedAt: NOW - 100 });
		const ownIds = new Set(own.map(session => session.sessionId));
		const input = (windowChats: ISessionsListModelInput['windowChats'], sessions: readonly ISession[] = [...own, ...others, repo]) => createInput({ sessions, sessionGroupLimit: 3, windowChats, someProviderSupportsQuickChats: true });

		assert.deepStrictEqual({
			ownOnly: describeNodes(buildSessionsListModel(input({ isOwn: session => ownIds.has(session.sessionId) })).children),
			noOwn: describeNodes(buildSessionsListModel(input({ isOwn: () => false }, [...others])).children),
			all: describeNodes(buildSessionsListModel(input(undefined)).children),
		}, {
			ownOnly: [
				{ section: QUICK_CHATS_SECTION_ID, children: [{ session: 'o1' }, { session: 'o2' }, { session: 'o3' }, { showMore: 'sessions', mode: 'more', remaining: 1 }] },
				{ section: 'workspace:Repo', children: [{ session: 'r1' }] },
			],
			noOwn: [],
			all: [
				{ section: QUICK_CHATS_SECTION_ID, children: [{ session: 'x1' }, { session: 'x2' }, { session: 'o1' }, { showMore: 'sessions', mode: 'more', remaining: 3 }] },
				{ section: 'workspace:Repo', children: [{ session: 'r1' }] },
			],
		});
	});

	test('a folder window in Agents mode under Show Only lists its own chat without a workspace in Chats', () => {
		const filters = store.add(new SessionsListFilters(store.add(new InMemoryStorageService()), store.add(new NullLogService()), new TestConfigurationService(), upcastPartial<IUriIdentityService>({ extUri })));
		filters.setInboxWorkspace(SessionsListFilters.toLocalInboxWorkspace(URI.parse('file:///workspaces/App')));
		filters.setInboxScopeFixed(true);
		const own = createSession('o1', { quickChat: true, updatedAt: NOW - 1_000 });
		const other = createSession('x1', { quickChat: true, updatedAt: NOW - 500 });
		const app = createSession('a1', { workspaceLabel: 'App', updatedAt: NOW - 2_000 });
		const elsewhere = createSession('e1', { workspaceLabel: 'Elsewhere', updatedAt: NOW - 100 });

		const result = buildSessionsListModel(createInput({
			sessions: [own, other, app, elsewhere],
			someProviderSupportsQuickChats: true,
			appliesScopeBarPick: true,
			matchesInboxScope: session => filters.matchesInboxScope(session),
			windowChats: { isOwn: session => session.sessionId === 'o1' },
		}));

		assert.deepStrictEqual(describeNodes(result.children), [
			{ section: QUICK_CHATS_SECTION_ID, children: [{ session: 'o1' }] },
			{ section: 'workspace:App', children: [{ session: 'a1' }] },
		]);
	});
});

