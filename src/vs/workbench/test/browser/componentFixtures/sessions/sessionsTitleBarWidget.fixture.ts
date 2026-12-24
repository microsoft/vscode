/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { IObservable, constObservable } from '../../../../../base/common/observable.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { URI } from '../../../../../base/common/uri.js';
import { SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { AgentSessionApprovalKind, AgentSessionApprovalModel, IAgentSessionApprovalInfo } from '../../../../contrib/chat/browser/agentSessions/agentSessionApprovalModel.js';
import { IChat, ISession, ISessionWorkspace, SessionStatus } from '../../../../services/sessions/common/session.js';
import { SESSIONS_CHAT_TABS_SETTING, SessionsChatTabsMode } from '../../../../contrib/sessions/common/sessionConfig.js';
import { ISessionsManagementService } from '../../../../contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../contrib/sessions/browser/sessionsService.js';
import { ISessionsProvidersService } from '../../../../contrib/sessions/browser/sessionsProvidersService.js';
import { IAgentHostFilterService } from '../../../../contrib/sessions/common/agentHostFilter.js';
import { BlockedSessionReason, BlockedSessions, IBlockedSession } from '../../../../contrib/sessions/browser/blockedSessions.js';
import { SessionActionFeedback } from '../../../../../sessions/contrib/sessions/browser/sessionActionFeedback.js';
import { SessionsTitleBarWidget } from '../../../../../sessions/contrib/sessions/browser/sessionsTitleBarWidget.js';
import { BlockedSessionsCIFixModel } from '../../../../../sessions/contrib/sessions/browser/blockedSessionsCIFixModel.js';
import { BlockedSessionsIndicatorModel } from '../../../../../sessions/contrib/sessions/browser/blockedSessionsIndicatorModel.js';
import { ITestSessionWithChat, stubSessionHosts, testGridPanes } from '../../../../contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices } from '../fixtureUtils.js';
import { ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { TestSessionWorkspacesService } from '../../../../contrib/sessions/test/browser/testSessionWorkspacesService.js';

// ============================================================================
// Mock helpers
// ============================================================================

function createMockActiveSession(title: string, workspaceLabel?: string, branch?: string): ITestSessionWithChat {
	let workspace: ISessionWorkspace | undefined;
	if (workspaceLabel) {
		const label = workspaceLabel;
		workspace = new class extends mock<ISessionWorkspace>() {
			override readonly label = label;
			override readonly folders = [{
				root: URI.file('/src/vscode'),
				workingDirectory: URI.file(branch ? '/src/vscode.worktrees/feature' : '/src/vscode'),
				name: label,
				description: undefined,
				gitRepository: branch ? {
					uri: URI.file('/src/vscode'),
					workTreeUri: URI.file('/src/vscode.worktrees/feature'),
					branchName: branch,
					baseBranchName: 'main',
					gitHubInfo: constObservable(undefined),
				} : undefined,
			}];
			override readonly isVirtualWorkspace = false;
		}();
	}
	// A chat without its own folders shares the session's workspace.
	const activeChat = new class extends mock<IChat>() {
		override readonly title: IObservable<string> = constObservable('Current chat');
		override readonly workspace: IObservable<ISessionWorkspace | undefined> = constObservable(workspace);
	}();
	return new class extends mock<ITestSessionWithChat>() {
		override readonly icon = Codicon.copilot;
		override readonly title: IObservable<string> = constObservable(title);
		override readonly workspace: IObservable<ISessionWorkspace | undefined> = constObservable(workspace);
		override readonly activeChat: IObservable<IChat> = constObservable(activeChat);
		override readonly isCreated: IObservable<boolean> = constObservable(true);
		override readonly status = this.isCreated.map(created => created ? SessionStatus.Completed : SessionStatus.Untitled);
		override readonly isQuickChat: IObservable<boolean> = constObservable<boolean>(workspace === undefined);
	}();
}

/** A blocked session to synthesize for a fixture. */
interface IBlockedSpec {
	/** Why the session is blocked. */
	readonly reason: BlockedSessionReason;
	/** For `NeedsInput`, the kind of pending approval (terminal vs question). */
	readonly approvalKind?: AgentSessionApprovalKind;
}

/**
 * Build mock blocked sessions plus an approval model that reports the requested
 * approval kind for each session's chat, so the widget classifies them exactly.
 */
function buildBlocked(specs: readonly IBlockedSpec[]): { blocked: IBlockedSession[]; approvalModel: AgentSessionApprovalModel } {
	const approvals = new Map<string, IAgentSessionApprovalInfo>();
	const blocked = specs.map((spec, i): IBlockedSession => {
		const chatResource = URI.parse(`session-chat:/blocked/${i}`);
		if (spec.approvalKind) {
			approvals.set(chatResource.toString(), {
				approvalId: chatResource.toString(),
				kind: spec.approvalKind,
				label: 'npm run build',
				languageId: undefined,
				since: new Date(),
				confirm: () => { },
			});
		}
		const chat = new class extends mock<IChat>() {
			override readonly resource = chatResource;
		}();
		const session = new class extends mock<ISession>() {
			override readonly sessionId = `blocked-${i}`;
			override readonly chats: IObservable<readonly IChat[]> = constObservable([chat]);
		}();
		return { session, reason: spec.reason, occurrenceId: `${spec.reason}:${i}` };
	});
	const approvalModel = new class extends mock<AgentSessionApprovalModel>() {
		override getApproval(resource: URI): IObservable<IAgentSessionApprovalInfo | undefined> {
			return constObservable(approvals.get(resource.toString()));
		}
	}();
	return { blocked, approvalModel };
}

interface ITitleBarState {
	/** The active session whose workspace is shown in the default pill. */
	activeSession?: ITestSessionWithChat;
	chatTabsMode?: SessionsChatTabsMode;
	/** Number of blocked sessions (drives the orange "N sessions require input"). */
	blockedCount?: number;
	/** Explicit typed blocked sessions (drives the specific requires-input message). */
	blocked?: readonly IBlockedSpec[];
	/** Number of recently approved sessions (drives the green "Approved N sessions"). */
	approvedCount?: number;
	hovered?: boolean;
}

// ============================================================================
// Render helper
// ============================================================================

function renderTitleBar(ctx: ComponentFixtureContext, state: ITitleBarState): void {
	const { container, disposableStore } = ctx;

	// Blocked sessions: either an explicit typed list, or a plain count of
	// unclassified needs-input sessions (which yield the generic message).
	const specs: readonly IBlockedSpec[] = state.blocked
		?? Array.from({ length: state.blockedCount ?? 0 }, (): IBlockedSpec => ({ reason: BlockedSessionReason.NeedsInput }));
	const { blocked, approvalModel } = buildBlocked(specs);

	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: (reg) => {
			registerWorkbenchServices(reg);
			reg.defineInstance(IConfigurationService, new TestConfigurationService({
				[SESSIONS_CHAT_TABS_SETTING]: state.chatTabsMode ?? SessionsChatTabsMode.Multiple,
			}));
			reg.defineInstance(ISessionsService, new class extends mock<ISessionsService>() {
				readonly activeSession: IObservable<ITestSessionWithChat | undefined> = constObservable(state.activeSession);
				readonly gridShown: IObservable<readonly (ITestSessionWithChat | undefined)[]> = constObservable<readonly (ITestSessionWithChat | undefined)[]>([]);
				override readonly slotPanes = testGridPanes(this.gridShown);
				override readonly activePane = constObservable(undefined);
				override getRecentlyOpenedSessions() {
					return { recent: [], other: [] };
				}
			}());
			reg.defineInstance(ISessionWorkspacesService, new TestSessionWorkspacesService([], false));
			reg.defineInstance(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
				override readonly onDidChangeSessions = Event.None;
				override readonly onDidChangeSessionTypes = Event.None;
			}());
			reg.defineInstance(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
				override readonly onDidChangeProviders = Event.None;
				override getProvider(): undefined { return undefined; }
			}());
			reg.defineInstance(IAgentHostFilterService, new class extends mock<IAgentHostFilterService>() {
				override readonly onDidChange = Event.None;
				override readonly selectedHostId = undefined;
				override readonly selectedHost = undefined;
			}());
			reg.defineInstance(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() {
				override readonly onDidChangePartVisibility = Event.None;
			}());
			reg.defineInstance(IQuickInputService, new class extends mock<IQuickInputService>() {
				override readonly onShow = Event.None;
			}());
			// The blocked-sessions feature is only enabled outside of stable builds.
			reg.defineInstance(IProductService, new class extends mock<IProductService>() {
				override readonly quality = 'insider';
			}());
		},
	});

	// The widget's pill styles are scoped under `.command-center`, so recreate
	// that ancestor. The command center box sizes itself relative to the
	// viewport, so give the host a representative width.
	container.classList.add('agent-sessions-workbench');
	container.style.width = '460px';
	const commandCenter = append(container, $('.command-center'));
	const widgetHost = append(commandCenter, $('div'));

	const action = new class extends mock<SubmenuItemAction>() {
		override readonly id = 'workbench.agentSessions.titlebar';
		override readonly label = 'Agent Sessions';
		override readonly tooltip = '';
		override readonly enabled = true;
		override async run() { }
	}();

	const sessionActionFeedback = new class extends mock<SessionActionFeedback>() {
		override readonly approvedCount: IObservable<number> = constObservable<number>(state.approvedCount ?? 0);
		override notifyApproved(): void { }
	}();

	const blockedSessionsModel = new class extends mock<BlockedSessions>() {
		override readonly blockedSessions: IObservable<readonly ISession[]> = constObservable(blocked.map(entry => entry.session));
		override readonly blockedSessionsWithReasons: IObservable<readonly IBlockedSession[]> = constObservable(blocked);
	}();

	stubSessionHosts(instantiationService, disposableStore, { session: constObservable(state.activeSession) });

	// A no-op CI-fix model seam: the fixture never clicks "Fix CI", so it only
	// needs to report no sessions hidden. Supplying it avoids the real model,
	// which would depend on services not registered in this fixture.
	const ciFixModel = new class extends mock<BlockedSessionsCIFixModel>() {
		override readonly hiddenSessions: IObservable<ReadonlySet<string>> = constObservable<ReadonlySet<string>>(new Set());
	}();

	const widget = disposableStore.add(instantiationService.createInstance(
		SessionsTitleBarWidget,
		action,
		undefined,
		sessionActionFeedback,
		disposableStore.add(instantiationService.createInstance(BlockedSessionsIndicatorModel, approvalModel, blockedSessionsModel, ciFixModel)),
	));
	widget.render(widgetHost);
	if (state.hovered) {
		widgetHost.classList.add('hovered');
	}
}

// ============================================================================
// Fixtures
// ============================================================================

export default defineThemedFixtureGroup({ path: 'sessions/' }, {

	// Default: shows the active session workspace.
	SessionsTitleBar_ActiveSession: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
		}),
	}),

	SessionsTitleBar_SingleChat: defineComponentFixture({
		expectedVisualDescriptions: [
			'The command center shows a folder icon and "vscode", without a session or chat title.',
		],
		render: ctx => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
			chatTabsMode: SessionsChatTabsMode.Single,
		}),
	}),

	SessionsTitleBar_SingleChatWorktree: defineComponentFixture({
		expectedVisualDescriptions: [
			'The command center shows a worktree icon, "vscode", and the branch "feature/session-branch", without a session or chat title.',
		],
		render: ctx => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode', 'feature/session-branch'),
			chatTabsMode: SessionsChatTabsMode.Single,
		}),
	}),

	SessionsTitleBar_SingleChatNoWorkspace: defineComponentFixture({
		expectedVisualDescriptions: [
			'The command center shows a chat icon and "No workspace", without a session or chat title.',
		],
		render: ctx => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('General help'),
			chatTabsMode: SessionsChatTabsMode.Single,
		}),
	}),

	SessionsTitleBar_NoWorkspace: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Quick chat'),
		}),
	}),
	SessionsTitleBar_Hover: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over the normal command center. In high contrast themes, a dashed active-contrast boundary replaces the resting border without showing a duplicate title hover.'],
		render: ctx => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Audit Agents HC themes', 'Audit Agents HC themes'),
			hovered: true,
		}),
	}),

	// Requires-input: generic orange state (a mix, or unclassified needs-input).
	SessionsTitleBar_RequiresInput: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
			blockedCount: 3,
		}),
	}),

	// Requires-input (terminal): all blocked sessions are waiting on a terminal command.
	SessionsTitleBar_RequiresInputTerminal: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
			blocked: [
				{ reason: BlockedSessionReason.NeedsInput, approvalKind: AgentSessionApprovalKind.Terminal },
				{ reason: BlockedSessionReason.NeedsInput, approvalKind: AgentSessionApprovalKind.Terminal },
			],
		}),
	}),

	// Requires-input (question): all blocked sessions are asking a question.
	SessionsTitleBar_RequiresInputQuestion: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
			blocked: [
				{ reason: BlockedSessionReason.NeedsInput, approvalKind: AgentSessionApprovalKind.Question },
			],
		}),
	}),

	// Requires-input (failing CI): all blocked sessions have failing CI checks.
	SessionsTitleBar_RequiresInputFailingCI: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
			blocked: [
				{ reason: BlockedSessionReason.FailingCI },
				{ reason: BlockedSessionReason.FailingCI },
			],
		}),
	}),

	// Requires-input (mixed): a mix of reasons falls back to the generic message.
	SessionsTitleBar_RequiresInputMixed: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
			blocked: [
				{ reason: BlockedSessionReason.NeedsInput, approvalKind: AgentSessionApprovalKind.Terminal },
				{ reason: BlockedSessionReason.FailingCI },
			],
		}),
	}),

	// Approved (one): transient green confirmation after approving a session action.
	SessionsTitleBar_ApprovedOne: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
			approvedCount: 1,
		}),
	}),

	// Approved (many): green confirmation after approving several sessions in a row.
	// Takes precedence over the orange requires-input state while visible.
	SessionsTitleBar_ApprovedMany: defineComponentFixture({
		render: (ctx) => renderTitleBar(ctx, {
			activeSession: createMockActiveSession('Fix authentication redirect loop', 'vscode'),
			blockedCount: 3,
			approvedCount: 3,
		}),
	}),
});
