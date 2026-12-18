/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatSessionArchiveActionWording, ChatSessionArchiveActionWordingSettingId, SESSIONS_MARK_AS_DONE_CONFETTI_SETTING } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { ONBOARDING_TARGET_ATTR } from '../../../../../workbench/contrib/onboarding/browser/spotlight/onboardingTarget.js';
import { SpotlightOverlay } from '../../../../../workbench/contrib/onboarding/browser/spotlight/spotlightOverlay.js';
import { ComponentFixtureContext, defineThemedFixtureGroup } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { ExternalSessionApplicationBadgeMode, SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING, SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SHOW_FROM_SETTING, SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING, SESSIONS_LIST_INBOX_ENABLED_SETTING, SESSIONS_LIST_NESTED_STATUS_SETTING, SESSIONS_WORKSPACES_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionEnvironment, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionComparison, SessionComparisonParticipantRole } from '../../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { getTestSessionResource, getTestWorkspaceFile } from '../../../../../workbench/contrib/sessions/test/common/testSessionBuilder.js';
import { URI } from '../../../../../base/common/uri.js';
// Registers the workspace and group row actions
import '../../../../../workbench/contrib/sessions/browser/workspaceEditor/sessionWorkspaceEditor.contribution.js';
import { ExtUri } from '../../../../../base/common/resources.js';
import { createSessionArchiveTour } from '../../../../../workbench/contrib/sessions/browser/tours/sessionArchiveTour.js';
import { ISessionGroupsService } from '../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { AppearanceCustomizationSettings } from '../../../../../workbench/browser/appearanceCustomization/appearanceCustomizationModel.js';
import { SESSIONS_LIST_INDENT_ITEMS_SETTING, SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING, SessionsGrouping } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { defineSessionsListFixture, ISessionsListFixture, ISessionsListFixtureGroup, ISessionsListFixtureSession, ISessionsListFixtureState } from './sessionsListFixtureUtils.js';
import { InboxNotificationPriority, InboxTab } from '../../../../../workbench/contrib/sessions/common/sessionAttentionService.js';
import { SessionInboxSection } from '../../../../../workbench/contrib/sessions/common/sessionInbox.js';

//#region Data

function releaseWork(...sessions: string[]): ISessionsListFixtureGroup {
	return { id: 'release', name: 'Release work', sessions };
}

const NESTED_CHAT_SESSION: ISessionsListFixtureSession = {
	id: 'a',
	title: 'HTTP Client Retry Plan',
	workspace: 'vscode-tools',
	minutesAgo: 2,
	mainChatMinutesAgo: 7,
	chats: [
		{ id: 'task-a', title: 'Task A', minutesAgo: 18 },
		{ id: 'task-b', title: 'Task B', minutesAgo: 43 },
	],
};
/** An unread session whose unread nested chats show nested status, followed by a read session. */
const NESTED_STATUS_HIERARCHY_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{
		id: 'follow-ups',
		title: 'Harvest follow-ups',
		workspace: 'vscode',
		minutesAgo: 2,
		isRead: false,
		chats: [
			{ id: 'menu', title: 'New Group menu', minutesAgo: 5, isRead: false },
			{ id: 'picker', title: 'Color picker focus', minutesAgo: 9, isRead: false },
		],
	},
	{ id: 'selection', title: 'Preserve session selection', workspace: 'vscode', minutesAgo: 30 },
];
/** Two sessions whose nested chats form separate hierarchies, followed by a session without chats. */
const NESTED_CHAT_HIERARCHY_SESSIONS: readonly ISessionsListFixtureSession[] = [
	NESTED_CHAT_SESSION,
	{
		id: 'b',
		title: 'Session Persistence Cleanup',
		workspace: 'vscode-tools',
		minutesAgo: 9,
		mainChatMinutesAgo: 12,
		chats: [
			{ id: 'audit', title: 'Audit stored state', minutesAgo: 25 },
			{ id: 'migrate', title: 'Migrate old entries', minutesAgo: 51 },
		],
	},
	{ id: 'c', title: 'Update onboarding copy', workspace: 'vscode-tools', minutesAgo: 64 },
];
const BAKEOFF_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'attempt-one', title: 'First attempt', workspace: 'vscode', status: SessionStatus.InProgress },
	{ id: 'attempt-two', title: 'Second attempt', workspace: 'vscode', status: SessionStatus.InProgress },
];
const BAKEOFF_COMPARISON: ISessionComparison = {
	id: 'bakeoff',
	groupId: 'bakeoff',
	title: 'Improve session navigation',
	prompt: 'Improve session navigation',
	createdAt: 1,
	participants: BAKEOFF_SESSIONS.map((session, index) => ({
		id: session.id,
		role: SessionComparisonParticipantRole.Attempt,
		sessionResource: getTestSessionResource(session.id),
		harness: { providerId: 'local', sessionTypeId: 'copilot', label: 'Copilot', modelLabel: index === 0 ? 'Claude Opus 5' : 'GPT-5.4' },
	})),
};
const ARCHIVED_CHAT_SESSION: ISessionsListFixtureSession = {
	id: 'nested-archive',
	title: 'Investigate session persistence',
	workspace: 'vscode',
	minutesAgo: 2,
	chats: [
		{ id: 'active', title: 'Compare provider state', canArchive: true },
		{ id: 'archived', title: 'Previous persistence approach', isArchived: true, canArchive: true },
	],
};
const NEW_NESTED_CHAT_SESSION: ISessionsListFixtureSession = {
	id: 'nested-new',
	title: 'Investigate session persistence',
	workspace: 'vscode',
	minutesAgo: 2,
	chats: [
		{ id: 'new', title: 'New Chat', status: SessionStatus.Untitled, canArchive: true },
	],
};
const NESTED_CHAT_APPROVAL_SESSION: ISessionsListFixtureSession = {
	id: 'a',
	title: 'HTTP Client Retry Plan',
	workspace: 'vscode-tools',
	minutesAgo: 2,
	status: SessionStatus.NeedsInput,
	approvalCommand: 'yarn workspace @vscode-tools/server build --watch',
	chats: [
		{ id: 'task-a', title: 'Task A', status: SessionStatus.NeedsInput, approvalCommand: 'yarn workspace @vscode-tools/server build' },
		{ id: 'task-b', title: 'Task B' },
		{ id: 'task-c', title: 'Task C', status: SessionStatus.NeedsInput, approvalCommand: 'npm run test:integration -- --grep "retry"' },
	],
};
const COMPACT_NESTED_CHAT_PRIMARY_ACTION_SESSION: ISessionsListFixtureSession = {
	id: 'nested-primary-action',
	title: 'Move chats',
	workspace: 'vscode',
	workspaceFolders: ['vscode', 'vscode-tools'],
	minutesAgo: 2,
	chats: [
		{ id: 'review', title: 'Review chat transfer', workspace: 'vscode', canArchive: true },
	],
};
const GROUPED_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'a', title: 'Fix authentication redirect loop', workspace: 'vscode', minutesAgo: 12, changesSummary: { files: 4, additions: 132, deletions: 18 } },
	{ id: 'b', title: 'Add reconnect backoff', workspace: 'agent-host-protocol', minutesAgo: 64 },
	{ id: 'c', title: 'Update onboarding copy', workspace: 'vscode-docs', minutesAgo: 180 },
];
const EXTERNAL_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'regular', title: 'Update onboarding copy', workspace: 'vscode', minutesAgo: 10 },
	{ id: 'external-repo', title: 'Add retry diagnostics', workspace: 'vscode', application: 'github/cli', minutesAgo: 15, isExternal: true, supportsMultipleChats: true },
	{ id: 'external-directory', title: 'Investigate authentication report', workspace: 'vscode', application: 'slack', minutesAgo: 30, isExternal: true, supportsMultipleChats: true },
	{ id: 'done', title: 'Prepare release notes', workspace: 'vscode', application: 'github/autopilot', minutesAgo: 60, isExternal: true, isArchived: true },
];
const EXTERNAL_QUICK_CHAT_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'regular', title: 'Explain the retry policy', isQuickChat: true, minutesAgo: 10 },
	{ id: 'external-cli', title: 'Summarize the release checklist', isQuickChat: true, application: 'github/cli', minutesAgo: 15, isExternal: true },
	{ id: 'external-slack', title: 'Draft a reply to the support thread', isQuickChat: true, application: 'slack', minutesAgo: 30, isExternal: true },
];
const COLLAPSED_SECTION_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'grouped-unread', title: 'Unread session in the group only', workspace: 'vscode', minutesAgo: 12, isRead: false },
	{ id: 'workspace-read', title: 'Read session in the workspace', workspace: 'vscode', minutesAgo: 24 },
	{ id: 'workspace-unread', title: 'Unread session in the workspace', workspace: 'vscode-docs', minutesAgo: 36, isRead: false },
];
const COLLAPSED_NEEDS_INPUT_SESSIONS: readonly ISessionsListFixtureSession[] = [
	...COLLAPSED_SECTION_SESSIONS,
	{ id: 'grouped-needs-input', title: 'Needs input in the group only', workspace: 'vscode', minutesAgo: 48, status: SessionStatus.NeedsInput },
	{ id: 'workspace-needs-input', title: 'Needs input in the workspace', workspace: 'vscode-docs', minutesAgo: 60, status: SessionStatus.NeedsInput },
];
const COLLAPSED_CI_FAILURE_SESSIONS: readonly ISessionsListFixtureSession[] = [
	...COLLAPSED_SECTION_SESSIONS,
	{ id: 'grouped-failing-ci', title: 'CI failure in the group only', workspace: 'vscode', minutesAgo: 48, hasFailingCI: true },
	{ id: 'workspace-failing-ci', title: 'CI failure in the workspace', workspace: 'vscode-docs', minutesAgo: 60, hasFailingCI: true },
];
const COMPACT_RENAME_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'terminal-confirmation', title: 'Terminal confirmation UX ideas', workspace: 'vscode', minutesAgo: 2, chats: [{ id: 'peer', title: 'hi' }] },
	{ id: 'folder-worktree', title: 'Folder vs Worktree sessions', workspace: 'vscode', minutesAgo: 8 },
];
const UNREAD_STATUS_ICON_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'workspace-less', title: 'Fix worktree workspace mapping', isQuickChat: true, minutesAgo: 1, isRead: false },
	{ id: 'workspace', title: 'Fix VS Code #331780', workspace: 'vscode', minutesAgo: 2, isRead: false },
];
const COMPACT_NEEDS_INPUT_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{
		id: 'question',
		title: 'Choose the authentication migration',
		workspace: 'vscode',
		minutesAgo: 2,
		status: SessionStatus.NeedsInput,
		description: 'Which compatibility strategy should I use for existing authentication extensions and older remote clients?',
	},
	{ id: 'approval', title: 'Publish the release branch', workspace: 'vscode', minutesAgo: 5, status: SessionStatus.NeedsInput, approvalCommand: 'git push origin release/1.139' },
	{ id: 'completed', title: 'Update onboarding copy', workspace: 'vscode', minutesAgo: 12 },
];

/** Sessions for the custom group fixtures. */
const GROUP_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'auth', title: 'Fix authentication redirect loop', workspace: 'vscode', minutesAgo: 12, changesSummary: { files: 4, additions: 132, deletions: 18 } },
	{ id: 'backoff', title: 'Add reconnect backoff', workspace: 'agent-host-protocol', minutesAgo: 64 },
	{ id: 'flaky', title: 'Investigate flaky smoke test', workspace: 'vscode', minutesAgo: 20, status: SessionStatus.InProgress, description: 'Running the smoke tests' },
	{ id: 'guide', title: 'Refresh the getting started guide', workspace: 'vscode-docs', minutesAgo: 90 },
	{ id: 'copy', title: 'Update onboarding copy', workspace: 'vscode-docs', minutesAgo: 180 },
];
const STICKY_SHOW_LESS_SESSIONS: readonly ISessionsListFixtureSession[] = Array.from({ length: 20 }, (_, index) => ({
	...GROUP_SESSIONS[index % GROUP_SESSIONS.length],
	id: `session-${index}`,
	minutesAgo: index * 10,
	status: SessionStatus.Completed,
}));
const RELEASE_GROUP: ISessionsListFixtureGroup = { id: 'release', name: 'Release work', sessions: ['auth', 'backoff'] };
const TRIAGE_GROUP: ISessionsListFixtureGroup = { id: 'triage', name: 'Triage', sessions: ['flaky'] };
const DOCS_GROUP: ISessionsListFixtureGroup = { id: 'docs', name: 'Docs refresh', sessions: ['guide'] };
const EMPTY_GROUP: ISessionsListFixtureGroup = { id: 'later', name: 'Later' };

/** Sessions for the nested custom group fixtures. */
const NESTED_GROUP_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'notes', title: 'Draft the release notes', workspace: 'vscode-docs', minutesAgo: 8 },
	{ id: 'auth', title: 'Fix authentication redirect loop', workspace: 'vscode', minutesAgo: 12, changesSummary: { files: 4, additions: 132, deletions: 18 } },
	{ id: 'cve', title: 'Patch the URL parser vulnerability', workspace: 'vscode', minutesAgo: 5, status: SessionStatus.NeedsInput, description: 'Which advisory should the fix reference?' },
	{ id: 'flaky', title: 'Investigate flaky smoke test', workspace: 'vscode', minutesAgo: 20 },
	{ id: 'guide', title: 'Refresh the getting started guide', workspace: 'vscode-docs', minutesAgo: 90 },
];
/** Release work holds Hotfixes, which holds Urgent, and an empty Docs subgroup; Triage is top-level. */
const NESTED_GROUPS: readonly ISessionsListFixtureGroup[] = [
	{ id: 'release', name: 'Release work', sessions: ['notes'] },
	{ id: 'hotfixes', name: 'Hotfixes', parent: 'release', sessions: ['auth'] },
	{ id: 'urgent', name: 'Urgent', parent: 'hotfixes', sessions: ['cve'] },
	{ id: 'docs', name: 'Docs', parent: 'release' },
	{ id: 'triage', name: 'Triage', sessions: ['flaky'] },
];
/** Five levels of groups with long names, each holding one session. */
const DEEP_GROUP_NAMES = ['Platform reliability', 'Authentication and accounts', 'Token refresh regressions', 'Windows credential manager', 'Follow-ups after the credential manager hotfix'];
const DEEP_GROUP_SESSIONS: readonly ISessionsListFixtureSession[] = DEEP_GROUP_NAMES.map((_, index) => ({ id: `deep-${index}`, title: `Investigate level ${index + 1} of the token refresh failure`, workspace: 'vscode', minutesAgo: 5 + index }));
const DEEP_GROUPS: readonly ISessionsListFixtureGroup[] = DEEP_GROUP_NAMES.map((name, index) => ({ id: `level-${index}`, name, parent: index === 0 ? undefined : `level-${index - 1}`, sessions: [`deep-${index}`] }));

/** Environments of the repository grouping fixtures; sessions name them as their provider. */
const REPOSITORY_ENVIRONMENTS: readonly ISessionEnvironment[] = [
	{ id: 'local', label: 'This Computer' },
	{ id: 'cloud', label: 'Cloud' },
	{ id: 'devbox', label: 'devbox' },
];
/** Sessions of the repository grouping fixtures, in several environments and repositories. */
const REPOSITORY_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'cloud-auth', title: 'Fix authentication redirect loop', workspace: 'microsoft/vscode', repository: 'microsoft/vscode', environment: 'cloud', providerId: 'cloud', minutesAgo: 5, changesSummary: { files: 4, additions: 132, deletions: 18 } },
	{ id: 'local-backoff', title: 'Add reconnect backoff', workspace: 'vscode', repository: 'microsoft/vscode', minutesAgo: 12 },
	{ id: 'devbox-tests', title: 'Investigate flaky integration tests', workspace: 'vscode [devbox]', repository: 'microsoft/vscode', environment: 'devbox', providerId: 'devbox', minutesAgo: 20 },
	{ id: 'fork-notes', title: 'Port the release notes fix', workspace: 'vscode', repository: 'contoso/vscode', minutesAgo: 35 },
	{ id: 'docs-guide', title: 'Refresh the getting started guide', workspace: 'vscode-docs', repository: 'microsoft/vscode-docs', environment: 'cloud', providerId: 'cloud', minutesAgo: 50 },
	{ id: 'scratch', title: 'Prototype a settings parser', workspace: 'scratch', minutesAgo: 70 },
];

/** The query of the search fixtures, whose words are in another order and case than in the titles it matches. */
const SEARCH_QUERY = 'macos terminal';
/**
 * Sessions that {@link SEARCH_QUERY} finds by their title, a chat, their branch, or a pull request, and two that it
 * hides. The session it finds by a chat has a second chat that it hides.
 */
const SEARCH_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{ id: 'flaky', title: 'Fix flaky terminal tests on macOS', workspace: 'vscode', minutesAgo: 5 },
	{ id: 'websocket', title: 'Refactor websocket transport', workspace: 'vscode', minutesAgo: 12 },
	{
		id: 'crash',
		title: 'Investigate macOS renderer crash',
		workspace: 'vscode',
		minutesAgo: 20,
		chats: [
			{ id: 'dump', title: 'Review the terminal crash dump' },
			{ id: 'regression', title: 'Write a regression test' },
		],
	},
	{ id: 'build', title: 'Speed up the macOS build', workspace: 'vscode', branch: 'fix/terminal-flake', minutesAgo: 45 },
	{ id: 'sdk', title: 'Hello world sample for the SDK', workspace: 'copilot-sdk', minutesAgo: 60 },
	{ id: 'guide', title: 'Update the setup guide', workspace: 'vscode-docs', repository: 'microsoft/vscode-docs', pullRequest: { number: 4242, title: 'Document macOS terminal setup' }, minutesAgo: 90 },
];
/** Sessions in two `microsoft` repositories, one with a done chat that shows on its own row, and a session in a fork. */
const REPOSITORY_SEARCH_SESSIONS: readonly ISessionsListFixtureSession[] = [
	{
		id: 'auth',
		title: 'Fix authentication redirect loop',
		workspace: 'vscode',
		repository: 'microsoft/vscode',
		minutesAgo: 10,
		chats: [{ id: 'notes', title: 'Draft the release notes', isArchived: true, canArchive: true }],
	},
	{ id: 'guide', title: 'Refresh the getting started guide', workspace: 'vscode-docs', repository: 'microsoft/vscode-docs', minutesAgo: 40 },
	{ id: 'fork', title: 'Port the release notes fix', workspace: 'vscode-fork', repository: 'contoso/vscode', minutesAgo: 70 },
];

//#endregion

//#region Feature overlays

function showArchiveOnboarding(sessionId: string, wording: ChatSessionArchiveActionWording) {
	return ({ list, container, sessions }: ISessionsListFixture, { disposableStore }: ComponentFixtureContext): void => {
		const reveal = disposableStore.add(list.revealArchiveAction(sessions.get(sessionId)!.session));
		const target = container.querySelector<HTMLElement>(`[${ONBOARDING_TARGET_ATTR}="${CSS.escape(reveal.targetId)}"]`);
		if (!target) {
			throw new Error('Expected the production session archive action.');
		}
		const step = createSessionArchiveTour(reveal.targetId, wording, async () => { }).presentation.payload.steps[0];
		const overlay = disposableStore.add(new SpotlightOverlay(container));
		const finish = () => {
			overlay.hide();
			reveal.dispose();
		};
		disposableStore.add(overlay.onDidClickNext(finish));
		disposableStore.add(overlay.onDidSkip(finish));
		overlay.show(target, {
			title: step.title,
			description: step.description,
			stepIndex: 0,
			stepCount: 1,
			canGoBack: false,
			isLastStep: true,
			nextButtonLabel: step.nextButtonLabel,
		}, {
			placement: step.placement,
			advanceOnTargetClick: step.advanceOnTargetClick,
			hideNext: step.hideNext,
		});
	};
}

const ONBOARDING_FRAME = { width: 760, height: 420 };
/** Room beside and below the list for an open context menu. */
const CONTEXT_MENU_FRAME = { width: 480, height: 320 };

/** Group by Workspace with groups and workspaces separate: custom groups, workspaces with their icons and colors, and a session in a folder of its own. */
const SEPARATE_GROUPS_AND_WORKSPACES_STATE: ISessionsListFixtureState = {
	sessions: [
		{ id: 'pinned', title: 'Pinned investigation', workspace: 'vscode', pinned: true },
		{ id: 'chat', title: 'What does the agents window do?', isQuickChat: true, minutesAgo: 5 },
		{ id: 'release-notes', title: 'Draft the release notes', workspace: 'vscode', minutesAgo: 8 },
		{ id: 'triage', title: 'Triage new issues', workspace: 'vscode', status: SessionStatus.NeedsInput, minutesAgo: 12 },
		{ id: 'agents', title: 'Add the Workspace editor', workspace: 'Agents', workspaceFolders: ['vscode', 'vscode-docs'], workspaceFile: 'Agents', status: SessionStatus.InProgress, minutesAgo: 2 },
		{ id: 'agents-tests', title: 'Write the grouping tests', workspace: 'Agents', workspaceFolders: ['vscode', 'vscode-docs'], workspaceFile: 'Agents', minutesAgo: 20 },
		{ id: 'site', title: 'Update the docs site', workspace: 'Docs site', workspaceFolders: ['vscode-docs'], workspaceFile: 'Docs site', minutesAgo: 30 },
		{ id: 'tools', title: 'Fix the build script', workspace: 'vscode-tools', minutesAgo: 45 },
	],
	groups: [
		{ id: 'release', name: 'Release work', color: 'terminal.ansiMagenta', sessions: ['release-notes'] },
		{ id: 'triage', name: 'Triage', sessions: ['triage'] },
	],
	workspaces: [
		{ uri: getTestWorkspaceFile('Agents'), name: 'Agents', folders: [URI.file('/home/user/projects/vscode'), URI.file('/home/user/projects/vscode-docs')], owned: true, icon: 'rocket', color: 'terminal.ansiGreen' },
		{ uri: getTestWorkspaceFile('Docs site'), name: 'Docs site', folders: [URI.file('/home/user/projects/vscode-docs')], owned: true, icon: 'book', color: '#ff8800' },
		{ uri: getTestWorkspaceFile('Empty'), name: 'Empty', folders: [URI.file('/home/user/projects/notes')], owned: true },
	],
	// Tall enough for every row, down to the Empty workspace's placeholder and the folder's row
	view: { grouping: SessionsGrouping.Workspace, separateGroupsAndWorkspaces: true, height: 820 },
};

/** Group by Workspace with workspaces on: sessions in two folders, and the AB workspace just created, without sessions. */
const NEW_EMPTY_WORKSPACE_STATE: ISessionsListFixtureState = {
	sessions: [
		{ id: 'tools', title: 'Fix the build script', workspace: 'vscode-tools', minutesAgo: 5 },
		{ id: 'docs', title: 'Update the docs site', workspace: 'vscode-docs', minutesAgo: 30 },
	],
	workspaces: [
		{ uri: getTestWorkspaceFile('AB'), name: 'AB', folders: [URI.file('/home/user/projects/alpha'), URI.file('/home/user/projects/beta')], owned: true },
	],
	settings: { [SESSIONS_WORKSPACES_ENABLED_SETTING]: true },
	view: { grouping: SessionsGrouping.Workspace, separateGroupsAndWorkspaces: false, height: 360 },
};

//#endregion

export default defineThemedFixtureGroup({ path: 'sessions/' }, {
	SessionsList_SeparateGroupsAndWorkspaces: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		header: { navigationShortcuts: true },
	}, { additionalThemes: ['darkHighContrast', 'lightHighContrast'] }),
	// The same with the navigation rows as sections of the tree
	SessionsList_SeparateGroupsAndWorkspaces_TreeNavigation: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		header: { navigationShortcuts: false },
	}),
	// Group by Workspace with the option off: the custom groups among the workspace sections, in both sidebar layouts
	SessionsList_SeparateGroupsAndWorkspaces_Off: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		view: { ...SEPARATE_GROUPS_AND_WORKSPACES_STATE.view, separateGroupsAndWorkspaces: false },
		header: { navigationShortcuts: true },
	}),
	SessionsList_SeparateGroupsAndWorkspaces_Off_TreeNavigation: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		view: { ...SEPARATE_GROUPS_AND_WORKSPACES_STATE.view, separateGroupsAndWorkspaces: false },
		header: { navigationShortcuts: false },
	}),
	// Group by Workspace with the option off: sessions created in the AB workspace list under AB, apart from those of its first
	// folder, though an agent host session's label is its first folder's
	SessionsList_SeparateGroupsAndWorkspaces_Off_WorkspaceFile: defineSessionsListFixture({
		sessions: [
			{ id: 'ab-worktree', title: 'Reply with exactly OK', workspace: 'alpha', workspaceFolders: ['alpha', 'beta'], workspaceFile: 'AB', recordedWorkspaceName: 'AB', minutesAgo: 1 },
			{ id: 'ab-branch', title: 'Add the shared types', workspace: 'alpha', workspaceFolders: ['alpha', 'beta'], workspaceFile: 'AB', recordedWorkspaceName: 'AB', minutesAgo: 2 },
			{ id: 'alpha', title: 'Fix the alpha build', workspace: 'alpha', minutesAgo: 3 },
		],
		view: { grouping: SessionsGrouping.Workspace, separateGroupsAndWorkspaces: false, height: 360 },
		header: { navigationShortcuts: true },
	}),
	// Group by Workspace with the option off: a workspace just created, without sessions, lists among the folders, in both sidebar layouts
	SessionsList_SeparateGroupsAndWorkspaces_Off_EmptyWorkspace: defineSessionsListFixture({ ...NEW_EMPTY_WORKSPACE_STATE, header: { navigationShortcuts: true } }),
	SessionsList_SeparateGroupsAndWorkspaces_Off_EmptyWorkspace_TreeNavigation: defineSessionsListFixture({ ...NEW_EMPTY_WORKSPACE_STATE, header: { navigationShortcuts: false } }),
	// The same with the option on, under Workspaces
	SessionsList_SeparateGroupsAndWorkspaces_EmptyWorkspace: defineSessionsListFixture({ ...NEW_EMPTY_WORKSPACE_STATE, view: { ...NEW_EMPTY_WORKSPACE_STATE.view, separateGroupsAndWorkspaces: true }, header: { navigationShortcuts: true } }),
	// The context menu of the list's empty space, the sessions header's New menu with New Workspace... and New Group..., in both sidebar layouts
	SessionsList_EmptySpaceContextMenu: defineSessionsListFixture({ ...NEW_EMPTY_WORKSPACE_STATE, frame: { ...CONTEXT_MENU_FRAME, height: 560 }, header: { navigationShortcuts: true }, interaction: { emptySpaceContextMenu: true } }),
	SessionsList_EmptySpaceContextMenu_TreeNavigation: defineSessionsListFixture({ ...NEW_EMPTY_WORKSPACE_STATE, frame: { ...CONTEXT_MENU_FRAME, height: 480 }, header: { navigationShortcuts: false }, interaction: { emptySpaceContextMenu: true } }),
	// A workspace row's context menu: Open in Editor Window, Edit Workspace... and Remove Workspace...
	SessionsList_SeparateGroupsAndWorkspaces_WorkspaceContextMenu: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		frame: { ...CONTEXT_MENU_FRAME, height: 820 },
		interaction: { contextMenu: { workspace: new ExtUri(() => true).getComparisonKey(getTestWorkspaceFile('Agents')) } },
	}),
	// A custom group's context menu: Edit Group... in place of Rename, Change Icon and Change Color
	SessionsList_SeparateGroupsAndWorkspaces_GroupContextMenu: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		frame: { ...CONTEXT_MENU_FRAME, height: 820 },
		settings: { [AppearanceCustomizationSettings.ENABLED]: false },
		interaction: { contextMenu: { group: 'release' } },
	}),
	// With Appearance enabled, the same group offers a single Edit Appearance... entry point.
	SessionsList_SeparateGroupsAndWorkspaces_GroupAppearanceContextMenu: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		frame: { ...CONTEXT_MENU_FRAME, height: 820 },
		settings: { [AppearanceCustomizationSettings.ENABLED]: true },
		interaction: { contextMenu: { group: 'release' } },
	}),
	// The pointer over the Workspaces header: its twistie after the label and its actions on the right
	SessionsList_SeparateGroupsAndWorkspaces_HoveredWorkspacesHeader: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		header: { navigationShortcuts: true },
		interaction: { hovered: { section: 'workspaces' } },
	}),
	// The pointer over a workspace without sessions: no New Session, which would have no session to start like
	SessionsList_SeparateGroupsAndWorkspaces_HoveredEmptyWorkspace: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		header: { navigationShortcuts: true },
		interaction: { hovered: { workspace: new ExtUri(() => true).getComparisonKey(getTestWorkspaceFile('Empty')) } },
	}),
	// The Docs site workspace pinned by its label while not separate, which lists only its sessions: pinned with groups and
	// workspaces separate too
	SessionsList_SeparateGroupsAndWorkspaces_PinnedByLabel: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		header: { navigationShortcuts: true },
		pinnedSections: ['workspace:Docs site'],
		view: { ...SEPARATE_GROUPS_AND_WORKSPACES_STATE.view, expanded: [{ section: 'pinned' }] },
	}),
	// The Agents workspace pinned under the file it had before a rename: pinned under its new file
	SessionsList_SeparateGroupsAndWorkspaces_PinnedBeforeRename: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		workspaces: SEPARATE_GROUPS_AND_WORKSPACES_STATE.workspaces!.map(workspace => workspace.name === 'Agents' ? { ...workspace, previousUris: [getTestWorkspaceFile('Agents (old)')] } : workspace),
		header: { navigationShortcuts: true },
		pinnedSections: [`workspace:${new ExtUri(() => true).getComparisonKey(getTestWorkspaceFile('Agents (old)'))}`],
		view: { ...SEPARATE_GROUPS_AND_WORKSPACES_STATE.view, expanded: [{ section: 'pinned' }] },
	}),
	// The keyboard on a workspace row
	SessionsList_SeparateGroupsAndWorkspaces_FocusedWorkspace: defineSessionsListFixture({
		...SEPARATE_GROUPS_AND_WORKSPACES_STATE,
		header: { navigationShortcuts: true },
		settings: {
			[SESSIONS_LIST_INDENT_ITEMS_SETTING]: true,
			'workbench.tree.renderIndentGuides': 'always',
		},
		// The fixtures compare paths without case, as the row ids do
		interaction: { focused: { workspace: new ExtUri(() => true).getComparisonKey(getTestWorkspaceFile('Agents')) } },
	}, {
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The focused, expanded Agents workspace has a green guide beside its sessions. Other workspace and group guides remain neutral, and the workspace retains its keyboard focus outline.'],
	}),

	SessionsList_Inbox: defineSessionsListFixture({
		header: { navigationShortcuts: true },
		settings: { [SESSIONS_LIST_INBOX_ENABLED_SETTING]: true },
		sessions: [
			{ id: 'pinned', title: 'Pinned investigation', workspace: 'vscode', pinned: true, status: SessionStatus.InProgress },
			{ id: 'input', title: 'Approve the test run', workspace: 'vscode', status: SessionStatus.NeedsInput, minutesAgo: 15 },
			{ id: 'completed', title: 'Review the navigation fix', workspace: 'vscode-tools', minutesAgo: 2 },
			{ id: 'ci', title: 'Fix failing CI checks', workspace: 'vscode', minutesAgo: 20, inboxAttention: { tab: InboxTab.ReadyForYou, priority: InboxNotificationPriority.Now } },
			{ id: 'merge', title: 'Merge the search improvements', workspace: 'vscode-tools', minutesAgo: 10, inboxAttention: { tab: InboxTab.ReadyToMerge, priority: InboxNotificationPriority.Next } },
			{ id: 'working', title: 'Add regression tests', workspace: 'vscode', status: SessionStatus.InProgress },
			{ id: 'snoozed', title: 'Waiting for more context', workspace: 'vscode-tools', inboxState: 'untilActivity', minutesAgo: 30 },
			{ id: 'held', title: 'Paused for a decision', workspace: 'vscode', inboxState: 'hold', minutesAgo: 40 },
			{ id: 'done', title: 'Update the documentation', workspace: 'vscode', inboxState: 'done', minutesAgo: 60 },
		],
		view: { grouping: SessionsGrouping.Inbox, height: 800 },
		interaction: { hovered: { session: 'completed' } },
	}, { additionalThemes: ['darkHighContrast', 'lightHighContrast'] }),
	SessionsList_Inbox_Empty: defineSessionsListFixture({
		header: { automationsEnabled: true },
		sessions: [],
		view: { grouping: SessionsGrouping.Inbox, height: 360 },
	}, { additionalThemes: ['darkHighContrast', 'lightHighContrast'] }),
	SessionsList_Inbox_Collapsed: defineSessionsListFixture({
		header: { navigationShortcuts: true },
		sessions: [
			{ id: 'ready', title: 'Review the navigation fix', workspace: 'vscode' },
			{ id: 'working', title: 'Add regression tests', workspace: 'vscode', status: SessionStatus.InProgress },
			{ id: 'held', title: 'Waiting for more context', workspace: 'vscode', inboxState: 'hold' },
			{ id: 'acknowledged', title: 'Update the documentation', workspace: 'vscode', inboxState: 'done' },
		],
		view: {
			grouping: SessionsGrouping.Inbox, width: 300, height: 420,
			collapsed: [{ section: SessionInboxSection.ReadyForYou }],
			expanded: [{ section: SessionInboxSection.OnHold }],
		},
		interaction: { focused: { section: SessionInboxSection.ReadyForYou } },
	}, { additionalThemes: ['darkHighContrast', 'lightHighContrast'] }),
	SessionsList_Inbox_Expanded: defineSessionsListFixture({
		header: { automationsEnabled: true },
		sessions: [
			{ id: 'ready', title: 'Review the navigation fix', workspace: 'vscode' },
			{ id: 'held', title: 'Waiting for more context', workspace: 'vscode', inboxState: 'hold' },
			...Array.from({ length: 20 }, (_, i) => ({ id: `working-${i}`, title: `Background task ${i + 1}`, workspace: 'vscode', status: SessionStatus.InProgress })),
		],
		view: { grouping: SessionsGrouping.Inbox, height: 420, expanded: [{ section: SessionInboxSection.Working }, { section: SessionInboxSection.OnHold }] },
	}, { additionalThemes: ['darkHighContrast', 'lightHighContrast'] }),
	SessionsList_Inbox_Long: defineSessionsListFixture({
		header: { navigationShortcuts: true },
		sessions: Array.from({ length: 25 }, (_, i) => ({ id: `ready-${i}`, title: `Review completed task ${i + 1}`, workspace: 'vscode', minutesAgo: i })),
		view: { grouping: SessionsGrouping.Inbox, height: 420 },
	}, { additionalThemes: ['darkHighContrast', 'lightHighContrast'] }),
	SessionsList_Bakeoff: defineSessionsListFixture({
		sessions: BAKEOFF_SESSIONS,
		groups: [{ id: 'bakeoff', name: BAKEOFF_COMPARISON.title, sessions: BAKEOFF_SESSIONS.map(session => session.id) }],
		comparisons: [BAKEOFF_COMPARISON],
		view: { grouping: SessionsGrouping.Date, reducedMotion: false },
	}, { virtualTime: { enabled: false }, additionalThemes: ['darkHighContrast', 'lightHighContrast'] }),
	SessionsList_Bakeoff_MixedHarnesses: defineSessionsListFixture({
		sessions: BAKEOFF_SESSIONS,
		groups: [{ id: 'bakeoff', name: BAKEOFF_COMPARISON.title, sessions: BAKEOFF_SESSIONS.map(session => session.id) }],
		comparisons: [{
			...BAKEOFF_COMPARISON,
			participants: BAKEOFF_COMPARISON.participants.map((participant, index) => index === 0 ? participant : {
				...participant,
				harness: { ...participant.harness, sessionTypeId: 'claude', label: 'Claude' },
			}),
		}],
		view: { grouping: SessionsGrouping.Date, reducedMotion: false },
	}, { virtualTime: { enabled: false }, additionalThemes: ['darkHighContrast', 'lightHighContrast'] }),
	SessionsList_Bakeoff_IndentItems: defineSessionsListFixture({
		sessions: BAKEOFF_SESSIONS,
		groups: [{ id: 'bakeoff', name: BAKEOFF_COMPARISON.title, sessions: BAKEOFF_SESSIONS.map(session => session.id) }],
		comparisons: [BAKEOFF_COMPARISON],
		view: { grouping: SessionsGrouping.Date, reducedMotion: false },
		settings: { [SESSIONS_LIST_INDENT_ITEMS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['With indented items, the comparison header and its attempts start one level to the right of the Recent section header, and the guide from the comparison header connects to each attempt.'],
	}),
	SessionsList_Bakeoff_InGroup_IndentItems: defineSessionsListFixture({
		sessions: BAKEOFF_SESSIONS,
		groups: [
			{ id: 'release', name: 'Release work' },
			{ id: 'bakeoff', name: BAKEOFF_COMPARISON.title, sessions: BAKEOFF_SESSIONS.map(session => session.id), parent: 'release' },
		],
		comparisons: [BAKEOFF_COMPARISON],
		view: { reducedMotion: false },
		settings: { [SESSIONS_LIST_INDENT_ITEMS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		virtualTime: { enabled: false },
		expectedVisualDescriptions: ['With indented items, the comparison inside Release work starts one level to the right of the Release work header, like a session in that group would. Its attempts line up with the comparison header, and the guide from the comparison header connects to each attempt.'],
	}),

	//#region Sections and placement

	SessionsList_ExternalWorkspace: defineSessionsListFixture({
		sessions: EXTERNAL_SESSIONS,
		view: { height: 340 },
		settings: { [SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: true, [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, { labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast'] }),
	SessionsList_ExternalDate: defineSessionsListFixture({
		sessions: EXTERNAL_SESSIONS,
		view: { grouping: SessionsGrouping.Date, height: 340 },
		settings: { [SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: true, [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, { labels: { kind: 'screenshot' } }),
	SessionsList_ExternalGroupingDisabled: defineSessionsListFixture({
		sessions: EXTERNAL_SESSIONS,
		view: { height: 340 },
		settings: { [SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false, [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, { labels: { kind: 'screenshot' } }),
	SessionsList_ExternalApplicationBadge: defineSessionsListFixture({
		sessions: EXTERNAL_SESSIONS.filter(session => !session.isArchived),
		view: { height: 270 },
		settings: {
			[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: ExternalSessionApplicationBadgeMode.Title,
		},
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['External sessions are mixed with the regular session and show a rounded application badge after the title.'],
	}),
	SessionsList_ExternalApplicationBadgeDetails: defineSessionsListFixture({
		sessions: EXTERNAL_SESSIONS.filter(session => !session.isArchived),
		view: { height: 270 },
		settings: {
			[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: ExternalSessionApplicationBadgeMode.Details,
		},
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['External sessions are mixed with the regular session and show a rounded application badge as the first item in the details row.'],
	}),
	SessionsList_ExternalApplicationBadgeQuickChat: defineSessionsListFixture({
		sessions: EXTERNAL_QUICK_CHAT_SESSIONS,
		view: { height: 220, expanded: [{ section: 'quickchats' }] },
		settings: {
			[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: ExternalSessionApplicationBadgeMode.Title,
		},
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['External chats without a workspace render as compact single-line rows and show a rounded application badge after the title. The regular chat has no badge.'],
	}),
	SessionsList_ExternalApplicationBadgeQuickChatDetails: defineSessionsListFixture({
		sessions: EXTERNAL_QUICK_CHAT_SESSIONS,
		view: { height: 220, expanded: [{ section: 'quickchats' }] },
		settings: {
			[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: ExternalSessionApplicationBadgeMode.Details,
		},
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['External chats without a workspace have no details row, so they show a rounded application badge after the title. The regular chat has no badge.'],
	}),
	SessionsList_ExternalApplicationBadgeWithFrom: defineSessionsListFixture({
		sessions: EXTERNAL_SESSIONS.filter(session => !session.isArchived),
		view: { height: 270 },
		settings: {
			[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: ExternalSessionApplicationBadgeMode.Title,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SHOW_FROM_SETTING]: true,
		},
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['External sessions show a rounded "From [application]" badge after the title.'],
	}),
	SessionsList_ExternalApplicationBadgeLongLabel: defineSessionsListFixture({
		sessions: [
			EXTERNAL_SESSIONS[0],
			{
				...EXTERNAL_SESSIONS[1],
				application: 'external_tool_with_an_exceptionally_long_application_name',
			},
		],
		view: { height: 220, width: 260 },
		settings: {
			[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: ExternalSessionApplicationBadgeMode.Title,
		},
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The long external application badge is capped and ellipsized so the session title remains visible in the narrow list.'],
	}),
	SessionsList_ExternalApplicationBadgeHovered: defineSessionsListFixture({
		sessions: EXTERNAL_SESSIONS.filter(session => !session.isArchived),
		view: { height: 270 },
		settings: {
			[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: ExternalSessionApplicationBadgeMode.Title,
		},
	}, {
		labels: { kind: 'screenshot' },
		afterRender: fixture => {
			const row = fixture.list.getItemRow(fixture.resolve({ session: 'external-repo' }));
			if (!row) {
				throw new Error('Expected the external session row to render.');
			}
			row.classList.add('hovered');
		},
		expectedVisualDescriptions: ['The hovered external session shows its row actions and hides its application badge without changing the row content height. The other external session retains its badge.'],
	}),
	SessionsList_ExternalApplicationBadgeFocused: defineSessionsListFixture({
		sessions: EXTERNAL_SESSIONS.filter(session => !session.isArchived),
		view: { height: 270 },
		settings: {
			[SESSIONS_LIST_GROUP_EXTERNAL_SESSIONS_SETTING]: false,
			[SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING]: ExternalSessionApplicationBadgeMode.Title,
		},
		interaction: { focused: { session: 'external-repo' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The keyboard-focused external session shows its row actions and hides its application badge without changing the row content height. The other external session retains its badge.'],
	}),
	SessionsList_WorkspaceSection: defineSessionsListFixture({
		sessions: [{ id: 'c', title: 'Update onboarding copy', workspace: 'vscode-docs', minutesAgo: 180 }],
	}),
	SessionsList_UnreadStatusIcons: defineSessionsListFixture({
		sessions: UNREAD_STATUS_ICON_SESSIONS,
		view: { width: 400 },
		interaction: { selected: [{ session: 'workspace-less' }], focused: { session: 'workspace-less' }, listFocused: false },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['The unread blue-dot status icons for the workspace-less chat and workspace session are the same size.'],
	}),

	//#endregion

	//#region Collapsed sections

	SessionsList_CollapsedUnreadSections: defineSessionsListFixture({
		sessions: COLLAPSED_SECTION_SESSIONS,
		groups: [releaseWork('grouped-unread')],
		view: { collapsed: 'all' },
		settings: { [SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['All sections are collapsed. Filled unread indicators replace the icons for Release work and vscode-docs. The vscode section retains its folder icon because its unread session appears only in Release work.'],
	}),
	SessionsList_CollapsedUnreadSections_Disabled: defineSessionsListFixture({
		sessions: COLLAPSED_SECTION_SESSIONS,
		groups: [releaseWork('grouped-unread')],
		view: { collapsed: 'all' },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['All sections are collapsed and retain their normal group or folder icons despite containing unread sessions, because collapsed-section indicators are disabled by default.'],
	}),
	SessionsList_CollapsedNeedsInputSections: defineSessionsListFixture({
		sessions: COLLAPSED_NEEDS_INPUT_SESSIONS,
		groups: [releaseWork('grouped-unread', 'grouped-needs-input')],
		view: { collapsed: 'all', reducedMotion: false },
		settings: { [SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['All sections are collapsed. Orange report-question icons replace the icons for Release work and vscode-docs, taking priority over unread indicators. The vscode section retains its folder icon because its needs-attention session appears only in Release work.'],
	}),
	SessionsList_CollapsedNeedsInputSections_Disabled: defineSessionsListFixture({
		sessions: COLLAPSED_NEEDS_INPUT_SESSIONS,
		groups: [releaseWork('grouped-unread', 'grouped-needs-input')],
		view: { collapsed: 'all' },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['All collapsed sections retain their normal group or folder icons despite containing unread and needs-input sessions, because collapsed-section indicators are disabled by default.'],
	}),
	SessionsList_CollapsedCIFailureSections: defineSessionsListFixture({
		sessions: COLLAPSED_CI_FAILURE_SESSIONS,
		groups: [releaseWork('grouped-unread', 'grouped-failing-ci')],
		view: { collapsed: 'all' },
		settings: { [SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['All sections are collapsed. Orange dots replace the icons for Release work and vscode-docs, taking priority over unread indicators. The vscode section retains its folder icon because its session with failing CI appears only in Release work.'],
	}),
	SessionsList_CollapsedCIFailureSections_Disabled: defineSessionsListFixture({
		sessions: COLLAPSED_CI_FAILURE_SESSIONS,
		groups: [releaseWork('grouped-unread', 'grouped-failing-ci')],
		view: { collapsed: 'all' },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['All collapsed sections retain their normal group or folder icons despite containing unread sessions and CI failures, because collapsed-section indicators are disabled by default.'],
	}),

	//#endregion

	//#region Custom groups

	SessionsList_CustomGroup: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		groups: [releaseWork('a', 'b')],
	}),
	SessionsList_CustomGroup_LongWorkspaceNarrow: defineSessionsListFixture({
		sessions: [
			{ id: 'a', title: 'Fix authentication redirect loop', workspace: 'an-extremely-long-workspace-name-that-must-truncate', minutesAgo: 12, changesSummary: { files: 4, additions: 132, deletions: 18 } },
			...GROUPED_SESSIONS.slice(1),
		],
		groups: [releaseWork('a', 'b')],
		view: { width: 260 },
	}),
	SessionsList_CustomGroup_InProgress: defineSessionsListFixture({
		sessions: [
			{ id: 'a', title: 'Fix authentication redirect loop', workspace: 'agent-host-protocol', minutesAgo: 1, status: SessionStatus.InProgress, description: 'Running the integration suite' },
			...GROUPED_SESSIONS.slice(1),
		],
		groups: [releaseWork('a', 'b')],
		view: { width: 260 },
	}),
	SessionsList_CustomGroup_Phone: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		groups: [releaseWork('a', 'b')],
		view: { phone: true, width: 340 },
	}),
	SessionsList_Groups: defineSessionsListFixture({
		sessions: GROUP_SESSIONS,
		groups: [RELEASE_GROUP, TRIAGE_GROUP, DOCS_GROUP],
		view: { height: 460 },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['Three custom groups render in their listed order, Release work, Triage, then Docs refresh, above the vscode-docs workspace section that holds the one ungrouped session. Completed grouped session rows show a workspace badge, the in-progress Triage session shows its status instead, and connectors link the two Release work sessions.'],
	}),
	SessionsList_StickyShowLess: defineSessionsListFixture({
		sessions: [...STICKY_SHOW_LESS_SESSIONS, { id: 'pinned', title: 'Prepare release notes', workspace: 'vscode', pinned: true }],
		groups: [{ id: 'release', name: 'Release work', sessions: STICKY_SHOW_LESS_SESSIONS.map(session => session.id) }],
		view: { height: 360 },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The Pinned section sits above an expanded Release work project. Without scrolling, Show less appears at the bottom with the same inset separator lines and label spacing as its normal tree row, with no button border or fill.'],
		afterRender: ({ list, container }) => {
			const footer = container.querySelector('.sessions-list-sticky-show-more:not([hidden])');
			if (list.scrollTop !== 0 || !footer || footer.getBoundingClientRect().bottom !== container.getBoundingClientRect().bottom) {
				throw new Error('Expected the expanded project to show its sticky Show less control.');
			}
		},
	}),
	SessionsList_StickyShowMore: defineSessionsListFixture({
		sessions: [
			{
				...NESTED_CHAT_SESSION,
				workspace: 'vscode',
				chats: [
					{ id: 'research', title: 'Investigate current behavior' },
					{ id: 'implementation', title: 'Implement the fix' },
					{ id: 'tests', title: 'Add regression coverage' },
				],
			},
			...GROUP_SESSIONS.map(session => ({ ...session, workspace: 'vscode', minutesAgo: (session.minutesAgo ?? 0) + 10 })),
		],
		view: { height: 360 },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['A capped vscode project has an expanded session with nested chats. The +1 more footer stays at the bottom because the normal row is below the viewport, using the same label spacing and separator lines as Show less.'],
		afterRender: ({ list, container }) => {
			const footer = container.querySelector('.sessions-list-sticky-show-more:not([hidden])');
			if (list.scrollTop !== 0 || footer?.textContent !== '+1 more' || footer.getBoundingClientRect().bottom !== container.getBoundingClientRect().bottom) {
				throw new Error('Expected the capped project to show its sticky +1 more control.');
			}
		},
	}),
	SessionsList_Groups_Empty: defineSessionsListFixture({
		sessions: GROUP_SESSIONS.filter(session => session.id !== 'flaky' && session.id !== 'guide'),
		groups: [RELEASE_GROUP, EMPTY_GROUP],
		view: { height: 300 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['An empty Later group shows a muted "No sessions" placeholder row below its header, between the populated Release work group and the vscode-docs workspace section.'],
	}),
	SessionsList_Groups_EmptyHoveredHeader: defineSessionsListFixture({
		sessions: GROUP_SESSIONS.filter(session => session.id !== 'flaky' && session.id !== 'guide'),
		groups: [RELEASE_GROUP, EMPTY_GROUP],
		view: { height: 300 },
		interaction: { hovered: { group: 'later' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The pointer is over the empty Later group header. The header shows its hover background, a chevron in place of the group icon, and New Session and Delete Group actions on the right. Its "No sessions" placeholder row remains below.'],
	}),
	SessionsList_Groups_Rename: defineSessionsListFixture({
		sessions: GROUP_SESSIONS,
		groups: [RELEASE_GROUP, TRIAGE_GROUP],
		view: { height: 380 },
		interaction: { renaming: { group: 'release' } },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The Release work group header shows an inline name editor with the whole name selected, aligned with the group icon and without changing the header height. The Triage group header and all session rows are unchanged.'],
	}),
	SessionsList_Groups_Create: defineSessionsListFixture({
		sessions: GROUP_SESSIONS,
		groups: [RELEASE_GROUP],
		view: { height: 460 },
		interaction: { createGroupFrom: ['guide', 'copy'] },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A new group created from two sessions appears first with an inline name editor showing "New Group" selected. It contains the two vscode-docs sessions, followed by the Release work group and the remaining workspace sections.'],
	}),
	SessionsList_Groups_HoveredHeader: defineSessionsListFixture({
		sessions: GROUP_SESSIONS,
		groups: [RELEASE_GROUP],
		view: { height: 380 },
		interaction: { hovered: { group: 'release' } },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The pointer is over the Release work group header. It shows its hover background, a chevron in place of the group icon, and New Session and Archive All actions on the right.'],
	}),
	SessionsList_WorkspaceGuides_AppearanceDisabled: coloredSectionGuides(SessionsGrouping.Workspace, false),
	SessionsList_WorkspaceGuides_AppearanceEnabled: coloredSectionGuides(SessionsGrouping.Workspace, true),
	SessionsList_EnvironmentGuides_AppearanceDisabled: coloredSectionGuides(SessionsGrouping.Environment, false),
	SessionsList_EnvironmentGuides_AppearanceEnabled: coloredSectionGuides(SessionsGrouping.Environment, true),
	SessionsList_HeaderAppearance: defineSessionsListFixture({
		sessions: [
			{ id: 'build', title: 'Prepare release', workspace: 'engine' },
			{ id: 'test', title: 'Verify fixes', workspace: 'engine' },
			{ id: 'docs', title: 'Draft guide', workspace: 'docs-site' },
			{ id: 'sample', title: 'Update examples', workspace: 'samples' },
		],
		groups: [
			{ id: 'release', name: 'Release work', sessions: ['build'], icon: 'rocket', color: 'terminal.ansiBrightGreen' },
			{ id: 'triage', name: 'Triage', sessions: ['test'], icon: '❤', color: '#aa4582' },
		],
		view: { collapsed: 'all', grouping: SessionsGrouping.Workspace, width: 220, height: 116 },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkModern', 'light2026', 'darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['Release work shows a bright-green codicon and a readable green label. Triage has an untinted text-presentation heart and a rose label. The docs-site books emoji keeps its own colors while its label uses red. In high contrast all labels use the theme foreground. The samples fallback folder and label remain untinted.'],
		afterRender: ({ instantiationService }) => {
			const groups = instantiationService.get(ISessionGroupsService);
			groups.setSectionAppearance('workspace:docs-site', { icon: '📚', color: 'terminal.ansiRed' });
			groups.setSectionAppearance('workspace:samples', { icon: 'future-icon', color: 'future-tint' });
		},
	}),
	SessionsList_Groups_CustomColors: defineSessionsListFixture({
		sessions: GROUP_SESSIONS,
		groups: [{ ...RELEASE_GROUP, color: 'charts.blue' }, TRIAGE_GROUP],
		view: { height: 440 },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['Release work uses its assigned blue color for both its icon and its readable group name. The uncustomized Triage and workspace headers and session names retain their normal colors. High-contrast themes retain their normal label colors.'],
	}),
	SessionsList_Groups_CustomColorsCompact: defineSessionsListFixture({
		sessions: GROUP_SESSIONS,
		groups: [{ ...RELEASE_GROUP, color: 'charts.blue' }, { ...TRIAGE_GROUP, color: 'charts.orange' }],
		view: { compact: true, height: 300 },
		interaction: { hovered: { group: 'release' }, focused: { group: 'triage' } },
	}, {
		deferPaint: true,
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['In compact mode the hovered Release work name retains a readable blue color even when its icon yields to the chevron. The keyboard-focused Triage name keeps its assigned orange, matching its unfocused color, and uncustomized workspace and session names remain unchanged. High-contrast themes retain their normal label colors.'],
	}),
	SessionsList_Groups_FocusedHeader: defineSessionsListFixture({
		sessions: GROUP_SESSIONS,
		groups: [RELEASE_GROUP],
		view: { height: 380 },
		interaction: { focused: { group: 'release' } },
	}, {
		deferPaint: true,
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The Release work group header has keyboard focus, shown with a focus outline, a chevron in place of the group icon, and its New Session and Archive All actions.'],
	}),
	SessionsList_Groups_Collapsed: defineSessionsListFixture({
		sessions: GROUP_SESSIONS,
		groups: [RELEASE_GROUP, TRIAGE_GROUP],
		view: { height: 320, collapsed: [{ group: 'release' }] },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The Release work group is collapsed to its header while the Triage group and the workspace sections stay expanded.'],
	}),
	SessionsList_Groups_DateGrouping: defineSessionsListFixture({
		sessions: [
			...GROUP_SESSIONS,
			{ id: 'legacy', title: 'Remove the legacy settings migration', workspace: 'vscode', minutesAgo: 20_000 },
		],
		groups: [RELEASE_GROUP, TRIAGE_GROUP],
		view: { grouping: SessionsGrouping.Date, height: 460 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['With date grouping, the Release work and Triage groups form a contiguous block at the top. The ungrouped sessions follow in the Recent section, and the Older section is collapsed.'],
	}),
	SessionsList_Groups_PinnedPrecedence: defineSessionsListFixture({
		sessions: GROUP_SESSIONS.map(session => session.id === 'auth' ? { ...session, pinned: true } : session),
		groups: [RELEASE_GROUP],
		view: { height: 420, expanded: [{ section: 'pinned' }] },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A pinned member of Release work appears in the expanded Pinned section at the top rather than in its group, which keeps only its other session.'],
	}),

	//#endregion

	//#region Nested custom groups

	SessionsList_NestedGroups: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { height: 520 },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['Release work lists its subgroups Hotfixes and Docs, each stepped in one level, above its own session. Hotfixes lists its Urgent subgroup, stepped in another level, above its session, and each session lines up with its own group header. The empty Docs subgroup shows a stepped-in "No sessions" placeholder. Triage and the vscode-docs workspace section follow at the top level.'],
	}),
	SessionsList_NestedGroups_IndentItems: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { height: 520 },
		settings: { [SESSIONS_LIST_INDENT_ITEMS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['With indented items, every session and the "No sessions" placeholder starts one level to the right of its group or workspace section header. Subgroups Hotfixes and Docs start where the sessions of Release work start, and Urgent and its session step in one level further, so each level of the hierarchy is indented by the same amount.'],
	}),
	SessionsList_NestedChatHierarchies_IndentItems: defineSessionsListFixture({
		sessions: NESTED_CHAT_HIERARCHY_SESSIONS,
		view: { width: 340, height: 480 },
		interaction: { hovered: 'pane' },
		settings: { [SESSIONS_LIST_INDENT_ITEMS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['With indented items, the sessions and their nested chats start one level to the right of the vscode-tools section header. The hierarchy guides still run from each session icon into the rounded branches to its nested chats.'],
	}),
	SessionsList_NestedGroups_DateGrouping: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { grouping: SessionsGrouping.Date, height: 520 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['With date grouping, Release work with its nested Hotfixes, Urgent, and Docs subgroups and Triage form the block at the top, stepped in by nesting depth. The ungrouped session follows in the Recent section.'],
	}),
	SessionsList_NestedGroups_CollapsedSubgroup: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { height: 420, collapsed: [{ group: 'hotfixes' }] },
		settings: { [SESSIONS_LIST_SHOW_UNREAD_IN_COLLAPSED_SECTIONS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The Hotfixes subgroup is collapsed to its stepped-in header, and an orange report-question icon replaces its group icon because a session in its own Urgent subgroup needs input. Release work stays expanded with its Docs subgroup and session.'],
	}),
	SessionsList_NestedGroups_CreateSubgroup: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { height: 560 },
		interaction: { createSubgroupIn: 'hotfixes' },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A new subgroup shows its focused name editor, containing "New Group", as the first subgroup of Hotfixes, above Urgent and stepped in two levels, followed by a stepped-in "No sessions" placeholder.'],
	}),
	SessionsList_NestedGroups_HoveredSubgroupHeader: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { height: 520 },
		interaction: { hovered: { group: 'hotfixes' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The pointer is over the stepped-in Hotfixes header. Its row shows the hover background, a chevron in place of its group icon, and its New Session and Archive All actions on the right.'],
	}),
	SessionsList_NestedGroups_ContextMenu: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { height: 520 },
		frame: { ...CONTEXT_MENU_FRAME, height: 560 },
		interaction: { contextMenu: { group: 'hotfixes' } },
		settings: { [AppearanceCustomizationSettings.ENABLED]: true },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The context menu of the Hotfixes subgroup is open, offering New Session, then Mark All as Read and Archive All, then Create Subgroup, then Edit Appearance... and Delete Group.'],
	}),
	SessionsList_NestedGroups_DragIntoGroup: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { height: 520 },
		interaction: { dragging: { source: { group: 'triage' }, target: { group: 'hotfixes' }, at: 'middle' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Triage is dragged over the middle of the Hotfixes header, which highlights as the group Triage will move into.'],
	}),
	SessionsList_NestedGroups_DragBeforeSubgroup: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { height: 520 },
		interaction: { dragging: { source: { group: 'triage' }, target: { group: 'urgent' }, at: 'top' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Triage is dragged over the top edge of the Urgent header. An insertion line between the Hotfixes and Urgent headers starts at Urgent\'s indent, showing that Triage will become a subgroup of Hotfixes above Urgent.'],
	}),
	SessionsList_NestedGroups_Deep: defineSessionsListFixture({
		sessions: DEEP_GROUP_SESSIONS,
		groups: DEEP_GROUPS,
		view: { width: 300, height: 600 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Five groups are nested in each other, each header and its session stepping in one more level. Long group names and session titles truncate with an ellipsis instead of overflowing the narrow list.'],
	}),
	SessionsList_NestedGroups_Compact: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { compact: true, height: 360 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['In the compact view, the single-line session rows of nested groups step in with their group headers, like in the regular view.'],
	}),
	SessionsList_NestedGroups_Phone: defineSessionsListFixture({
		sessions: NESTED_GROUP_SESSIONS,
		groups: NESTED_GROUPS,
		view: { phone: true, width: 340, height: 600 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['On a phone, nested groups and their sessions step in by nesting depth like on desktop.'],
	}),

	//#endregion

	//#region Repository grouping

	SessionsList_RepositoryGrouping: defineSessionsListFixture({
		sessions: REPOSITORY_SESSIONS,
		environments: REPOSITORY_ENVIRONMENTS,
		view: { grouping: SessionsGrouping.Repository, height: 420 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Sections list sessions by repository, sorted by name: contoso/vscode and microsoft/vscode with repository icons, then the scratch workspace section with a folder icon, then vscode-docs with a repository icon. Both vscode repositories include their owner because they share a name. The microsoft/vscode section lists sessions from Cloud, this computer, and devbox; the Cloud and devbox rows show their environment as a badge, while the row from this computer shows none.'],
	}),
	SessionsList_RepositoryGrouping_HoveredHeader: defineSessionsListFixture({
		sessions: REPOSITORY_SESSIONS,
		environments: REPOSITORY_ENVIRONMENTS,
		view: { grouping: SessionsGrouping.Repository, height: 420 },
		interaction: { hovered: { section: 'repository:microsoft/vscode' } },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over the microsoft/vscode repository header. It shows its hover background, a chevron in place of the repository icon, and on the right a New Session button with a dropdown arrow followed by an Archive All action. In high contrast themes, a dashed active-contrast outline surrounds the header.'],
	}),
	SessionsList_RepositoryGrouping_ContextMenu: defineSessionsListFixture({
		sessions: REPOSITORY_SESSIONS,
		environments: REPOSITORY_ENVIRONMENTS,
		view: { grouping: SessionsGrouping.Repository, height: 420 },
		frame: CONTEXT_MENU_FRAME,
		settings: { [AppearanceCustomizationSettings.ENABLED]: true },
		interaction: { contextMenu: { section: 'repository:microsoft/vscode' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The microsoft/vscode repository header context menu offers one Edit Appearance... entry, without an Appearance flyout or a separate Rename entry.'],
	}),

	//#endregion

	//#region Pointer and keyboard state

	SessionsList_HoveredSession: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		view: { height: 300 },
		interaction: { hovered: { session: 'a' } },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The pointer is over the first session row. It shows the hover background and Pin and Archive actions after its title; the other rows are at rest.'],
	}),
	SessionsList_HoveredWorkspaceHeader: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		view: { height: 300 },
		interaction: { hovered: { workspace: 'vscode-docs' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The pointer is over the vscode-docs workspace section header. It shows its hover background, a chevron in place of the folder icon, and its section actions on the right.'],
	}),
	SessionsList_ScheduledHoverActions: defineSessionsListFixture({
		sessions: [{ id: 'scheduled', title: 'Clarify request', workspace: 'vscode', hasScheduledMessages: true }],
		interaction: { hovered: { session: 'scheduled' } },
	}, {
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The passive scheduled clock is hidden while the row actions are shown.'],
	}),
	SessionsList_ScheduledHoverActionsCompact: defineSessionsListFixture({
		sessions: [{ id: 'scheduled', title: 'Clarify request', workspace: 'vscode', hasScheduledMessages: true }],
		view: { width: 260, compact: true },
		interaction: { hovered: { session: 'scheduled' } },
	}, {
		expectedVisualDescriptions: ['The narrow compact row hides its passive scheduled clock and shows its actions without clipping them.'],
	}),
	SessionsList_HoveredChat: defineSessionsListFixture({
		sessions: [NESTED_CHAT_SESSION],
		view: { width: 340 },
		interaction: { hovered: { session: 'a', chat: 'task-b' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The pointer is over the Task B chat row, which shows its hover background. With the pointer over the pane, the hierarchy guides show while the parent keeps its status icon.'],
	}),
	SessionsList_KeyboardFocusedSession: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		view: { height: 300 },
		interaction: { focused: { session: 'b' } },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The Add reconnect backoff session has keyboard focus without being selected: it shows a focus outline and its Pin and Archive actions.'],
	}),
	SessionsList_SelectedSession: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		view: { height: 300 },
		interaction: { selected: [{ session: 'a' }], listFocused: false },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The first session is selected while the list does not have keyboard focus, so it shows the inactive selection background without actions.'],
	}),
	SessionsList_MultiSelection: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		view: { height: 300 },
		interaction: { selected: [{ session: 'a' }, { session: 'c' }], focused: { session: 'c' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Two sessions are selected with the list focused. Both show the active selection background, and the focused Update onboarding copy row also shows its focus outline and actions.'],
	}),
	SessionsList_NarrowHoverToolbar: defineSessionsListFixture({
		sessions: [{ id: 'a', title: 'Review PR 333429: sessions fix normalize Windows workspace path casing', workspace: 'vscode', minutesAgo: 12, changesSummary: { files: 4, additions: 104, deletions: 4 } }],
		groups: [releaseWork('a')],
		view: { width: 260 },
		interaction: { hovered: { session: 'a' } },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['A narrow hovered session row truncates its long title and shows its Pin and Archive actions fully inside the rounded row boundary.'],
	}),
	SessionsList_SelectedKeyboardFocus: defineSessionsListFixture({
		sessions: [{ id: 'a', title: 'Fix keyboard navigation in the selected session', workspace: 'vscode', minutesAgo: 12 }],
		view: { width: 260 },
		interaction: { selected: [{ session: 'a' }], focused: { session: 'a' } },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The selected session row has keyboard focus and visible Pin and Archive actions without hover; its long title truncates before the actions.'],
	}),

	//#endregion

	//#region Compact rows and rename

	SessionsList_Compact: defineSessionsListFixture({
		sessions: COMPACT_RENAME_SESSIONS,
		view: { compact: true, width: 340 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A compact vscode workspace section shows a session with one nested chat and a second session. Session titles, status icons, and nested-chat titles are vertically centered in their rows.'],
	}),
	SessionsList_CompactTwistie: defineSessionsListFixture({
		sessions: COMPACT_RENAME_SESSIONS,
		view: { compact: true, width: 340 },
		interaction: { hovered: { session: 'terminal-confirmation' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A compact vscode workspace section shows a hovered, expanded session with its nested-chat twistie visible in place of the status icon. The twistie is vertically centered with the session title.'],
	}),
	SessionsList_CompactUnreadStatusIcons: defineSessionsListFixture({
		sessions: UNREAD_STATUS_ICON_SESSIONS,
		view: { compact: true, width: 400 },
		interaction: { selected: [{ session: 'workspace-less' }], focused: { session: 'workspace-less' }, listFocused: false },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['In compact mode, the unread blue-dot status icons for the workspace-less chat and workspace session are the same size.'],
	}),
	SessionsList_CompactNeedsInput: defineSessionsListFixture({
		sessions: COMPACT_NEEDS_INPUT_SESSIONS,
		view: { compact: true, width: 380 },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		additionalThemes: ['light2026', 'quietLight', 'solarizedLight', 'darkModern', 'darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['A compact vscode workspace section shows three sessions. The first session expands with a truncated input-needed callout but no button. The second expands with a terminal-command approval callout and an Allow button. The completed third session remains a single compact title row. In high contrast themes, needs-input rows have a separate straight yellow left-edge marker, inset from the rounded corners, instead of a tinted background.'],
	}),
	SessionsList_CompactSessionRename: defineSessionsListFixture({
		sessions: COMPACT_RENAME_SESSIONS,
		view: { compact: true, width: 340 },
		interaction: { focused: { session: 'terminal-confirmation' }, listFocused: false, renaming: { session: 'terminal-confirmation' } },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['The first compact session row is being renamed inline. The input text and border are vertically centered with the status icon without shifting the row height, and the row actions are hidden so the input extends to the end of the row.'],
	}),
	SessionsList_CompactChatRename: defineSessionsListFixture({
		sessions: COMPACT_RENAME_SESSIONS,
		view: { compact: true, width: 340 },
		interaction: { renaming: { session: 'terminal-confirmation', chat: 'peer' } },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['The nested chat row is being renamed inline. Its input text and border are vertically centered with the compact chat status icon, without shifting the row height.'],
	}),
	SessionsList_CompactNestedChats: defineSessionsListFixture({
		sessions: [ARCHIVED_CHAT_SESSION],
		view: { compact: true, showArchived: true, width: 340, expanded: [{ section: 'archived' }] },
		interaction: { hovered: { session: 'nested-archive' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['A compact expanded session shows its active child as an indented leaf connected to the parent by the hierarchy guide. Only the hovered parent shows Pin and Mark as Done actions and its collapse twistie. Its done child is not nested under it but is its own unindented row in the expanded Done section, with its completed archive icon and no hierarchy guide.'],
	}),
	SessionsList_CompactNestedStatusHierarchy: defineSessionsListFixture({
		sessions: NESTED_STATUS_HIERARCHY_SESSIONS,
		view: { compact: true, nestedStatus: true, width: 340 },
		interaction: { hovered: { session: 'follow-ups' } },
		settings: { [SESSIONS_LIST_INDENT_ITEMS_SETTING]: true, [SESSIONS_LIST_NESTED_STATUS_SETTING]: true },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['With nested status in the compact view, the unread nested chats of the hovered Harvest follow-ups session start clearly to the right of its title, connected by the hierarchy guide. The unread dots of the parent, which shows its row actions, and of its nested chats line up at the end of their rows.'],
	}),
	SessionsList_CompactNestedChatsCollapsed: defineSessionsListFixture({
		sessions: [ARCHIVED_CHAT_SESSION],
		view: { compact: true, showArchived: true, width: 340, collapsed: [{ session: 'nested-archive' }] },
		interaction: { hovered: { session: 'nested-archive' }, focused: { session: 'nested-archive' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot' },
		deferPaint: true,
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['A keyboard-focused compact session retains its solid focus boundary while the pointer remains over it. It shows the parent Pin and Mark as Done actions, hides its active child, and keeps its done child in the collapsed Done section.'],
	}),
	SessionsList_CompactNestedChatsCollapsedHover: defineSessionsListFixture({
		sessions: [ARCHIVED_CHAT_SESSION],
		view: { compact: true, showArchived: true, width: 340, collapsed: [{ session: 'nested-archive' }] },
		interaction: { hovered: { session: 'nested-archive' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over a collapsed compact parent session. Its nested chats remain hidden and its row actions show. In high contrast themes, a dashed active-contrast outline surrounds the parent row.'],
	}),
	SessionsList_CompactNestedChatApprovals: defineSessionsListFixture({
		sessions: [NESTED_CHAT_APPROVAL_SESSION],
		view: { compact: true, width: 340, height: 300 },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['A compact session and two of its three nested chats each show their own terminal approval and Allow button. Task B has no approval and remains a single compact row; the expanded approval rows do not overlap adjacent children. In high contrast themes, only the needs-input rows have a separate straight yellow left-edge marker, inset from the rounded corners, without a tinted background.'],
	}),

	//#endregion

	//#region Nested chats

	SessionsList_PeerChatInProgress: defineSessionsListFixture({
		sessions: [{
			id: 'a',
			title: 'Desktop details behavior',
			workspace: 'vscode',
			minutesAgo: 0,
			status: SessionStatus.InProgress,
			mainChatStatus: SessionStatus.Completed,
			chats: [
				{ id: 'layout', title: 'Fix desktop details layout' },
				{ id: 'restore', title: 'Fix empty files restore', status: SessionStatus.InProgress },
			],
		}],
		view: { width: 620 },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['An expanded session has a completed main chat and two nested peer chat rows. The session row and the active "Fix empty files restore" peer chat row both show blue in-progress icons, while the completed "Fix desktop details layout" peer chat shows an inactive dot. The session details say "Working...".'],
	}),
	SessionsList_NestedChatApprovals: defineSessionsListFixture({
		sessions: [NESTED_CHAT_APPROVAL_SESSION],
		view: { width: 340 },
	}),
	SessionsList_NestedChatApprovals_Phone: defineSessionsListFixture({
		sessions: [{
			id: 'a',
			title: 'HTTP Client Retry Plan',
			workspace: 'vscode-tools',
			minutesAgo: 2,
			status: SessionStatus.NeedsInput,
			chats: [
				{ id: 'task-a', title: 'Task A', status: SessionStatus.NeedsInput, approvalCommand: 'yarn workspace @vscode-tools/server build' },
				{ id: 'task-b', title: 'Task B' },
			],
		}],
		view: { phone: true, width: 340 },
	}),
	SessionsList_NestedChats: defineSessionsListFixture({
		sessions: [NESTED_CHAT_SESSION],
		view: { width: 340 },
		interaction: { hovered: { session: 'a' } },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['A hovered, expanded session in its workspace section shows the main chat and each nested chat\'s own relative modified time. Its twistie replaces the status icon, and rounded hierarchy connectors run continuously from the parent and stop before each child status icon.'],
	}),
	SessionsList_NestedChats_PinnedView: defineSessionsListFixture({
		sessions: [{ ...NESTED_CHAT_SESSION, sticky: true }],
		view: { width: 340 },
		interaction: { hovered: { session: 'a', chat: 'task-b' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['An expanded session with its view pinned remains in its workspace section rather than the Pinned sidebar section. With the pointer over its Task B chat, its sticky marker does not shift the parent icon or hierarchy connectors, and both nested chat rows remain visible.'],
	}),
	SessionsList_NestedChatHierarchyGuides: defineSessionsListFixture({
		sessions: [{ ...NESTED_CHAT_SESSION, pinned: true, sticky: true }],
		view: { width: 340, expanded: [{ section: 'pinned' }] },
		interaction: { hovered: { session: 'a', chat: 'task-a' } },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['An expanded pinned and sticky session has two nested chat rows, and the pointer is over the Task A chat. Its compact blue sticky marker does not shift the session icon away from the hierarchy guide. A single high-contrast guide color runs continuously from the parent, through the hovered row, into rounded branches that stop short of each child status icon, without gaps or visible shade changes.'],
	}),
	SessionsList_NestedChatHierarchies: defineSessionsListFixture({
		sessions: NESTED_CHAT_HIERARCHY_SESSIONS,
		view: { width: 340, height: 480 },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['With the pointer outside the pane and nothing selected, two expanded sessions show their nested chats indented beneath them without hierarchy guides. The session without chats below them is unchanged.'],
	}),
	SessionsList_NestedChatHierarchies_PaneHovered: defineSessionsListFixture({
		sessions: NESTED_CHAT_HIERARCHY_SESSIONS,
		view: { width: 340, height: 480 },
		interaction: { hovered: 'pane' },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over empty space in the Sessions pane, below the rows. Both expanded sessions show continuous hierarchy guides from the parent into rounded branches to each of their nested chats, and each guide ends at its own last chat. No row shows a hover background, twistie, or row actions, and the session without chats has no guide.'],
	}),
	SessionsList_NestedChatHierarchies_CompactPaneHovered: defineSessionsListFixture({
		sessions: NESTED_CHAT_HIERARCHY_SESSIONS,
		view: { width: 340, height: 420, compact: true },
		interaction: { hovered: 'pane' },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Both compact session hierarchies show their connectors while the pointer is in the pane without hovering any row. No row actions or collapse twisties are revealed.'],
	}),
	SessionsList_NestedChatHierarchies_HoveredRow: defineSessionsListFixture({
		sessions: NESTED_CHAT_HIERARCHY_SESSIONS,
		view: { width: 340, height: 480 },
		interaction: { hovered: { session: 'b' } },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The pointer is over the Session Persistence Cleanup session row, and both expanded sessions show their hierarchy guides. Only the hovered row shows its hover background, its collapse twistie in place of its status icon, and its row actions; HTTP Client Retry Plan keeps its status icon and shows no actions.'],
	}),
	SessionsList_NestedChatHierarchies_Selected: defineSessionsListFixture({
		sessions: NESTED_CHAT_HIERARCHY_SESSIONS,
		view: { width: 340, height: 480 },
		interaction: { selected: [{ session: 'b', chat: 'audit' }], listFocused: false },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['With the pointer outside the pane, the Audit stored state chat is selected without list focus. Only its own hierarchy, Session Persistence Cleanup, shows hierarchy guides; the HTTP Client Retry Plan chats are indented without guides.'],
	}),

	//#endregion

	//#region Archived chats

	SessionsList_NestedChatActions: defineSessionsListFixture({
		sessions: [NEW_NESTED_CHAT_SESSION],
		view: { showArchived: true, width: 400 },
		interaction: { hovered: { session: 'nested-new', chat: 'new' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The hovered untitled child is labeled New Session and shows Delete instead of Mark as Done. The parent does not show its row actions.'],
	}),
	SessionsList_CompactNestedChatActions: defineSessionsListFixture({
		sessions: [NEW_NESTED_CHAT_SESSION],
		view: { compact: true, showArchived: true, width: 260 },
		interaction: { hovered: { session: 'nested-new', chat: 'new' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		expectedVisualDescriptions: ['In a narrow compact list, the hovered untitled child is labeled New Session and keeps its title clear of its Delete action. The hierarchy guide does not overlap the title.'],
	}),
	SessionsList_ArchivedNestedChat: defineSessionsListFixture({
		sessions: [ARCHIVED_CHAT_SESSION],
		view: { showArchived: true, width: 400, expanded: [{ section: 'archived' }] },
		interaction: { focused: { session: 'nested-archive', chat: 'archived' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		deferPaint: true,
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['An expanded vscode session shows its one active nested chat. Its archived nested chat is not under the parent but is its own unindented row in the expanded Done section; it uses the completed archive status icon and, when focused, shows Open Parent Session followed by Restore.'],
	}),
	SessionsList_CompactArchivedNestedChat: defineSessionsListFixture({
		sessions: [ARCHIVED_CHAT_SESSION],
		view: { compact: true, showArchived: true, width: 260, expanded: [{ section: 'archived' }] },
		interaction: { selected: [{ session: 'nested-archive', chat: 'archived' }], focused: { session: 'nested-archive', chat: 'archived' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		deferPaint: true,
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The done child is selected and keyboard-focused as its own row in the Done section of a narrow compact list. Its completed archive icon, focus outline, and Open Parent Session and Restore actions remain visible while its long title truncates; the parent and its active child remain unselected.'],
	}),
	SessionsList_CompactArchivedSessionWithChats: defineSessionsListFixture({
		sessions: [{ ...ARCHIVED_CHAT_SESSION, isArchived: true }],
		view: { compact: true, width: 340, expanded: [{ section: 'archived' }] },
		interaction: { focused: { session: 'nested-archive' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot' },
		deferPaint: true,
		expectedVisualDescriptions: ['A done parent session is expanded in the Done section with its active and done children still nested beneath it. The focused parent shows Restore rather than Pin or Mark as Done, independently of its children.'],
	}),
	SessionsList_ArchivedNestedChatMenu: defineSessionsListFixture({
		sessions: [ARCHIVED_CHAT_SESSION],
		view: { showArchived: true, width: 400, expanded: [{ section: 'archived' }] },
		interaction: { contextMenu: { session: 'nested-archive', chat: 'archived' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
		frame: CONTEXT_MENU_FRAME,
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The done child, listed as its own row in the Done section, has its own context menu with Open Parent Session and Restore instead of Mark as Done. Its parent remains active in its own section with only its active child nested beneath it.'],
	}),
	SessionsList_CompactNestedChatPrimaryAction: defineSessionsListFixture({
		sessions: [COMPACT_NESTED_CHAT_PRIMARY_ACTION_SESSION],
		view: { compact: true, width: 400 },
		interaction: { focused: { session: 'nested-primary-action', chat: 'review' } },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		deferPaint: true,
		expectedVisualDescriptions: ['An expanded compact multi-folder session shows a committed nested chat with its workspace badge beside the title and its Mark as Done primary action aligned to the trailing edge of the row.'],
	}),
	//#endregion

	//#region Archive onboarding

	SessionsList_ArchiveOnboarding: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		frame: ONBOARDING_FRAME,
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		afterRender: showArchiveOnboarding('a', ChatSessionArchiveActionWording.Archive),
	}),
	SessionsList_MarkAsDoneOnboarding: defineSessionsListFixture({
		sessions: GROUPED_SESSIONS,
		frame: ONBOARDING_FRAME,
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot' },
		afterRender: showArchiveOnboarding('a', ChatSessionArchiveActionWording.MarkAsDone),
	}),
	SessionsList_Confetti: defineSessionsListFixture({
		sessions: [{ id: 'confetti', title: 'Finish confetti animation fixture', workspace: 'vscode', minutesAgo: 1 }],
		view: { reducedMotion: false },
		frame: ONBOARDING_FRAME,
		settings: { [SESSIONS_MARK_AS_DONE_CONFETTI_SETTING]: true, [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		afterRender: ({ list, sessions }, { disposableStore }) => {
			disposableStore.add(list.revealArchiveAction(sessions.get('confetti')!.session));
		},
	}),

	//#endregion

	//#region Search

	SessionsList_Search: defineSessionsListFixture({
		sessions: SEARCH_SESSIONS,
		header: {},
		view: { height: 380, collapsed: [{ session: 'crash' }] },
		interaction: { search: SEARCH_QUERY },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: [
			'The find widget replaces the label and actions of the Sessions header and holds the query "macos terminal". Searching moved the list focus to the first result, which shows its actions, while the input keeps focus.',
			'Only sessions with both words show: three in the vscode section and one in the vscode-docs section. "Refactor websocket transport" and the copilot-sdk section are hidden.',
			'"Fix flaky terminal tests on macOS" highlights both words, although the query has them in the other order.',
			'The collapsed "Investigate macOS renderer crash" session is expanded to show its "Review the terminal crash dump" chat with "terminal" highlighted, but not its "Write a regression test" chat.',
			'The details row of "Speed up the macOS build" names its branch fix/terminal-flake next to a branch icon, with "terminal" highlighted. The details row of "Update the setup guide" names pull request #4242 "Document macOS terminal setup" next to a pull request icon, with both words highlighted before an ellipsis truncates it.',
		],
	}),
	SessionsList_Search_Compact: defineSessionsListFixture({
		sessions: SEARCH_SESSIONS,
		header: {},
		view: { compact: true, height: 240, collapsed: [{ session: 'crash' }] },
		interaction: { search: SEARCH_QUERY },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: [
			'Compact rows show the same results as the default rows, with the searched words highlighted in titles and in the chat title.',
			'Without a details row, "Speed up the macOS build" names its branch fix/terminal-flake next to its title, and "Update the setup guide" names pull request #4242 next to its title, truncated with an ellipsis. Each hint has an icon, uses a smaller and dimmer type role than the title, and is vertically centered on the title without growing its row.',
		],
	}),
	SessionsList_Search_RepositoryHints: defineSessionsListFixture({
		sessions: REPOSITORY_SEARCH_SESSIONS,
		header: {},
		view: { showArchived: true, height: 280 },
		interaction: { search: 'microsoft' },
		settings: { [ChatSessionArchiveActionWordingSettingId]: ChatSessionArchiveActionWording.MarkAsDone },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: [
			'Searching "microsoft" shows the sessions in the microsoft/vscode and microsoft/vscode-docs repositories and hides the session in the contoso/vscode fork.',
			'The details row of each shown session names its repository next to a repository icon, with "microsoft" highlighted. The Done section is expanded, and the done "Draft the release notes" chat on its own row names microsoft/vscode in its details row the same way.',
		],
	}),

	//#endregion

	//#region Header

	SessionsList_CustomizationsNavigationTreatment: defineSessionsListFixture({
		sessions: [{ id: 'treatment', title: 'Validate the customizations experiment', workspace: 'vscode', minutesAgo: 5 }],
		header: { navigationShortcuts: true, customizationsCount: 8 },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['New Session, Automations, and Customizations appear as three inset navigation rows above the Sessions header. The hovered New Session row uses the same horizontal inset and rounded control-tier corners as the session row below. New Session has a plus icon and its platform keybinding aligned on the right, Automations has a calendar icon, and Customizations has no total-count badge.'],
		afterRender: fixture => {
			const newSessionRow = fixture.container.querySelector('.session-section-new-session')?.closest<HTMLElement>('.monaco-list-row');
			if (!newSessionRow) {
				throw new Error('Expected the New Session navigation row.');
			}
			newSessionRow.classList.add('hovered');
		},
	}),
	SessionsList_CustomizationsMigrationsAvailable: defineSessionsListFixture({
		sessions: [{ id: 'migrations', title: 'Move instructions into the new format', workspace: 'vscode', minutesAgo: 5 }],
		header: { navigationShortcuts: true, customizationsCount: 8, customizationMigrationsAvailable: true },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The Customizations navigation row has no total-count badge and shows a small activity badge dot beside its label.'],
	}),
	SessionsList_CustomizationsExtensionSuggestionsAvailable: defineSessionsListFixture({
		sessions: [{ id: 'suggestions', title: 'Review the generated diagrams', workspace: 'vscode', minutesAgo: 5 }],
		header: { navigationShortcuts: true, customizationsCount: 8, customizationsBadge: 'Some installed extensions can be enabled in the Agents window.' },
	}, {
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The Customizations navigation row has no total-count badge and shows a small activity badge dot, not a warning dot, beside its label.'],
	}),
	// The New split button's menu with workspaces on: New Workspace... below the ways to start a session
	SessionsList_NewMenu_Workspaces: defineSessionsListFixture({
		sessions: [],
		workspaces: [],
		header: { newMenuOpen: true },
		view: { height: 260 },
	}),
	// The same with workspaces off: only the ways to start a session
	SessionsList_NewMenu: defineSessionsListFixture({
		sessions: [],
		header: { newMenuOpen: true },
		view: { height: 260 },
	}),
	SessionsList_LightweightNewButton: defineSessionsListFixture({
		sessions: [],
		header: { newSessionButtonStyle: 'lightweight' },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The Sessions header has an outlined New button whose keyboard shortcut is plain inline text without a nested keycap or chip background. The shortcut uses a quieter type role than New and compact platform-native chord notation.'],
	}),
	SessionsList_LightweightNewButtonWithKeybindingBackground: defineSessionsListFixture({
		sessions: [],
		header: { newSessionButtonTreatment: 'lightweightWithKeybindingBackground' },
	}, {
		labels: { kind: 'screenshot', blocksCi: true },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The Sessions header has an outlined New button whose keyboard shortcut uses a quieter type role than New and sits on a subtle grouped keybinding background.'],
	}),

	//#endregion
});

function coloredSectionGuides(grouping: SessionsGrouping, appearanceEnabled: boolean): ReturnType<typeof defineSessionsListFixture> {
	return defineSessionsListFixture({
		sessions: [
			{ id: 'grouped', title: 'Review release notes', workspace: 'engine', minutesAgo: 1 },
			{ id: 'workspace', title: 'Verify workspace changes', workspace: 'Engine', workspaceFile: 'Engine', minutesAgo: 2, chats: [{ id: 'review', title: 'Review nested chat' }] },
			{ id: 'environment', title: 'Verify remote changes', workspace: 'docs-site', environment: 'devbox', providerId: 'devbox', minutesAgo: 3 },
			{ id: 'default', title: 'Keep default guide colors', workspace: 'samples', environment: 'cloud', providerId: 'cloud', minutesAgo: 4 },
		],
		environments: REPOSITORY_ENVIRONMENTS,
		groups: [{ id: 'release', name: 'Release work', sessions: ['grouped'], color: 'terminal.ansiMagenta' }],
		workspaces: [{
			uri: getTestWorkspaceFile('Engine'), name: 'Engine',
			folders: [URI.file('/home/user/projects/engine')], owned: true, color: 'terminal.ansiBlue',
		}],
		settings: {
			[AppearanceCustomizationSettings.ENABLED]: appearanceEnabled,
			[SESSIONS_LIST_INDENT_ITEMS_SETTING]: true,
			[SESSIONS_WORKSPACES_ENABLED_SETTING]: true,
			'workbench.tree.renderIndentGuides': 'always',
		},
		view: { grouping, width: 320, height: 380 },
		interaction: { focused: { section: grouping === SessionsGrouping.Environment ? 'environment:devbox' : 'workspace:docs-site' }, listFocused: false },
	}, {
		labels: { kind: 'screenshot' },
		additionalThemes: ['light2026', 'darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['Only the focused, expanded docs-site or devbox section draws a green child guide. The surrounding group and workspace guides and the nested chat guide remain neutral. Stored colors render identically with appearance editing enabled or disabled.'],
		afterRender: ({ instantiationService }) => {
			const groups = instantiationService.get(ISessionGroupsService);
			groups.setSectionAppearance('workspace:docs-site', { color: 'terminal.ansiGreen' });
			groups.setSectionAppearance('environment:devbox', { color: 'terminal.ansiGreen' });
			const release = groups.getGroups().find(group => group.name === 'Release work')!;
			groups.moveSection(grouping === SessionsGrouping.Environment ? 'environment:devbox' : 'workspace:docs-site', release.id);
		},
	});
}
