/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/changesView.css';
import * as dom from '../../../../base/browser/dom.js';
import { ActionViewItem, BaseActionViewItem, IActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Schemas } from '../../../../base/common/network.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { IObjectTreeElement, ITreeSorter } from '../../../../base/browser/ui/tree/tree.js';
import { ActionRunner, IAction, Separator, SubmenuAction, toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { stripIcons } from '../../../../base/common/iconLabels.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { autorun, constObservable, derived, derivedObservableWithCache, IObservable, IReader, keepObserved, observableFromEvent, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { CountBadge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { basename, dirname, isEqual, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { IButtonConfig, MenuWorkbenchButtonBar, WorkbenchButtonBar } from '../../../../platform/actions/browser/buttonbar.js';
import { getActionBarActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { ActionWidgetDropdownActionViewItem } from '../../../../platform/actions/browser/actionWidgetDropdownActionViewItem.js';
import { MenuId, Action2, MenuItemAction, IMenuService, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IActionWidgetService } from '../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionWidgetDropdownAction, IActionWidgetDropdownActionProvider } from '../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { WorkbenchCompressibleObjectTree } from '../../../../platform/list/browser/listService.js';
import type { ICompressedTreeElement } from '../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { bindContextKey } from '../../../../platform/observable/common/platformObservableUtils.js';
import { ActiveEditorContext } from '../../../common/contextkeys.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { SessionAgentMergeEnabledContext, SessionArtifactIntegrationsEnabledContext, SessionIsActiveContext, DesktopChangesEditorTransitionContext, DesktopLayoutContext, SessionChangesEditorDrawsHeaderContext } from '../../sessions/common/contextkeys.js';
import { SessionChangesEditorInput } from './sessionChangesEditorInput.js';
import { defaultCountBadgeStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceContextService, IWorkspaceFolder, WorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { fillEditorsDragData } from '../../../browser/dnd.js';
import { ResourceLabels } from '../../../browser/labels.js';
import { ViewPane, IViewPaneOptions, ViewAction } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { markOnboardingTarget } from '../../onboarding/browser/spotlight/onboardingTarget.js';
import { CHAT_CATEGORY } from '../../chat/browser/actions/chatActions.js';
import { ChatPetAchievementIds } from '../../chat/browser/chatPetAchievements.js';
import { IChatPetService } from '../../chat/browser/chatPetService.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { createFileIconThemableTreeContainerScope } from '../../files/browser/views/explorerView.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { IWorkspaceFolderLabelService } from '../../../services/workspaces/common/workspaceFolderLabelService.js';
import { IMultiDiffEditorOptions } from '../../../../editor/common/multiDiffEditor.js';
import { isDiffEditor } from '../../../../editor/browser/editorBrowser.js';
import { getChangesEditorLabels } from './changesEditorLabels.js';
import { ISessionChangesService } from './sessionChangesService.js';
import { createSessionActionsInstantiationService } from './sessionActionsHost.js';
import { getWindowHost, ISessionHost, SessionHostKind } from '../../../services/sessions/browser/sessionHost.js';
import { CIStatusWidget } from './checksWidget.js';
import { BRANCH_CHANGES_CHANGESET_ID, getWellKnownChangesetId, GITHUB_REMOTE_FILE_SCHEME, IChat, ISessionChangeset, ISessionChangesetBaseBranchSelection, ISessionFolder, ISessionChangesetOperation, ISessionChangesSummary, ISessionWorkspace, isSessionCreated, SESSION_CHANGES_CHANGESET_ID, SessionChangesetOperationScope, SessionChangesetOperationStatus, SessionStatus, TURN_CHANGES_CHANGESET_ID, UNCOMMITTED_CHANGES_CHANGESET_ID, ISession } from '../../../services/sessions/common/session.js';
import { isAgentHostProviderId } from '../../sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../sessions/common/sessionsManagement.js';
import { Orientation } from '../../../../base/browser/ui/sash/sash.js';
import { IView, LayoutPriority, Sizing, SplitView } from '../../../../base/browser/ui/splitview/splitview.js';
import { Color } from '../../../../base/common/color.js';
import { PANEL_SECTION_BORDER } from '../../../common/theme.js';
import { EditorResourceAccessor, IEditorPane, SideBySideEditor } from '../../../common/editor.js';
import { logChangesViewFileSelect, logChangesViewVersionModeChange, logChangesViewViewModeChange } from '../../sessions/common/sessionsTelemetry.js';
import { ChangesEmptyState } from './changesEmptyState.js';
import { ChecksViewModel } from './checksViewModel.js';
import { REVEAL_CI_CHECKS_COMMAND_ID } from '../../sessions/browser/fixCIChecks.js';
// eslint-disable-next-line local/code-import-patterns -- TODO: move skill button constants out of providers
import { AGENT_HOST_SKILL_BUTTON_UPDATE_PR_ID, isAgentHostSkillButtonId } from '../../sessions/providers/agentHost/browser/agentHostSkillButtons.js';
import { AGENT_HOST_AUTO_MERGE_OPERATION_IDS, AGENT_HOST_COMMIT_CHANGESET_OPERATION_ID, AGENT_HOST_PULL_REQUEST_OPERATION_IDS } from '../../../../platform/agentHost/common/agentHostChangesetOperationService.js';
import { getBaseBranchLabel } from '../../../../platform/agentHost/common/agentHostGitService.js';
import { ActiveSessionContextKeys, CHANGES_VIEW_CONTAINER_ID, CHANGES_VIEW_ID, ChangesContextKeys, ChangesViewMode, IsolationMode, SESSIONS_CHANGES_OPEN_SINGLE_FILE_DIFF_SETTING } from '../../sessions/common/changes.js';
import { buildChangesTreeChildren, ChangesSectionRenderer, ChangesTreeElement, ChangesTreeRenderer, getChangesSectionAriaLabel, getChangesTreeElementId, IChangesFileItem, IChangesRootItem, IChangesTreeRootInfo, isChangesFileItem, isChangesRootItem, isChangesFileResource, isChangesSectionItem, toIChangesFileItem } from './changesViewRenderer.js';
import type { IChangesRepositoryGroup } from '../../sessions/common/changesRepositories.js';
import { ResourceTree } from '../../../../base/common/resourceTree.js';
import { compareFileNames, comparePaths } from '../../../../base/common/comparers.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IMarkdownString } from '../../../../base/common/htmlContent.js';
import { ChangesViewSection, findDefaultChangeset, IChangesDetailsViewState, IChangesDetailsViewStateTransfer, IChangesSessionObservables, IChangesEditorScope, IChangesSessionScope, IChangesViewService, getActiveSessionChanges } from '../../sessions/common/changesViewService.js';
import { ChangesSummaryWidget } from './changesSummaryWidget.js';
import { ChangesStatsWidget, IChangesStats } from '../../../browser/changesStatsWidget.js';
import { Menus } from '../../sessions/browser/menus.js';
import { ISessionsHostLayoutService } from '../../../services/sessions/browser/sessionsHostLayoutService.js';
import { CreatePullRequestContextView, CreatePullRequestFormOpeners, ICreatePullRequestFormSnapshot } from './createPullRequestContextView.js';
import { CreatePullRequestChatRequest } from './createPullRequestChatRequest.js';
import { isSessionPullRequestOperation, ISessionPullRequestOperation } from '../../sessions/common/pullRequestCreation.js';
import { BaseBranchCandidatesState, getBaseBranchSubmenuActions, getBaseBranchSubmenuOptions } from './changesBaseBranchPicker.js';
import { getChangesetWorkingDirectories, ISessionChangesByKind, SessionChangesTestFileSeparator } from './sessionChangesTestFiles.js';

const $ = dom.$;

// --- Constants

const RUN_SESSION_CODE_REVIEW_ACTION_ID = 'sessions.codeReview.run';
export const VERSIONS_PICKER_ACTION_ID = 'chatEditing.versionsPicker';
/** The header of the Changes editor in the desktop layout, as the editor part draws it. */
export const desktopChangesEditorHeader = ContextKeyExpr.and(
	DesktopLayoutContext,
	ContextKeyExpr.or(ActiveEditorContext.isEqualTo(SessionChangesEditorInput.EDITOR_ID), DesktopChangesEditorTransitionContext)
);
const EMPTY_FILE_CHANGES_MIN_HEIGHT = 140;
const CHAT_PET_CREATE_PULL_REQUEST_ACTION_IDS = new Set([
	'create-pr',
	'create-pr-auto-merge',
	'create-pr-auto-squash',
	'create-pr-auto-rebase',
	'create-pr-agent-merge',
	'github.copilot.chat.createPullRequestCopilotCLIAgentSession.createPR',
	'workbench.action.agentSessions.runSkill.createPR',
]);

/** Breathing room rendered beneath the last file row when the whole list fits. */
const TREE_PANE_LIST_BOTTOM_PADDING = 12;

/** The file changes section always reserves room for at least this many file rows. */
const TREE_PANE_MIN_VISIBLE_ROWS = 5;

export function unlockChatPetCreatePullRequestAchievement(actionId: string, chatPetService: IChatPetService): boolean {
	return CHAT_PET_CREATE_PULL_REQUEST_ACTION_IDS.has(actionId)
		&& chatPetService.unlockAchievement(ChatPetAchievementIds.CreatePullRequest);
}

// --- ButtonBar widget

/**
 * Common surface for the changes action button-bar widgets so hosts (e.g. the
 * editor-title actions bar) can react to and query whether any action rendered.
 */
interface IChangesButtonBarWidget extends IDisposable {
	/** Fires whenever the rendered actions change. */
	readonly onDidChangeActions: Event<void>;
	/** Whether the widget currently renders at least one action. */
	readonly hasActions: boolean;
}

/** Resolves the session and chat of the window of `host` together with their changes observables. */
export function createChangesSessionScope(changesViewService: IChangesViewService, host: ISessionHost): IChangesSessionScope {
	const windowHost = getWindowHost(host);
	const isMainWindow = windowHost.kind === SessionHostKind.MainWindow;
	const { session, chat } = windowHost;
	return { session, chat, isMainWindow, hostCommandContext: windowHost.commandContext, changes: isMainWindow ? getActiveSessionChanges(changesViewService) : changesViewService.getSessionChanges(session, chat) };
}

/**
 * The Changes editor, which shows the diffs of the changes of a session one after another. While it is the active editor
 * and shows the changes of the session of a Changes view, that view selects the file the user is looking at in it.
 */
export interface IChangesEditorPane {
	/**
	 * The session whose changes its diffs show, from its input. In the main window its scope is the session the window shows
	 * instead, which it keeps showing the diffs of until it is given another input.
	 */
	readonly shownSession: IObservable<URI | undefined>;
	/** The file of the diff the user is looking at, as {@link IChangesFileItem.uri} names it. */
	readonly currentFile: IObservable<URI | undefined>;
}

function isChangesEditorPane(pane: IEditorPane | undefined): pane is IEditorPane & IChangesEditorPane {
	return pane?.getId() === SessionChangesEditorInput.EDITOR_ID;
}

/**
 * The scope of a Changes editor that shows the changes of `source`. Outside the main window, one that names a chat is the scope
 * of that chat, as are its diffs, whichever chat its window shows; otherwise it is the scope of the window of `host`.
 *
 * With `followsInput`, as in an editor window, whose window neither mounts the workspace of its session nor binds its keys,
 * it is the scope of the session of `source` in any window: of the chat it names, else of the chat the window shows of that
 * session, as are its diffs, while the window shows it.
 */
export function createChangesEditorScope(changesViewService: IChangesViewService, sessionsManagementService: ISessionsManagementService, host: ISessionHost, source: IObservable<{ readonly session: URI; readonly chat: URI | undefined } | undefined>, followsInput = false): IChangesSessionScope {
	const windowHost = getWindowHost(host);
	if (followsInput) {
		const sessionsChangedOfInput = observableSignalFromEvent('changesEditorScope.inputSessions', sessionsManagementService.onDidChangeSessions);
		const inputSession = derived(reader => {
			const value = source.read(reader);
			if (!value) {
				return undefined;
			}
			sessionsChangedOfInput.read(reader);
			return sessionsManagementService.getSession(value.session);
		});
		// One that names no chat shows the changes of the chat the window shows of its session, and keeps those it last showed
		// once the window shows another session (see `getChangesEditorChanges`): then it has no session to act on, rather than
		// act on changes other than those it shows.
		const shown = derived(reader => {
			const value = source.read(reader);
			if (!value) {
				return { session: windowHost.session.read(reader), chat: windowHost.chat.read(reader) };
			}
			const ofInput = inputSession.read(reader);
			if (value.chat) {
				return { session: ofInput, chat: ofInput?.chats.read(reader).find(candidate => isEqual(candidate.resource, value.chat)) };
			}
			return ofInput && windowHost.session.read(reader) === ofInput ? { session: ofInput, chat: windowHost.chat.read(reader) } : undefined;
		});
		const session = derived(reader => shown.read(reader)?.session);
		const chat = derived(reader => shown.read(reader)?.chat);
		return { session, chat, isMainWindow: false, hostCommandContext: windowHost.commandContext, changes: changesViewService.getSessionChanges(session, chat) };
	}
	if (windowHost.kind === SessionHostKind.MainWindow) {
		return createChangesSessionScope(changesViewService, host);
	}
	const sessionsChanged = observableSignalFromEvent('changesEditorScope.sessions', sessionsManagementService.onDidChangeSessions);
	const named = derived(reader => {
		const value = source.read(reader);
		if (!value?.chat) {
			return undefined;
		}
		sessionsChanged.read(reader);
		return { session: sessionsManagementService.getSession(value.session), chat: value.chat };
	});
	const session = derived(reader => {
		const value = named.read(reader);
		return value ? value.session : windowHost.session.read(reader);
	});
	const chat = derived(reader => {
		const value = named.read(reader);
		return value ? value.session?.chats.read(reader).find(candidate => isEqual(candidate.resource, value.chat)) : windowHost.chat.read(reader);
	});
	return { session, chat, isMainWindow: false, hostCommandContext: windowHost.commandContext, changes: changesViewService.getSessionChanges(session, chat) };
}

class ChangesMenuWorkbenchButtonBarWidget extends Disposable implements IChangesButtonBarWidget {

	private readonly _onDidChangeActions = this._register(new Emitter<void>());
	readonly onDidChangeActions = this._onDidChangeActions.event;

	private _currentButtonBar: MenuWorkbenchButtonBar | undefined;
	get hasActions(): boolean { return (this._currentButtonBar?.buttons.length ?? 0) > 0; }

	constructor(
		container: HTMLElement,
		changes: IChangesSessionObservables,
		hasGitOperationInProgressObs: IObservable<boolean>,
		@IMenuService menuService: IMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IKeybindingService keybindingService: IKeybindingService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IHoverService hoverService: IHoverService,
		@IChatPetService chatPetService: IChatPetService,
	) {
		super();

		const outgoingChangesObs = derivedObservableWithCache<number | undefined>(this, (reader, lastValue) => {
			const activeSessionState = changes.stateObs.read(reader);
			const hasGitOperationInProgress = hasGitOperationInProgressObs.read(reader);
			if (hasGitOperationInProgress) {
				return lastValue;
			}

			return activeSessionState?.outgoingChanges;
		});

		const runningLabelObs = observableValue<string | IMarkdownString | undefined>(this, undefined);
		const sessionIsActiveObs = observableFromEvent(Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(new Set([SessionIsActiveContext.key]))), () => SessionIsActiveContext.getValue(contextKeyService) ?? false);

		// Clear the running label override
		this._register(autorun(reader => {
			if (!hasGitOperationInProgressObs.read(reader)) {
				runningLabelObs.set(undefined, undefined);
			}
		}));

		this._register(autorun(reader => {
			const hasGitOperationInProgress = hasGitOperationInProgressObs.read(reader);
			sessionIsActiveObs.read(reader);
			const sessionResource = changes.resourceObs.read(reader);
			const outgoingChanges = outgoingChangesObs.read(reader) ?? 0;

			const buttonBar = new MenuWorkbenchButtonBar(
				container,
				MenuId.AgentsChangesToolbar,
				{
					telemetrySource: 'changesView',
					renderSecondaryActions: false,
					menuOptions: sessionResource
						? { arg: sessionResource }
						: { shouldForwardArgs: true },
					buttonConfigProvider: (action, index) => {
						const configuration = this._getButtonConfiguration(action, outgoingChanges, hasGitOperationInProgress, runningLabelObs);
						return index === 0
							? { ...configuration, showIcon: true, showLabel: true }
							: configuration;
					}
				},
				menuService, contextKeyService, contextMenuService, keybindingService, telemetryService, hoverService
			);

			// Set the running label override
			reader.store.add(buttonBar.onWillRun(e => {
				runningLabelObs.set(e.action.label, undefined);
				unlockChatPetCreatePullRequestAchievement(e.action.id, chatPetService);
			}));

			this._currentButtonBar = buttonBar;
			reader.store.add(buttonBar.onDidChange(() => this._onDidChangeActions.fire()));
			this._onDidChangeActions.fire();

			reader.store.add(buttonBar);
		}));
	}

	private _getButtonConfiguration(action: IAction, outgoingChanges: number, hasGitOperationInProgress: boolean, runningLabelObs: IObservable<string | IMarkdownString | undefined>): IButtonConfig | undefined {
		if (
			action.id === 'github.copilot.sessions.commit' ||
			action.id === 'github.copilot.chat.createPullRequestCopilotCLIAgentSession.createPR'
		) {
			if (!hasGitOperationInProgress) {
				return { showIcon: true, showLabel: true, isSecondary: false };
			}
			// The spinner takes the place of the icon while the operation runs,
			// so the label carries no icon of its own.
			const customLabelObs = derived(reader => runningLabelObs.read(reader) ?? action.label);
			return { showIcon: true, showLabel: true, isSecondary: false, showSpinner: true, customLabelObs };
		}
		if (
			action.id === 'github.copilot.sessions.sync' ||
			action.id === 'github.copilot.sessions.commitAndSync'
		) {
			const labelWithCount = outgoingChanges > 0
				? `${action.label} ${outgoingChanges}↑`
				: `${action.label}`;
			return { showIcon: true, showLabel: true, isSecondary: false, customLabel: labelWithCount, showSpinner: hasGitOperationInProgress };
		}
		if (action.id === AGENT_HOST_SKILL_BUTTON_UPDATE_PR_ID) {
			const customLabel = outgoingChanges > 0
				? `${action.label} ${outgoingChanges}↑`
				: action.label;
			return { customLabel, showIcon: true, showLabel: true, isSecondary: false };
		}
		if (
			action.id === RUN_SESSION_CODE_REVIEW_ACTION_ID ||
			action.id === 'chatEditing.viewAllSessionChanges' ||
			action.id === 'github.copilot.chat.openPullRequestCopilotCLIAgentSession.openPR'
		) {
			return { showIcon: true, showLabel: false, isSecondary: true };
		}
		if (action.id === 'agentFeedbackEditor.action.submitActiveSession') {
			return { showIcon: false, showLabel: true, isSecondary: false };
		}
		if (
			action.id === 'github.copilot.chat.createPullRequestCopilotCLIAgentSession.createPR' ||
			action.id === 'github.copilot.chat.mergeCopilotCLIAgentSessionChanges.merge' ||
			action.id === 'github.copilot.chat.checkoutPullRequestReroute' ||
			action.id === 'pr.checkoutFromChat' ||
			action.id === 'github.copilot.sessions.initializeRepository' ||
			action.id === 'agentSession.restore' ||
			action.id === 'sessions.action.fixCIChecks' ||
			isAgentHostSkillButtonId(action.id)
		) {
			return { showIcon: true, showLabel: true, isSecondary: false };
		}

		// Unknown actions (e.g. extension-contributed): only hide the label when an icon is present.
		if (action instanceof MenuItemAction) {
			const icon = action.item.icon;
			if (icon) {
				// Icon-only button (no forced secondary state so primary/secondary can be inferred).
				return { showIcon: true, showLabel: false };
			}
		}

		// Fall back to default button behavior for actions without an icon.
		return undefined;
	}
}

// --- ButtonBar widget (Agent Host)

/**
 * Menu group on {@link Menus.ChangesOperationsDropdown} whose action
 * takes over the primary button of the changes button bar. Every other group
 * on that menu only contributes dropdown entries.
 */
export const CHANGES_OPERATIONS_DROPDOWN_PRIMARY_GROUP = 'primary';

export function isChangesActionsWorkspaceReady(session: ISession | undefined, chat: IChat | undefined, mountedFolders: readonly IWorkspaceFolder[], reader: IReader | undefined): boolean {
	if (!session || !isSessionCreated(session, reader) || session.isQuickChat?.read(reader)) {
		return true;
	}
	const workspace = chat?.workspace.read(reader);
	return !!workspace
		&& workspace.folders.length === mountedFolders.length
		&& workspace.folders.every((folder, index) => isEqual(folder.workingDirectory, mountedFolders[index].uri));
}

const AGENT_MERGE_ENABLED_CONTEXT_KEYS: ReadonlySet<string> = new Set([SessionAgentMergeEnabledContext.key]);
const ARTIFACT_INTEGRATIONS_ENABLED_CONTEXT_KEYS: ReadonlySet<string> = new Set([SessionArtifactIntegrationsEnabledContext.key]);
const CHANGES_EDITOR_TRANSITION_CONTEXT_KEYS: ReadonlySet<string> = new Set([DesktopChangesEditorTransitionContext.key]);

class ChangesWorkbenchButtonBarWidget extends Disposable implements IChangesButtonBarWidget {

	private readonly _buttonBar: WorkbenchButtonBar;
	readonly onDidChangeActions: Event<void>;
	get hasActions(): boolean { return this._buttonBar.buttons.length > 0; }

	/** Signature of the last logged button bar, so only changes are logged. */
	private _lastLoggedButtonBar: string | undefined;

	constructor(
		container: HTMLElement,
		source: IChangesSessionScope,
		excludedOperationIds: ReadonlySet<string>,
		formOpeners: CreatePullRequestFormOpeners | undefined,
		@IMenuService menuService: IMenuService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IChatPetService chatPetService: IChatPetService,
		@ILogService private readonly logService: ILogService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@INotificationService notificationService: INotificationService,
	) {
		super();

		const { session: sessionObs, chat: chatObs, changes, isMainWindow, hostCommandContext } = source;
		const menu = this._register(menuService.createMenu(MenuId.AgentsChangesToolbar, contextKeyService, { emitEventsForSubmenuChanges: true }));
		const dropdownMenu = this._register(menuService.createMenu(Menus.ChangesOperationsDropdown, contextKeyService, { emitEventsForSubmenuChanges: true }));
		const createPullRequestContextView = this._register(instantiationService.createInstance(CreatePullRequestContextView));
		const createPullRequestChatRequest = instantiationService.createInstance(CreatePullRequestChatRequest);
		this._register(autorun(reader => {
			changes.resourceObs.read(reader);
			createPullRequestContextView.close();
		}));
		// Whether the primary button's work is in flight. Read by the button
		// config provider below, which `buttonBar.update` calls synchronously
		// from the same autorun that computes it.
		let primaryIsBusy = false;
		let primaryCustomLabel: string | undefined;

		const buttonBar = this._buttonBar = this._register(instantiationService.createInstance(
			WorkbenchButtonBar,
			container,
			{
				telemetrySource: 'changesView',
				renderSecondaryActions: false,
				buttonConfigProvider: (action, index) => {
					return index === 0
						? { showIcon: true, showLabel: true, customLabel: primaryCustomLabel ?? stripIcons(action.label), showSpinner: primaryIsBusy }
						: { showIcon: true, showLabel: false };
				}
			}
		));
		this._register(buttonBar.onWillRun(e => {
			const operation = changes.changesetOperationsObs.get().find(operation => operation.id === e.action.id);
			if (!operation || !isSessionPullRequestOperation(operation)) {
				unlockChatPetCreatePullRequestAchievement(e.action.id, chatPetService);
			}
		}));
		// The button bar's action runner catches what an operation throws, such
		// as a merge the agent host rejects, so report it here.
		this._register(buttonBar.onDidRun(({ action, error }) => {
			if (error && !isCancellationError(error)) {
				this.logService.error(`[ChangesWorkbenchButtonBarWidget] Changeset operation failed: operation=${action.id}`, error);
				notificationService.error(error);
			}
		}));
		this.onDidChangeActions = Event.signal(buttonBar.onDidChange);

		const menuChanged = observableSignalFromEvent(this, menu.onDidChange);
		const menuActionsObs = derived(reader => {
			menuChanged.read(reader);
			// A bar of a session other than the main window's, such as in a chat window, names its session to its actions,
			// as the bar of a non-agent-host session does, rather than leaving them to act on whichever session is active.
			const session = !isMainWindow ? sessionObs.read(reader) : undefined;
			if (!session) {
				return getActionBarActions(menu.getActions({ shouldForwardArgs: true }));
			}
			// Of the chat whose changes these are, which a Changes editor can name while its window shows another
			const chat = chatObs.read(reader);
			return getActionBarActions(actionsNamingSession(
				menu.getActions({ args: [chat ? { session, chat } : session, undefined, hostCommandContext], shouldForwardArgs: true }),
				menu.getActions({ arg: session.resource, shouldForwardArgs: true }),
			));
		});

		const agentMergeEnabledObs = observableFromEvent(Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(AGENT_MERGE_ENABLED_CONTEXT_KEYS)), () =>
			contextKeyService.getContextKeyValue<boolean>(SessionAgentMergeEnabledContext.key) === true);
		const artifactIntegrationsEnabledObs = observableFromEvent(Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(ARTIFACT_INTEGRATIONS_ENABLED_CONTEXT_KEYS)), () =>
			SessionArtifactIntegrationsEnabledContext.getValue(contextKeyService) === true);
		const changesEditorTransitionObs = observableFromEvent(Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(CHANGES_EDITOR_TRANSITION_CONTEXT_KEYS)), () =>
			DesktopChangesEditorTransitionContext.getValue(contextKeyService) === true);
		const workspaceFoldersObs = observableFromEvent(workspaceContextService.onDidChangeWorkspaceFolders, () =>
			workspaceContextService.getWorkspace().folders);

		const openPullRequestForm = (op: ISessionPullRequestOperation, restore?: ICreatePullRequestFormSnapshot) => {
			const state = changes.stateObs.read(undefined);
			const session = sessionObs.read(undefined);
			// The chat whose changes the form was opened from, even if the user switches chats meanwhile.
			const chat = chatObs.read(undefined);
			// The button is shown by now, so this is its window rather than the one it was rendered in.
			const windowId = dom.getWindowId(dom.getWindow(container));
			createPullRequestContextView.show(container, op.pullRequestCreation, {
				chat: chat?.resource,
				branchName: state?.branchName,
				baseBranchName: state?.baseBranchName,
				artifactIntegrations: artifactIntegrationsEnabledObs.read(undefined),
				restore,
				sendToChat: session ? options => createPullRequestChatRequest.send(session, options, op.pullRequestCreation, chat) : undefined,
				onRestoreFocus: () => buttonBar.buttons[0]?.focus(),
				reopen: formOpeners ? snapshot => formOpeners.open(op.pullRequestCreation, windowId, snapshot) : undefined,
			}, options => {
				if (!options.draft) {
					unlockChatPetCreatePullRequestAchievement(op.id, chatPetService);
				}
			});
		};
		if (formOpeners) {
			// Lets a form that this bar's predecessor opened open again from this bar's button.
			this._register(autorun(reader => {
				const op = changes.changesetOperationsObs.read(reader).find((op): op is ISessionPullRequestOperation =>
					op.scopes.includes(SessionChangesetOperationScope.Changeset) && !excludedOperationIds.has(op.id) && isSessionPullRequestOperation(op));
				if (op) {
					reader.store.add(formOpeners.register(op.pullRequestCreation, container, snapshot => openPullRequestForm(op, snapshot)));
				}
			}));
		}

		// Client-side entries that belong *inside* the operations dropdown rather
		// than beside it. The `primary` group is special: an action contributed
		// there takes over the primary button when it applies, which is how
		// Agent Merge can own the button without the widget knowing about it.
		//
		// A submenu contributed to that group names related actions. Its first
		// entry is the primary invocation; the button's dropdown carries the
		// remaining entries together with unrelated operations.
		const dropdownMenuChanged = observableSignalFromEvent(this, dropdownMenu.onDidChange);
		const dropdownMenuActionsObs = derived(reader => {
			dropdownMenuChanged.read(reader);
			// Its actions, such as those of Agent Merge, act on the session of this bar, such as that of a chat window,
			// rather than on whichever session is active.
			const dropdownSession = sessionObs.read(reader);
			const dropdownChat = !isMainWindow ? chatObs.read(reader) : undefined;
			const groups = dropdownMenu.getActions({ args: [dropdownSession && dropdownChat ? { session: dropdownSession, chat: dropdownChat } : dropdownSession, undefined, hostCommandContext], shouldForwardArgs: true });
			const primaryGroup = groups.find(([group]) => group === CHANGES_OPERATIONS_DROPDOWN_PRIMARY_GROUP)?.[1] ?? [];
			const rest = groups.filter(([group]) => group !== CHANGES_OPERATIONS_DROPDOWN_PRIMARY_GROUP).map(([, actions]) => actions);
			const contributed = primaryGroup[0];
			const delegated = contributed instanceof SubmenuItemAction ? contributed.actions[0] : undefined;
			const primary = contributed instanceof SubmenuItemAction && delegated
				? toAction({
					id: delegated.id,
					label: delegated.label,
					tooltip: delegated.tooltip,
					enabled: delegated.enabled,
					// Wrapping the submenu in a plain action would drop the icon
					// its menu item declared, so it is carried over the way any
					// action carries one.
					class: ThemeIcon.isThemeIcon(contributed.item.icon) ? ThemeIcon.asClassName(contributed.item.icon) : undefined,
					run: () => delegated.run(),
				})
				: contributed instanceof SubmenuItemAction ? undefined : contributed;
			return { primary, contributed, isAgentMerge: contributed instanceof SubmenuItemAction && contributed.item.submenu === Menus.ChangesAgentMerge, groups: primaryGroup.length > 0 ? [primaryGroup, ...rest] : rest };
		});

		const operationActionGroupsObs = derived<{ readonly groups: IAction[][]; readonly hasRunning: boolean }>(reader => {
			// Of one repository shown on its own, its own changeset
			const changeset = changes.operationsChangesetObs.read(reader);
			if (!changeset) {
				return { groups: [], hasRunning: false };
			}

			// Agent Merge replaces the auto-merge operations on this bar, so they
			// are dropped from the button and its dropdown. They stay advertised
			// by the host because the Agent Merge menu keys off them to know it
			// should stand in (see `agentMergeOwnsPrimaryButton`); where Agent
			// Merge is unavailable this state simply offers no button.
			//
			// With artifact integrations, the pull request artifact offers the
			// pull request operations, such as Mark Ready and Merge, instead.
			const hidesPullRequestOperations = artifactIntegrationsEnabledObs.read(reader);
			const operations = changes.changesetOperationsObs.read(reader);
			const changesetOperations = operations
				.filter(op => op.scopes.includes(SessionChangesetOperationScope.Changeset))
				.filter(op => !AGENT_HOST_AUTO_MERGE_OPERATION_IDS.has(op.id))
				.filter(op => !hidesPullRequestOperations || !AGENT_HOST_PULL_REQUEST_OPERATION_IDS.has(op.id))
				.filter(op => !excludedOperationIds.has(op.id));

			const toOperationAction = (op: ISessionChangesetOperation) => toAction({
				id: op.id,
				label: op.label,
				// The button renders the icon the action carries; a running
				// operation shows the animated spinner in its place.
				class: op.icon ? ThemeIcon.asClassName(op.icon) : undefined,
				tooltip: op.description ?? op.label,
				enabled: op.status !== SessionChangesetOperationStatus.Disabled && op.status !== SessionChangesetOperationStatus.Running,
				run: () => {
					if (isSessionPullRequestOperation(op)) {
						openPullRequestForm(op);
						return;
					}
					this.logService.info(`[ChangesWorkbenchButtonBarWidget] Invoking changeset operation from the title bar: operation=${op.id}`);
					return changeset.invokeOperation(op.id);
				},
			});

			// Group the remaining changeset-scoped operations by their
			// group identifier, preserving the order in which groups
			// are first encountered.
			const groups = new Map<string | undefined, IAction[]>();
			for (const op of changesetOperations) {
				// Skip the running operations as they will be handled separately
				if (op.status === SessionChangesetOperationStatus.Running) {
					continue;
				}

				const action = toOperationAction(op);
				const groupActions = groups.get(op.group);
				if (groupActions) {
					groupActions.push(action);
				} else {
					groups.set(op.group, [action]);
				}
			}

			// Running operations are extracted into a dedicated group that appears first
			// so that the running operation acts as the primary action of the dropdown.
			const runningActions = changesetOperations
				.filter(op => op.status === SessionChangesetOperationStatus.Running)
				.map(toOperationAction);

			return {
				groups: [
					...(runningActions.length > 0
						? [runningActions]
						: []),
					...groups.values(),
				],
				hasRunning: runningActions.length > 0,
			};
		});

		this._register(autorun(reader => {
			const isLoading = changes.loadingObs.read(reader);
			if (changesEditorTransitionObs.read(reader) || isLoading) {
				return;
			}

			// Resource-scoped Git settings can change the advertised operations once the new chat's folders are mounted.
			// Only the main window's session is mounted: the bar of another session, such as in a chat window, never waits.
			if (isMainWindow && !isChangesActionsWorkspaceReady(sessionObs.read(reader), chatObs.read(reader), workspaceFoldersObs.read(reader), reader)) {
				if (buttonBar.buttons.length > 0) {
					buttonBar.update([], []);
				}
				return;
			}

			const operations = operationActionGroupsObs.read(reader);
			const menuActions = menuActionsObs.read(reader);
			const dropdownMenuActions = dropdownMenuActionsObs.read(reader);

			const primaryActions: IAction[] = [];
			// A running operation always keeps the primary button so its spinner
			// stays visible; otherwise a contributed primary entry wins over the
			// first advertised operation.
			const usesContributedPrimary = !operations.hasRunning && dropdownMenuActions.primary !== undefined;
			const primaryAction = usesContributedPrimary ? dropdownMenuActions.primary : operations.groups[0]?.[0];

			// The bar renders a single button, so while an operation owns it the
			// actions of the toolbar's submenus, such as Submit Feedback, join
			// its dropdown rather than being dropped behind it.
			const toolbarActions = primaryAction ? getChangesToolbarDropdownActions(menuActions.primary) : [];

			// The button bar treats the first entry of a submenu as the button
			// itself and the remainder as the dropdown, so the primary has to
			// lead. A contributed primary only names its own actions, so the
			// menu entry it came from is dropped rather than repeated below it.
			const groups = [...operations.groups, ...dropdownMenuActions.groups, toolbarActions]
				.map(group => group.filter(action => action !== dropdownMenuActions.contributed))
				.filter(group => group.length > 0);
			const entryCount = groups.reduce((count, group) => count + group.length, 0);

			if (primaryAction && (usesContributedPrimary ? entryCount > 0 : entryCount > 1)) {
				// Join the groups with separators to
				// visually separate related operations.
				const dropdownActions: IAction[] = usesContributedPrimary ? [primaryAction] : [];
				for (const group of groups) {
					if (dropdownActions.length > 0) {
						dropdownActions.push(new Separator());
					}
					dropdownActions.push(...group);
				}

				primaryActions.push(new SubmenuAction('changesView.operations.primary.dropdown', primaryAction.label, dropdownActions));
			} else if (primaryAction) {
				primaryActions.push(primaryAction);
			}

			primaryActions.push(...menuActions.primary);

			// A contributed primary is a group label rather than an action, so it
			// cannot report progress itself. Agent Merge is busy for as long as
			// it is enabled, since it watches the pull request continuously.
			primaryIsBusy = usesContributedPrimary
				? dropdownMenuActions.isAgentMerge && agentMergeEnabledObs.read(reader)
				: operations.hasRunning;
			primaryCustomLabel = usesContributedPrimary ? stripIcons(dropdownMenuActions.contributed?.label ?? primaryAction?.label ?? '') : undefined;
			buttonBar.update(primaryActions, menuActions.secondary);

			this._logButtonBar(primaryAction, usesContributedPrimary, operations.hasRunning, primaryIsBusy, groups, menuActions.primary);
		}));
	}

	/**
	 * Logs what the titlebar button bar actually renders, whenever that
	 * changes. The autorun below re-runs on every git, GitHub, menu and
	 * context-key change, so only transitions are logged.
	 */
	private _logButtonBar(
		primaryAction: IAction | undefined,
		usesContributedPrimary: boolean,
		hasRunningOperation: boolean,
		showsSpinner: boolean,
		dropdownGroups: readonly IAction[][],
		trailingActions: readonly IAction[],
	): void {
		const primaryLabel = primaryAction ? stripIcons(primaryAction.label) : undefined;
		const dropdownIds = dropdownGroups.flat().map(action => action.id);
		const signature = JSON.stringify([primaryAction?.id, primaryLabel, usesContributedPrimary, hasRunningOperation, showsSpinner, dropdownIds, trailingActions.map(action => action.id)]);
		if (this._lastLoggedButtonBar === signature) {
			return;
		}
		this._lastLoggedButtonBar = signature;

		if (!primaryAction) {
			this.logService.info(`[ChangesWorkbenchButtonBarWidget] Title bar button hidden: no primary action is available${trailingActions.length > 0 ? `, trailing=[${trailingActions.map(action => action.id).join(', ')}]` : ''}`);
			return;
		}

		// `source` answers "why is *this* button showing" at a glance: a running
		// operation pins the button, a contributed primary (e.g. Agent Merge)
		// takes it over, otherwise it is the host's first advertised operation.
		const source = hasRunningOperation
			? 'running-operation'
			: usesContributedPrimary ? 'contributed-menu' : 'advertised-operation';
		this.logService.info(`[ChangesWorkbenchButtonBarWidget] Title bar button: label="${primaryLabel}", id=${primaryAction.id}, source=${source}, spinner=${showsSpinner}, dropdown=[${dropdownIds.join(', ')}]`);
	}
}

/**
 * Changeset operations that the desktop title bar never renders because
 * they are contributed to the Changes editor header toolbar instead.
 */
const TITLE_BAR_EXCLUDED_OPERATION_IDS: ReadonlySet<string> = new Set([AGENT_HOST_COMMIT_CHANGESET_OPERATION_ID]);

/**
 * Renders the session changes action button-bar (e.g. "Create Pull Request") into
 * a container, choosing the agent-host or git variant based on the session of its source.
 * Used to host the actions in the desktop Changes editor header.
 */
export class ChangesActionsBar extends Disposable {
	constructor(
		container: HTMLElement,
		source: IChangesSessionScope,
		excludedOperationIds: ReadonlySet<string>,
		formOpeners: CreatePullRequestFormOpeners | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();

		container.classList.add('changes-actions-bar');
		this._register(markOnboardingTarget(container, 'sessions.changes.actions'));

		const hasGitOperationInProgressGlobalObs = observableFromEvent(Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(new Set(['sessions.hasGitOperationInProgress']))), () =>
			contextKeyService.getContextKeyValue('sessions.hasGitOperationInProgress') === true);
		const hasGitOperationInProgressObs = derived(reader => {
			if (hasGitOperationInProgressGlobalObs.read(reader)) {
				return true;
			}
			return source.changes.stateObs.read(reader)?.hasGitOperationInProgress === true;
		});

		const isAgentHostSessionObs = derived(reader => {
			const activeSession = source.session.read(reader);
			return activeSession ? isAgentHostProviderId(activeSession.providerId) : false;
		});

		let currentWidget: IChangesButtonBarWidget | undefined;
		const updateVisibility = () => {
			const visible = currentWidget?.hasActions ?? false;
			dom.setVisibility(visible, container);
		};

		this._register(autorun(reader => {
			dom.clearNode(container);

			const widget = isAgentHostSessionObs.read(reader)
				? instantiationService.createInstance(ChangesWorkbenchButtonBarWidget, container, source, excludedOperationIds, formOpeners)
				: instantiationService.createInstance(ChangesMenuWorkbenchButtonBarWidget, container, source.changes, hasGitOperationInProgressObs);
			reader.store.add(widget);
			currentWidget = widget;
			reader.store.add(widget.onDidChangeActions(() => updateVisibility()));
			updateVisibility();
		}));

		this._register(autorun(reader => {
			source.session.read(reader)?.status.read(reader);
			updateVisibility();
		}));
	}

}

// --- Editor header menus (desktop): actions contribute to the group-owned
// primary/secondary header menus and gate themselves to the Changes editor.

export const CHANGES_HEADER_ACTIONS_ID = 'workbench.changesView.headerActions';

/** Renders the {@link ChangesActionsBar} widget as the Create Pull Request title-bar action item. */
/**
 * The actions of a menu that name a session: those of extensions, which the API gives its resource, from
 * `withResource`; the others from `withSession`, which get the session itself, which names it whichever window has
 * focus. Both are the actions of the same menu.
 */
export function actionsNamingSession<T extends MenuItemAction | SubmenuItemAction>(withSession: [string, T[]][], withResource: [string, T[]][]): [string, T[]][] {
	return withSession.map(([group, actions], groupIndex) => [group, actions.map((action, index) => action instanceof MenuItemAction && action.item.source ? withResource[groupIndex]?.[1][index] ?? action : action)]);
}

/**
 * The actions of the submenus of the Changes toolbar, such as Apply Actions with Submit Feedback, as entries of the
 * dropdown of the operation that owns the button, such as Merge Changes: the button bar renders only its first action,
 * so the submenu itself would never show, and the dropdown is a flat list.
 */
export function getChangesToolbarDropdownActions(actions: readonly IAction[]): IAction[] {
	return actions.flatMap(action => action instanceof SubmenuAction
		? action.actions.filter(child => !(child instanceof Separator))
		: []);
}

export class ChangesActionsBarActionViewItem extends BaseActionViewItem {
	constructor(
		action: IAction,
		options: IActionViewItemOptions,
		/** Shared by the title bar's items over time, so a Create PR form survives its button being rendered again. */
		private readonly formOpeners: CreatePullRequestFormOpeners | undefined,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChangesViewService private readonly changesViewService: IChangesViewService,
		@ISessionHost private readonly sessionHost: ISessionHost,
	) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const scope = createChangesSessionScope(this.changesViewService, this.sessionHost);
		let instantiationService = this.instantiationService;
		if (!scope.isMainWindow) {
			// The globally bound session action context keys belong to the active session.
			const host = createSessionActionsInstantiationService(this.instantiationService, container, scope);
			this._register(host.store);
			instantiationService = host.instantiationService;
		}
		this._register(instantiationService.createInstance(ChangesActionsBar, container, scope, TITLE_BAR_EXCLUDED_OPERATION_IDS, this.formOpeners));
	}
}

export interface IChangesPickerLabel {
	readonly label: string;
	readonly tooltip?: string;
	readonly isNonDefault: boolean;
}

export function createChangesPickerLabelObservable(owner: object, changes: IChangesSessionObservables): IObservable<IChangesPickerLabel | undefined> {
	return derivedObservableWithCache<(IChangesPickerLabel & { readonly changesetLabel: string }) | undefined>(owner, (reader, lastValue) => {
		const changeset = changes.changesetObs.read(reader);
		if (!changeset && changes.changesetsLoadingObs.read(reader)) {
			// Keeps the label stable, but without a base branch the incoming changesets may not share.
			return lastValue && { ...lastValue, label: lastValue.changesetLabel };
		}
		if (!changeset) {
			return undefined;
		}
		const defaultChangeset = findDefaultChangeset(changes.changesetsObs.read(reader) ?? [], reader);
		const baseBranchRef = changeset.id === BRANCH_CHANGES_CHANGESET_ID ? changes.baseBranchRefObs.read(reader) : undefined;
		// What describes the changes shown: the picked repository's own changeset, else the chat's, but not the chat's of a
		// session of several repositories, which describes its first folder only
		const repository = changes.repositoryObs.read(reader);
		const repositoryChangeset = repository ? changes.operationsChangesetObs.read(reader) : undefined;
		const describedChangeset = repository
			? repositoryChangeset !== changeset ? repositoryChangeset : undefined
			: changes.repositoriesObs.read(reader).length > 1 ? undefined : changeset;
		return {
			label: baseBranchRef
				? localize({ key: 'changesView.picker.branchLabel', comment: ['{0} is the changeset label, for example Branch. {1} is the base branch the host compares the changes against, as shown in the Branch row, for example origin/main.'] }, "{0} → {1}", changeset.label, getBaseBranchLabel(baseBranchRef))
				: changeset.label,
			changesetLabel: changeset.label,
			tooltip: changeset.id === BRANCH_CHANGES_CHANGESET_ID ? describedChangeset?.description : undefined,
			isNonDefault: changeset.id !== defaultChangeset?.id,
		};
	});
}

// --- View Pane

export class ChangesViewPane extends ViewPane {

	/** The root row of the changes outside every repository, which has no resource. */
	private static readonly OUTSIDE_REPOSITORIES_ROOT = URI.from({ scheme: 'changes-outside-repositories', path: '/' });

	private bodyContainer: HTMLElement | undefined;
	private welcomeContainer: HTMLElement | undefined;
	private emptyState: ChangesEmptyState | undefined;
	private filesHeaderNode: HTMLElement | undefined;
	private fileHeaderToolbarContainer: HTMLElement | undefined;
	private contentContainer: HTMLElement | undefined;
	private listContainer: HTMLElement | undefined;
	// Actions container is positioned outside the card for this layout experiment
	private actionsContainer: HTMLElement | undefined;

	private changesProgressBar!: ProgressBar;
	private tree: WorkbenchCompressibleObjectTree<ChangesTreeElement> | undefined;
	private renderedTreeState: { readonly sessionResource: URI; readonly viewMode: ChangesViewMode } | undefined;
	/** The file rows of the tree by URI: those of a repository's or section's files are copies of the items. */
	private readonly renderedFileRows = observableValue<ResourceMap<IChangesFileItem>>(this, new ResourceMap());
	/** Folder the rendered rows' relative paths were computed against. */
	private renderedTreeFolder: URI | undefined;
	private detailsViewStateTransfer: IChangesDetailsViewStateTransfer | undefined;
	private ciStatusWidget: CIStatusWidget | undefined;
	private splitView: SplitView | undefined;
	private splitViewContainer: HTMLElement | undefined;
	private readonly treePaneSizeChange = this._register(new Emitter<number | undefined>());
	private rebalanceSectionPanes: (() => void) | undefined;
	private sectionPanesUserResized = false;

	private readonly isolationModeContextKey: IContextKey<IsolationMode>;
	private readonly hasGitRepositoryContextKey: IContextKey<boolean>;
	private readonly hasUpstreamContextKey: IContextKey<boolean>;
	private readonly hasIncomingChangesContextKey: IContextKey<boolean>;
	private readonly hasOutgoingChangesContextKey: IContextKey<boolean>;
	private readonly hasUncommittedChangesContextKey: IContextKey<boolean>;
	private readonly hasBranchChangesContextKey: IContextKey<boolean>;
	private readonly hasGitHubRemoteContextKey: IContextKey<boolean>;
	private readonly hasPullRequestContextKey: IContextKey<boolean>;
	private readonly hasOpenPullRequestContextKey: IContextKey<boolean>;
	private readonly hasGitOperationInProgressContextKey: IContextKey<boolean>;

	private readonly hasGitOperationInProgressObs: IObservable<boolean>;
	private readonly scopedInstantiationService: IInstantiationService;
	private readonly testFileSeparator: SessionChangesTestFileSeparator;
	private readonly changesByKindObs: IObservable<ISessionChangesByKind<IChangesFileItem>>;

	private readonly renderDisposables = this._register(new DisposableStore());

	// Track current body dimensions for list layout
	private readonly scope: IChangesSessionScope;
	private currentBodyHeight = 0;
	private currentBodyWidth = 0;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IChangesViewService private readonly changesViewService: IChangesViewService,
		@IEditorService private readonly editorService: IEditorService,
		@ILabelService private readonly labelService: ILabelService,
		@ILogService private readonly logService: ILogService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@ISessionChangesService private readonly sessionChangesService: ISessionChangesService,
		@ISessionsHostLayoutService private readonly hostLayoutService: ISessionsHostLayoutService,
		@IWorkspaceFolderLabelService private readonly workspaceFolderLabelService: IWorkspaceFolderLabelService,
		@ISessionHost private readonly sessionHost: ISessionHost,
		@IStorageService storageService: IStorageService,
	) {
		super({ ...options, titleMenuId: MenuId.ChatEditingSessionTitleToolbar }, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);

		this.scope = createChangesSessionScope(this.changesViewService, this.sessionHost);
		this.testFileSeparator = this._register(new SessionChangesTestFileSeparator(configurationService, storageService));
		const workingDirectoriesObs = derived(this, reader => getChangesetWorkingDirectories(
			this.scope.session.read(reader),
			this.scope.chat.read(reader),
			this.scope.changes.changesetObs.read(reader),
			reader,
		));
		this.changesByKindObs = derived(this, reader => {
			const { files, testFiles } = this.testFileSeparator.separate(this.scope.changes.changesObs.read(reader), workingDirectoriesObs, reader);
			return { files: toIChangesFileItem(files), testFiles: toIChangesFileItem(testFiles) };
		});

		// Context keys
		this.isolationModeContextKey = ActiveSessionContextKeys.IsolationMode.bindTo(this.scopedContextKeyService);
		this.hasGitRepositoryContextKey = ActiveSessionContextKeys.HasGitRepository.bindTo(this.scopedContextKeyService);
		this.hasUpstreamContextKey = ActiveSessionContextKeys.HasUpstream.bindTo(this.scopedContextKeyService);
		this.hasIncomingChangesContextKey = ActiveSessionContextKeys.HasIncomingChanges.bindTo(this.scopedContextKeyService);
		this.hasOutgoingChangesContextKey = ActiveSessionContextKeys.HasOutgoingChanges.bindTo(this.scopedContextKeyService);
		this.hasUncommittedChangesContextKey = ActiveSessionContextKeys.HasUncommittedChanges.bindTo(this.scopedContextKeyService);
		this.hasBranchChangesContextKey = ActiveSessionContextKeys.HasBranchChanges.bindTo(this.scopedContextKeyService);
		this.hasGitHubRemoteContextKey = ActiveSessionContextKeys.HasGitHubRemote.bindTo(this.scopedContextKeyService);
		this.hasPullRequestContextKey = ActiveSessionContextKeys.HasPullRequest.bindTo(this.scopedContextKeyService);
		this.hasOpenPullRequestContextKey = ActiveSessionContextKeys.HasOpenPullRequest.bindTo(this.scopedContextKeyService);
		this.hasGitOperationInProgressContextKey = ActiveSessionContextKeys.HasGitOperationInProgress.bindTo(this.scopedContextKeyService);

		// Version mode
		this._register(bindContextKey(ChangesContextKeys.VersionMode, this.scopedContextKeyService, reader => {
			return this.scope.changes.changesetObs.read(reader)?.id ?? '';
		}));

		// View mode
		this._register(bindContextKey(ChangesContextKeys.ViewMode, this.scopedContextKeyService, reader => {
			return this.changesViewService.viewModeObs.read(reader);
		}));

		// Set chatSessionType on the view's context key service so ViewTitle menu items
		// can use it in their `when` clauses. Update reactively when the active session
		// changes.
		this._register(bindContextKey(ChatContextKeys.agentSessionType, this.scopedContextKeyService, reader => {
			return this.scope.changes.typeObs.read(reader) ?? '';
		}));

		// Git operation in progress set in the global context key service by the extension
		const hasGitOperationInProgressGlobalContextObs = observableFromEvent(Event.filter(this.contextKeyService.onDidChangeContext, e => e.affectsSome(new Set(['sessions.hasGitOperationInProgress']))), () => {
			return this.contextKeyService.getContextKeyValue('sessions.hasGitOperationInProgress') === true;
		});

		// Git operation in progress set in the session state
		const hasGitOperationInProgressStateObs = derived(reader => {
			const activeSessionState = this.scope.changes.stateObs.read(reader);
			return activeSessionState?.hasGitOperationInProgress === true;
		});

		this.hasGitOperationInProgressObs = derived(reader => {
			const hasGitOperationInProgressGlobalContext = hasGitOperationInProgressGlobalContextObs.read(reader);
			const hasGitOperationInProgressState = hasGitOperationInProgressStateObs.read(reader);

			// The global context key service is being set as soon as the command starts
			// so we need to prefer it first before falling back to the session state.
			const contextKeyValue = hasGitOperationInProgressGlobalContext === true
				? hasGitOperationInProgressGlobalContext
				: hasGitOperationInProgressState;

			// Propagate global context service value to the scoped context key service
			// as the scoped context key service is what it is being used in the view
			this.hasGitOperationInProgressContextKey.set(contextKeyValue);

			return contextKeyValue;
		});

		const scopedServiceCollection = new ServiceCollection([IContextKeyService, this.scopedContextKeyService]);
		this.scopedInstantiationService = this.instantiationService.createChild(scopedServiceCollection);
		this._register(this.scopedInstantiationService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		this.bodyContainer = dom.append(container, $('.changes-view-body'));

		// Actions container - positioned outside and above the card
		this.actionsContainer = dom.append(this.bodyContainer, $('.chat-editing-session-actions.outside-card'));

		// SplitView container for resizable file tree / CI checks split
		this.splitViewContainer = dom.append(this.bodyContainer, $('.changes-splitview-container'));

		// Main container with file icons support (the "card") — top pane
		this.contentContainer = dom.append(this.splitViewContainer, $('.chat-editing-session-container.show-file-icons'));
		this._register(createFileIconThemableTreeContainerScope(this.contentContainer, this.themeService));

		// Toggle class based on whether the file icon theme has file icons
		const updateHasFileIcons = () => {
			this.contentContainer!.classList.toggle('has-file-icons', this.themeService.getFileIconTheme().hasFileIcons);
		};
		updateHasFileIcons();
		this._register(this.themeService.onDidFileIconThemeChange(updateHasFileIcons));

		// Files header (Branch Changes dropdown + diff stats). In the desktop
		// redesign these live in the custom Changes editor instead, so the panel
		// omits its header; otherwise (original layout) the header is shown here.
		this.createFilesHeader(this.contentContainer);

		// Changes card progress bar
		const progressContainer = dom.append(this.contentContainer, $('.changes-progress'));
		this.changesProgressBar = this._register(new ProgressBar(progressContainer, defaultProgressBarStyles));
		this.changesProgressBar.stop().hide();

		// List container
		this.listContainer = dom.append(this.contentContainer, $('.changes-file-list'));

		// Welcome message for empty state (hidden by default, shown when no changes)
		this.welcomeContainer = dom.append(this.contentContainer, $('.changes-welcome'));
		this.welcomeContainer.style.display = 'none';

		this.emptyState = this._register(this.scopedInstantiationService.createInstance(ChangesEmptyState, this.welcomeContainer));

		// CI Status widget — bottom pane
		this.ciStatusWidget = this._register(this.scopedInstantiationService.createInstance(CIStatusWidget, this.splitViewContainer));

		// Create SplitView
		this.splitView = this._register(new SplitView(this.splitViewContainer, {
			orientation: Orientation.VERTICAL,
			proportionalLayout: false,
		}));

		// Shared constants for pane sizing
		const ciWidget = this.ciStatusWidget;
		const ciMinHeight = CIStatusWidget.HEADER_HEIGHT + CIStatusWidget.MIN_BODY_HEIGHT;
		const getCIContentHeight = () => Math.max(CIStatusWidget.HEADER_HEIGHT, ciWidget.desiredHeight);
		const getCIMinimumHeight = () => ciWidget.collapsed ? CIStatusWidget.HEADER_HEIGHT : Math.min(ciMinHeight, getCIContentHeight());
		const getCIPreferredHeight = () => Math.max(
			getCIMinimumHeight(),
			Math.min(getCIContentHeight(), CIStatusWidget.HEADER_HEIGHT + CIStatusWidget.PREFERRED_BODY_HEIGHT)
		);
		const getReservedSectionHeight = () => ciWidget.visible ? getCIMinimumHeight() : 0;
		this.rebalanceSectionPanes = () => {
			if (!this.splitView || this.sectionPanesUserResized || !ciWidget.visible || ciWidget.collapsed) {
				return;
			}
			this.splitView.resizeView(1, getCIMinimumHeight());
		};
		const thisView = this;

		// Top pane: file tree
		const treePane: IView = {
			element: this.contentContainer,
			get minimumSize() { return thisView.getTreePaneMinimumSize(getReservedSectionHeight()); },
			get maximumSize() { return thisView.getTreePaneMaximumSize(); },
			onDidChange: this.treePaneSizeChange.event,
			layout: (height) => {
				this.contentContainer!.style.height = `${height}px`;
				this._layoutTreeInPane(height);
			},
		};

		// Bottom pane: CI checks
		const ciElement = this.ciStatusWidget.element;
		const ciPane: IView = {
			element: ciElement,
			get minimumSize() { return getCIMinimumHeight(); },
			get maximumSize() { return ciWidget.collapsed ? CIStatusWidget.HEADER_HEIGHT : getCIContentHeight(); },
			priority: LayoutPriority.Low,
			onDidChange: Event.map(this.ciStatusWidget.onDidChangeHeight, () => undefined),
			layout: (height) => {
				ciElement.style.height = `${height}px`;
				const bodyHeight = Math.max(0, height - CIStatusWidget.HEADER_HEIGHT);
				ciWidget.layout(bodyHeight);
			},
		};

		this.splitView.addView(treePane, Sizing.Distribute, 0, true);
		this.splitView.addView(ciPane, CIStatusWidget.HEADER_HEIGHT + CIStatusWidget.PREFERRED_BODY_HEIGHT, 1, true);

		// Style the sash as a visible separator between sections
		const updateSplitViewStyles = () => {
			const borderColor = this.themeService.getColorTheme().getColor(PANEL_SECTION_BORDER);
			this.splitView!.style({ separatorBorder: borderColor ?? Color.transparent });
		};
		updateSplitViewStyles();
		this._register(this.themeService.onDidColorThemeChange(updateSplitViewStyles));
		this._register(this.splitView.onDidSashChange(() => this.sectionPanesUserResized = true));

		// Initially hide the CI pane until content arrives
		this.splitView.setViewVisible(1, false);

		// CI checks pane (index 1)
		this._wireSectionPane(this.ciStatusWidget, 1, CIStatusWidget.HEADER_HEIGHT, getCIPreferredHeight);
		this._register(this.ciStatusWidget.onDidChangeHeight(() => this.fireTreePaneSizeChange()));
		this._register(autorun(reader => {
			const state = this.scope.changes.sectionCollapseStateObs.read(reader);
			ciWidget.setCollapsed(state.checks);
		}));
		this._register(ciWidget.onDidToggleCollapsed(collapsed => this.setActiveSectionCollapsed('checks', collapsed)));

		this._register(this.onDidChangeBodyVisibility(visible => {
			if (visible) {
				this.onVisible();
			} else {
				this.captureDetailsViewState();
				this.renderDisposables.clear();
			}
		}));

		// Trigger initial render if already visible
		if (this.isBodyVisible()) {
			this.onVisible();
		}
	}

	override getActionsContext(): URI | undefined {
		return this.scope.changes.resourceObs.get();
	}

	private onVisible(): void {
		this.renderDisposables.clear();

		// Title actions
		this.renderDisposables.add(autorun(reader => {
			this.scope.changes.resourceObs.read(reader);
			this.updateActions();
		}));

		// Loading
		this.renderDisposables.add(autorun(reader => {
			const isLoading = this.scope.changes.changesetLoadingObs.read(reader);
			if (isLoading) {
				this.changesProgressBar.infinite().show(200);
			} else {
				this.changesProgressBar.stop().hide();
			}
		}));

		// Changes, with separated test files after the others
		const changesObs = derived(reader => {
			const { files, testFiles } = this.changesByKindObs.read(reader);
			return [...files, ...testFiles];
		});

		// Changes statistics
		const topLevelStats = derivedObservableWithCache<{ files: number; added: number; removed: number } | undefined>(this, (reader, lastValue) => {
			const isLoading = this.scope.changes.changesetLoadingObs.read(reader);
			if (isLoading) {
				return lastValue;
			}

			const entries = changesObs.read(reader);

			let added = 0, removed = 0;

			for (const entry of entries) {
				added += entry.linesAdded;
				removed += entry.linesRemoved;
			}

			return { files: entries.length, added, removed };
		});

		// Setup context keys and actions toolbar
		if (this.actionsContainer) {
			// Bind context keys
			this._bindContextKeys(topLevelStats);

			// In the desktop redesign the Create PR actions render in the Changes
			// editor header instead of the detail panel.
			this.createActionsButtonBar();
		}

		const activeSessionStatusObs = derived(reader => {
			const activeSession = this.scope.session.read(reader);
			return activeSession?.status.read(reader);
		});

		// Update visibility based on entries
		this.renderDisposables.add(autorun(reader => {
			if (this.scope.changes.changesetLoadingObs.read(reader)) {
				return;
			}

			// Hide the actions toolbar for untitled sessions.
			const activeSessionStatus = activeSessionStatusObs.read(reader);
			const isUntitled = activeSessionStatus === SessionStatus.Untitled;
			if (this.actionsContainer) {
				dom.setVisibility(this.isActionsContainerVisible(isUntitled), this.actionsContainer);
			}

			const stats = topLevelStats.read(reader);
			// A repository whose changes failed shows why, also without files
			const repositories = this.scope.changes.repositoriesObs.read(reader);
			const picked = this.scope.changes.repositoryObs.read(reader);
			const failures = repositories.length ? this.scope.changes.changesetObs.read(reader)?.folderFailures?.read(reader) ?? [] : [];
			const hasFailedRepository = failures.length > 0 && (picked ? [picked] : repositories).some(repository => this.changesViewService.findRepositoryFailure(repository, failures));
			const hasEntries = (stats !== undefined && stats.files > 0) || hasFailedRepository;

			// Files header visibility (original layout only; absent in desktop redesign).
			if (this.filesHeaderNode) {
				const hasGitRepository = this.scope.changes.hasGitRepositoryObs.read(reader);
				dom.setVisibility(this.isFilesHeaderVisible({ isUntitled, hasGitRepository, hasEntries, showsRepository: !!picked }), this.filesHeaderNode);
			}
			if (this.fileHeaderToolbarContainer) {
				dom.setVisibility(hasEntries, this.fileHeaderToolbarContainer);
			}

			dom.setVisibility(hasEntries, this.listContainer!);
			dom.setVisibility(!hasEntries, this.welcomeContainer!);

			this.fireTreePaneSizeChange();
			this.layoutSplitView();
		}));

		// Create the tree
		if (!this.tree && this.listContainer) {
			this.tree = this.createChangesTree(this.listContainer, this.onDidChangeBodyVisibility, this._store);
		}

		// Register tree event handlers
		if (this.tree) {
			const tree = this.tree;

			// Re-layout when tree content changes so the card height adjusts
			this.renderDisposables.add(tree.onDidChangeContentHeight(() => {
				this.fireTreePaneSizeChange();
				this.layoutSplitView();
			}));

			this.renderDisposables.add(tree.onDidOpen((e) => {
				if (!e.element || !isChangesFileItem(e.element)) {
					return;
				}

				logChangesViewFileSelect(this.telemetryService, e.element.changeType);

				if (this.shouldOpenModalDiff()) {
					const changesByKind = this.changesByKindObs.get();
					const itemCount = changesByKind.files.length + changesByKind.testFiles.length;
					this._openFileItem(e.element, changesByKind, e.sideBySide, !!e.editorOptions?.preserveFocus, !!e.editorOptions?.pinned, itemCount > 1);
					return;
				}

				// Holding Alt inverts the configured single/multi file diff behavior.
				const altKey = !!(e.browserEvent as MouseEvent | KeyboardEvent | undefined)?.altKey;
				const openSingleFileDiff = this.shouldOpenSingleFileDiffByDefault() !== altKey;
				if (openSingleFileDiff) {
					// Alt here only switches the diff mode, not the target group.
					const sideBySide = e.sideBySide && !altKey;
					void this._openSingleFileDiffEditor(e.element, sideBySide, !!e.editorOptions?.preserveFocus, !!e.editorOptions?.pinned);
					return;
				}

				// Open multi-file diff editor
				void this._openMultiFileDiffEditor(e.element.uri);
			}));
		}

		// Checks
		if (this.ciStatusWidget) {
			const checksViewModel = this.scopedInstantiationService.createInstance(ChecksViewModel, this.scope.session, this.scope.changes.repositoryObs);
			this.renderDisposables.add(checksViewModel);

			this.renderDisposables.add(this.ciStatusWidget.setInput(checksViewModel));
		}

		// Update tree data with combined entries
		this.renderDisposables.add(autorun(reader => {
			const changesByKind = this.changesByKindObs.read(reader);
			const changes = changesObs.read(reader);
			const viewMode = this.changesViewService.viewModeObs.read(reader);
			const activeSessionChangesetLoading = this.scope.changes.changesetLoadingObs.read(reader);
			const sessionResource = this.scope.changes.resourceObs.read(reader);

			// Read session state so this autorun re-runs when git state (e.g. branch
			// name) arrives asynchronously, since the tree root label depends on it.
			this.scope.changes.stateObs.read(reader);
			const workspace = this.getActiveChangesetWorkspace(reader);
			const folder = this.getTreeRootFolder(workspace);

			if (!this.tree || activeSessionChangesetLoading) {
				return;
			}
			const detailsViewStateTransfer = this.changesViewService.detailsViewStateTransferObs.read(reader);
			if (detailsViewStateTransfer !== this.detailsViewStateTransfer) {
				this.detailsViewStateTransfer = detailsViewStateTransfer;
				if (detailsViewStateTransfer && this.renderedTreeState) {
					const renderedSessionResource = this.renderedTreeState.sessionResource;
					if (isEqual(renderedSessionResource, detailsViewStateTransfer.from)) {
						this.captureDetailsViewState(detailsViewStateTransfer.to);
						this.renderedTreeState = undefined;
						if (sessionResource && isEqual(sessionResource, detailsViewStateTransfer.from)) {
							return;
						}
					} else if (!isEqual(renderedSessionResource, detailsViewStateTransfer.to)) {
						this.captureDetailsViewState();
						if (sessionResource && isEqual(sessionResource, renderedSessionResource)) {
							return;
						}
					}
				}
			} else {
				this.captureDetailsViewState();
			}
			const detailsViewState = sessionResource ? this.changesViewService.getDetailsViewState(sessionResource, viewMode) : undefined;

			// Toggle list-mode class to remove tree indentation in list mode
			this.listContainer?.classList.toggle('list-mode', viewMode === ChangesViewMode.List);

			const repositoryChildren = this.getRepositoryChildren(changesByKind, viewMode, reader);
			if (repositoryChildren) {
				this.setDetailsTreeChildren(sessionResource, viewMode, detailsViewState, repositoryChildren);
			} else {
				const treeRootInfo = viewMode === ChangesViewMode.Tree ? this.getTreeRootInfo(changes, folder) : undefined;
				this.setDetailsTreeChildren(sessionResource, viewMode, detailsViewState, buildChangesTreeChildren(changesByKind, viewMode, treeRootInfo));
			}
			// Rows kept across updates render file descriptions relative to the previous folder.
			if (!isEqual(this.renderedTreeFolder, folder?.workingDirectory)) {
				this.renderedTreeFolder = folder?.workingDirectory;
				this.tree.rerender();
			}

			this.fireTreePaneSizeChange();
			this.layoutSplitView();
		}));

		this.renderDisposables.add(this.followChangesEditor());
	}

	/**
	 * Selects the file the user is looking at in the active Changes editor of this session, which changes as they scroll its
	 * diffs, also once the tree is rebuilt, which restores the selection it last had.
	 */
	private followChangesEditor(): IDisposable {
		const activeEditorPane = observableFromEvent(this, this.editorService.onDidActiveEditorChange, () => this.editorService.activeEditorPane);
		return autorun(reader => {
			const pane = activeEditorPane.read(reader);
			if (!isChangesEditorPane(pane) || !isEqual(pane.shownSession.read(reader), this.scope.changes.resourceObs.read(reader))) {
				return;
			}
			const file = pane.currentFile.read(reader);
			const row = file && this.renderedFileRows.read(reader).get(file);
			if (row) {
				this.selectFileRow(row);
			}
		});
	}

	/** Selects, focuses and reveals `row` without opening it, unless it is selected already, possibly with other rows. */
	private selectFileRow(row: IChangesFileItem): void {
		if (!this.tree) {
			return;
		}
		if (this.tree.getSelection().includes(row)) {
			return;
		}
		this.tree.setFocus([row]);
		this.tree.setSelection([row]);
		this.tree.reveal(row);
	}

	override saveState(): void {
		this.captureDetailsViewState();
		super.saveState();
	}

	private captureDetailsViewState(sessionResource?: URI): void {
		if (!this.tree || !this.renderedTreeState) {
			return;
		}

		const state = this.tree.getViewState().toJSON();
		this.changesViewService.setDetailsViewState(sessionResource ?? this.renderedTreeState.sessionResource, this.renderedTreeState.viewMode, {
			...state,
			focus: Array.from(state.focus),
			selection: Array.from(state.selection),
		});
	}

	private setDetailsTreeChildren(sessionResource: URI | undefined, viewMode: ChangesViewMode, state: IChangesDetailsViewState | undefined, children: readonly IObjectTreeElement<ChangesTreeElement>[]): void {
		if (!this.tree) {
			return;
		}

		const elementsById = new Map<string, ChangesTreeElement>();
		const restoredChildren = this.applyDetailsViewState(children, state, elementsById);
		const fileRows = new ResourceMap<IChangesFileItem>();
		for (const element of elementsById.values()) {
			if (isChangesFileItem(element)) {
				fileRows.set(element.uri, element);
			}
		}

		this.renderedTreeState = undefined;
		this.tree.setChildren(null, restoredChildren);
		this.tree.setFocus(state ? Array.from(state.focus, id => elementsById.get(id)).filter(element => element !== undefined) : []);
		this.tree.setSelection(state ? Array.from(state.selection, id => elementsById.get(id)).filter(element => element !== undefined) : []);
		this.tree.scrollTop = state?.scrollTop ?? 0;
		this.renderedTreeState = sessionResource ? { sessionResource, viewMode } : undefined;
		this.renderedFileRows.set(fileRows, undefined);
	}

	private applyDetailsViewState(
		children: readonly IObjectTreeElement<ChangesTreeElement>[],
		state: IChangesDetailsViewState | undefined,
		elementsById: Map<string, ChangesTreeElement>,
	): IObjectTreeElement<ChangesTreeElement>[] {
		return children.map(child => {
			const id = getChangesTreeElementId(child.element);
			elementsById.set(id, child.element);
			const restoredChildren = child.children
				? this.applyDetailsViewState(Array.from(child.children), state, elementsById)
				: undefined;
			const expanded = state?.expanded[id];
			return {
				...child,
				children: restoredChildren,
				collapsed: expanded === undefined ? child.collapsed : expanded === 0,
			};
		});
	}

	private _bindContextKeys(topLevelStats: IObservable<{ files: number } | undefined>): void {
		// Request in progress (can be updated independently since it only affects action enablement, and not visibility)
		this.renderDisposables.add(bindContextKey(ChatContextKeys.requestInProgress, this.scopedContextKeyService, reader => {
			const activeSessionStatus = this.scope.session.read(reader)?.status.read(reader);
			return activeSessionStatus !== SessionStatus.Completed && activeSessionStatus !== SessionStatus.Error;
		}));

		// Has changes (can be updated independently since it only affects action enablement, and not visibility)
		this.renderDisposables.add(bindContextKey(ChatContextKeys.hasAgentSessionChanges, this.scopedContextKeyService, reader => {
			const stats = topLevelStats.read(reader);
			return stats !== undefined && stats.files > 0;
		}));

		// Bulk update the context keys
		this.renderDisposables.add(autorun(reader => {
			const state = this.scope.changes.stateObs.read(reader);
			if (!state || state.hasGitOperationInProgress) {
				return;
			}

			this.logService.info(`[ChangesViewPane][_bindContextKeys] Context keys: ${JSON.stringify(state)}`);

			this.scopedContextKeyService.bufferChangeEvents(() => {
				this.isolationModeContextKey.set(state.isolationMode);
				this.hasGitRepositoryContextKey.set(state.hasGitRepository);
				this.hasGitHubRemoteContextKey.set(state.hasGitHubRemote === true);
				this.hasPullRequestContextKey.set(state.hasPullRequest === true);
				this.hasOpenPullRequestContextKey.set(state.hasOpenPullRequest === true);
				this.hasUpstreamContextKey.set(state.upstreamBranchName !== undefined);
				this.hasIncomingChangesContextKey.set(state.incomingChanges !== undefined && state.incomingChanges > 0);
				this.hasOutgoingChangesContextKey.set(state.outgoingChanges !== undefined && state.outgoingChanges > 0);
				this.hasUncommittedChangesContextKey.set(state.uncommittedChanges !== undefined && state.uncommittedChanges > 0);
				this.hasBranchChangesContextKey.set(state.hasBranchChanges === true);
				this.hasGitOperationInProgressContextKey.set(state.hasGitOperationInProgress === true);
			});
		}));
	}

	/** Layout the tree within its SplitView pane. */
	private _layoutTreeInPane(paneHeight: number): void {
		if (!this.tree) {
			return;
		}

		// Subtract the files header height (present in the original layout only).
		const filesHeaderHeight = this.filesHeaderNode?.offsetHeight ?? 0;
		const treeHeight = Math.max(0, paneHeight - filesHeaderHeight);
		this.tree.layout(treeHeight, this.currentBodyWidth);
		this.tree.getHTMLElement().style.height = `${treeHeight}px`;
	}

	private getTreePaneMinimumSize(reservedSectionHeight: number): number {
		if (this.isSizeToContent) {
			return Math.min(this.getTreePaneDesiredSize(), Math.max(0, this.getSplitViewAvailableHeight() - reservedSectionHeight));
		}
		if (this.listContainer?.style.display === 'none') {
			return EMPTY_FILE_CHANGES_MIN_HEIGHT;
		}

		const desiredSize = Math.max(this.getTreePaneDesiredSize(), this.getTreePaneReservedRowsSize());
		const availableSize = this.getSplitViewAvailableHeight() - reservedSectionHeight;
		return Math.min(desiredSize, Math.max(EMPTY_FILE_CHANGES_MIN_HEIGHT, availableSize));
	}

	private getTreePaneDesiredSize(): number {
		if (this.listContainer?.style.display === 'none') {
			return EMPTY_FILE_CHANGES_MIN_HEIGHT;
		}

		const filesHeaderHeight = this.filesHeaderNode?.offsetHeight ?? 0;
		const treeContentHeight = this.tree?.contentHeight ?? 0;
		const bottomPadding = treeContentHeight > 0 ? TREE_PANE_LIST_BOTTOM_PADDING : 0;
		return filesHeaderHeight + treeContentHeight + bottomPadding;
	}

	/** Height needed to show {@link TREE_PANE_MIN_VISIBLE_ROWS} file rows, regardless of how many are listed. */
	private getTreePaneReservedRowsSize(): number {
		const filesHeaderHeight = this.filesHeaderNode?.offsetHeight ?? 0;
		return filesHeaderHeight + TREE_PANE_MIN_VISIBLE_ROWS * ChangesTreeDelegate.ROW_HEIGHT + TREE_PANE_LIST_BOTTOM_PADDING;
	}

	private getTreePaneMaximumSize(): number {
		if (this.isSizeToContent) {
			return this.getTreePaneDesiredSize();
		}
		if (this.listContainer?.style.display === 'none') {
			return Number.POSITIVE_INFINITY;
		}

		return Math.max(this.getTreePaneDesiredSize(), this.getTreePaneReservedRowsSize());
	}

	private fireTreePaneSizeChange(): void {
		this.treePaneSizeChange.fire(undefined);
		this._onDidChangeOptimalHeight.fire();
	}

	protected override getOptimalBodyHeight(): number | undefined {
		if (!this.tree || this.tree.contentHeight === 0 && this.changesViewService.activeSessionChangesetLoadingObs.get()) {
			return undefined;
		}
		const checksHeight = this.ciStatusWidget?.visible
			? this.ciStatusWidget.collapsed ? CIStatusWidget.HEADER_HEIGHT : Math.max(CIStatusWidget.HEADER_HEIGHT, this.ciStatusWidget.desiredHeight)
			: 0;
		const actionsHeight = this.actionsContainer?.offsetHeight ?? 0;
		return this.getTreePaneDesiredSize() + checksHeight + (this.isSizeToContent ? 0 : 16) + actionsHeight + (actionsHeight > 0 ? 8 : 0);
	}

	/** Compute the height available to the SplitView within the body. */
	private getSplitViewAvailableHeight(): number {
		const bodyHeight = this.currentBodyHeight;
		if (bodyHeight <= 0) {
			return 0;
		}
		const bodyPadding = this.isSizeToContent ? 0 : 16;
		const actionsHeight = this.actionsContainer?.offsetHeight ?? 0;
		const actionsMargin = actionsHeight > 0 ? 8 : 0;
		return Math.max(0, bodyHeight - bodyPadding - actionsHeight - actionsMargin);
	}

	/** Layout the SplitView to fill available body space. */
	private layoutSplitView(): void {
		if (!this.splitView || !this.splitViewContainer) {
			return;
		}
		const availableHeight = this.getSplitViewAvailableHeight();
		if (availableHeight <= 0) {
			return;
		}
		this.splitViewContainer.style.height = `${availableHeight}px`;
		this.splitView.layout(availableHeight);
		this.rebalanceSectionPanes?.();
		this.emptyState?.layout();
	}

	/**
	 * Wires the collapsible CI checks section widget to its SplitView pane:
	 * toggling its header collapses/restores the pane, and changes to its
	 * content show/hide the pane and re-layout.
	 */
	private _wireSectionPane(
		widget: { readonly collapsed: boolean; readonly visible: boolean; readonly onDidToggleCollapsed: Event<boolean>; readonly onDidChangeHeight: Event<void> },
		paneIndex: number,
		headerHeight: number,
		getPreferredHeight: () => number,
	): void {
		let savedPaneHeight = getPreferredHeight();

		this._register(widget.onDidToggleCollapsed(collapsed => {
			if (!this.splitView) {
				return;
			}
			if (collapsed) {
				// Save current size before collapsing
				const currentSize = this.splitView.getViewSize(paneIndex);
				if (currentSize > headerHeight) {
					savedPaneHeight = currentSize;
				}
				this.splitView.resizeView(paneIndex, headerHeight);
			} else {
				// Restore saved size on expand
				this.splitView.resizeView(paneIndex, savedPaneHeight);
			}
			this.layoutSplitView();
		}));

		this._register(widget.onDidChangeHeight(() => {
			if (!this.splitView) {
				return;
			}
			const visible = widget.visible;
			const isCurrentlyVisible = this.splitView.isViewVisible(paneIndex);
			if (visible !== isCurrentlyVisible) {
				this.splitView.setViewVisible(paneIndex, visible);
				if (visible && !widget.collapsed && !this.sectionPanesUserResized) {
					savedPaneHeight = getPreferredHeight();
					this.splitView.resizeView(paneIndex, savedPaneHeight);
				}
			}
			this.layoutSplitView();
		}));
	}

	private setActiveSectionCollapsed(section: ChangesViewSection, collapsed: boolean): void {
		const sessionResource = this.scope.changes.resourceObs.get();
		if (sessionResource) {
			this.changesViewService.setSectionCollapsed(sessionResource, section, collapsed);
		}
	}

	private getTreeSelection(): IChangesFileItem[] {
		const selection = this.tree?.getSelection() ?? [];
		return selection.filter(item => !!item && isChangesFileItem(item));
	}

	private getActiveChangesetWorkspace(reader: IReader | undefined): ISessionWorkspace | undefined {
		const activeSession = this.scope.session.read(reader);
		if (this.scope.changes.changesetObs.read(reader)?.id === SESSION_CHANGES_CHANGESET_ID) {
			return activeSession?.workspace.read(reader);
		}
		return this.scope.chat.read(reader)?.workspace.read(reader);
	}

	/**
	 * The rows of the changes of a chat in several repositories: grouped under a row for each repository, or, for one
	 * repository shown on its own, under its row. `undefined` for a chat in one repository, whose rows are as before.
	 */
	private getRepositoryChildren(changesByKind: ISessionChangesByKind<IChangesFileItem>, viewMode: ChangesViewMode, reader: IReader | undefined): ICompressedTreeElement<ChangesTreeElement>[] | undefined {
		const repositories = this.scope.changes.repositoriesObs.read(reader);
		if (!repositories.length) {
			return undefined;
		}
		const items = [...changesByKind.files, ...changesByKind.testFiles];
		const testFileUris = new ResourceSet(changesByKind.testFiles.map(item => item.uri));
		const failures = this.scope.changes.changesetObs.read(reader)?.folderFailures?.read(reader) ?? [];
		const repository = this.scope.changes.repositoryObs.read(reader);
		if (repository) {
			// The changes are of that repository already; one that failed shows why, also without changes
			const failure = this.changesViewService.findRepositoryFailure(repository, failures);
			if (!items.length && !failure) {
				return [];
			}
			const children = this.buildRepositoryChildren([{ repository, items, failure }], testFileUris, viewMode);
			// A list of one repository's files needs no row for its root, which only a tree or a failure needs
			return viewMode === ChangesViewMode.List && !failure ? Array.from(children[0]?.children ?? []) : children;
		}
		return this.buildRepositoryChildren(this.changesViewService.groupByRepository(items, item => item.uri, repositories, failures), testFileUris, viewMode);
	}

	/**
	 * The rows of changes grouped by repository: a root row for each repository, then one for the changes outside every
	 * repository, with the files of each in a tree or flat.
	 */
	private buildRepositoryChildren(groups: readonly IChangesRepositoryGroup<IChangesFileItem>[], testFileUris: ResourceSet, viewMode: ChangesViewMode): ICompressedTreeElement<ChangesTreeElement>[] {
		return groups.map(group => {
			const root: IChangesRootItem = group.repository
				? {
					type: 'root',
					uri: group.repository.root,
					name: group.repository.description ?? group.repository.name,
					...(group.failure ? { failure: group.failure } : {}),
				}
				: { type: 'root', uri: ChangesViewPane.OUTSIDE_REPOSITORIES_ROOT, name: localize('changesOutsideRepositories', "Other Changes") };
			// With the repository's root, which their rows show their paths relative to; navigation finds them by their URI
			const items = group.repository ? group.items.map(item => ({ ...item, root: group.repository!.root })) : group.items;
			const groupChanges: ISessionChangesByKind<IChangesFileItem> = testFileUris.size > 0
				? { files: items.filter(item => !testFileUris.has(item.uri)), testFiles: items.filter(item => testFileUris.has(item.uri)) }
				: { files: items, testFiles: [] };
			// The tree of a repository's files under its own root row, which takes the place of the one the tree builds
			const children: ICompressedTreeElement<ChangesTreeElement>[] = viewMode === ChangesViewMode.Tree && group.repository
				? Array.from(buildChangesTreeChildren(groupChanges, ChangesViewMode.Tree, { root, resourceTreeRootUri: group.repository.root }, root.uri)[0]?.children ?? [])
				: buildChangesTreeChildren(groupChanges, ChangesViewMode.List, undefined, root.uri);
			return { element: root, children, collapsible: true, collapsed: false, incompressible: true };
		});
	}

	/**
	 * The accessible name of a changed file: its name, and, among the changes of the one repository several folders are in,
	 * which are not grouped by folder, its folder relative to that repository, which tells files of the same name apart.
	 */
	private getChangesFileAriaLabel(element: IChangesFileItem, labelRoot: { readonly uri: URI | undefined; readonly isSharedRepository: boolean }): string {
		const name = basename(element.uri);
		const folder = !element.root && labelRoot.isSharedRepository && labelRoot.uri ? relativePath(labelRoot.uri, dirname(element.uri)) : undefined;
		return folder ? localize('changesFileInFolderAria', "{0}, {1}", name, folder) : name;
	}

	private getTreeRootFolder(workspace: ISessionWorkspace | undefined): ISessionFolder | undefined {
		return workspace?.folders.length === 1 ? workspace.folders[0] : undefined;
	}

	private getTreeRootInfo(items: readonly IChangesFileItem[], folder: ISessionFolder | undefined): IChangesTreeRootInfo | undefined {
		if (items.length === 0 || !folder) {
			return undefined;
		}

		const workspaceFolderUri = folder.workingDirectory;
		if (workspaceFolderUri.scheme === GITHUB_REMOTE_FILE_SCHEME) {
			const segments = workspaceFolderUri.path.split('/').filter(Boolean);
			return {
				root: {
					type: 'root',
					uri: workspaceFolderUri,
					name: `${segments.slice(0, 2).join('/')} (${decodeURIComponent(segments[2])})`
				},
				resourceTreeRootUri: URI.from({ scheme: Schemas.copilotPr, path: '/' })
			};
		}

		const folderLabel = this.workspaceFolderLabelService.getWorkspaceFolderLabel(
			new WorkspaceFolder({ uri: folder.workingDirectory, name: folder.name, index: 0 }),
			true
		) ?? folder.name;
		return {
			root: {
				type: 'root',
				uri: workspaceFolderUri,
				name: folderLabel
			},
			resourceTreeRootUri: workspaceFolderUri
		};
	}

	private getSessionDiscardRef(): string {
		const changeset = this.scope.changes.changesetObs.get();
		return changeset?.originalCheckpointRef.get() ?? '';
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.currentBodyHeight = height;
		this.currentBodyWidth = width;
		this.layoutSplitView();
	}

	override focus(): void {
		super.focus();

		if (this.tree && this.tree.getNode(null).visibleChildrenCount > 0) {
			this.tree.domFocus();
		}
	}

	private renderSidebarList(
		container: HTMLElement,
		onDidLayout: Event<{ readonly height: number; readonly width: number }>,
		contextKeyService: IContextKeyService,
		changesByKind: ISessionChangesByKind<IChangesFileItem>,
		openFileItem: (item: IChangesFileItem, changesByKind: ISessionChangesByKind<IChangesFileItem>, sideBySide: boolean, preserveFocus: boolean, pinned: boolean, includeSidebar: boolean) => void,
	): IDisposable {
		const disposables = new DisposableStore();
		const items = [...changesByKind.files, ...changesByKind.testFiles];

		container.classList.add('changes-file-list');

		const viewMode = this.changesViewService.viewModeObs.get();
		container.classList.toggle('list-mode', viewMode === ChangesViewMode.List);

		// "Changes" header
		const headerNode = dom.append(container, $('.changes-sidebar-header'));
		const headerLabel = dom.append(headerNode, $('span'));
		headerLabel.textContent = localize('changes', "Changes");
		const countBadge = disposables.add(new CountBadge(headerNode, { count: items.length }, defaultCountBadgeStyles));
		countBadge.setCount(items.length);

		const tree = this.createChangesTree(container, Event.None, disposables, () => tree.getSelection().filter(item => !!item && isChangesFileItem(item)), contextKeyService);

		const repositoryChildren = this.getRepositoryChildren(changesByKind, viewMode, undefined);
		const treeRootInfo = !repositoryChildren && viewMode === ChangesViewMode.Tree
			? this.getTreeRootInfo(items, this.getTreeRootFolder(this.getActiveChangesetWorkspace(undefined)))
			: undefined;
		const children = repositoryChildren ?? buildChangesTreeChildren(changesByKind, viewMode, treeRootInfo);
		tree.setChildren(null, children);
		// The rows' own items by URI: those of a repository's or section's files are copies of the items
		const rowItems = new ResourceMap<IChangesFileItem>();
		const collectRowItems = (elements: Iterable<ICompressedTreeElement<ChangesTreeElement>>) => {
			for (const element of elements) {
				if (isChangesFileItem(element.element)) {
					rowItems.set(element.element.uri, element.element);
				}
				if (element.children) {
					collectRowItems(element.children);
				}
			}
		};
		collectRowItems(children);

		// Open file on selection. The `updatingSelection` guard relies on
		// `tree.setFocus`/`setSelection` firing events synchronously.
		let updatingSelection = false;
		disposables.add(tree.onDidOpen(e => {
			if (e.element && isChangesFileItem(e.element) && !updatingSelection) {
				openFileItem(e.element, changesByKind, e.sideBySide, !!e.editorOptions.preserveFocus, !!e.editorOptions.pinned, false /* preserve existing sidebar */);
			}
		}));

		// Track active editor and highlight in sidebar
		disposables.add(Event.runAndSubscribe(this.editorService.onDidActiveEditorChange, () => {
			const activeEditor = this.editorService.activeEditor;
			if (!activeEditor) {
				return;
			}

			const primaryResource = EditorResourceAccessor.getCanonicalUri(activeEditor, { supportSideBySide: SideBySideEditor.PRIMARY });
			const secondaryResource = EditorResourceAccessor.getCanonicalUri(activeEditor, { supportSideBySide: SideBySideEditor.SECONDARY });

			const index = items.findIndex(i =>
				(primaryResource !== undefined && isEqual(i.uri, primaryResource)) ||
				(secondaryResource !== undefined && i.originalUri !== undefined && isEqual(i.originalUri, secondaryResource))
			);
			if (index >= 0) {
				updatingSelection = true;
				try {
					const row = rowItems.get(items[index].uri) ?? items[index];
					tree.setFocus([row]);
					tree.setSelection([row]);
					tree.reveal(row);
				} finally {
					updatingSelection = false;
				}
			}
		}));

		// Layout on resize, accounting for the header height
		disposables.add(onDidLayout(e => {
			const headerHeight = headerNode.offsetHeight;
			tree.layout(Math.max(0, e.height - headerHeight), e.width);
		}));

		return disposables;
	}

	private createChangesTree(
		container: HTMLElement,
		onDidChangeVisibility: Event<boolean>,
		disposables: DisposableStore,
		getSelection?: () => IChangesFileItem[],
		contextKeyService?: IContextKeyService,
	): WorkbenchCompressibleObjectTree<ChangesTreeElement> {
		// When a scoped context key service is provided (e.g. when rendering into
		// the modal editor sidebar), create the tree with an instantiation service
		// that uses it so the tree's context descends from the modal. This keeps
		// modal-level context keys (e.g. `editorPartModal`) active while the tree
		// has focus.
		const treeInstantiationService = contextKeyService
			? disposables.add(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, contextKeyService])))
			: this.instantiationService;
		// Scope row toolbars to the sidebar or view so each row doesn't add a listener to the window context.
		const rendererInstantiationService = contextKeyService ? treeInstantiationService : this.scopedInstantiationService;

		const resourceLabels = disposables.add(this.instantiationService.createInstance(ResourceLabels, { onDidChangeVisibility }));
		const actionRunner = disposables.add(new ChangesViewActionRunner(
			() => this.scope.changes.resourceObs.get(),
			() => this.getSessionDiscardRef(),
			getSelection ?? (() => this.getTreeSelection()),
		));
		// The root the changes' labels are relative to: the one folder, or the one repository several folders are in, whose
		// changes are not grouped; computed once for the workspace, not for each row
		const labelRoot = derived(reader => {
			const workspace = this.getActiveChangesetWorkspace(reader);
			const folder = this.getTreeRootFolder(workspace);
			return folder?.root.scheme === GITHUB_REMOTE_FILE_SCHEME
				? { uri: URI.from({ scheme: Schemas.copilotPr, path: '/' }), isSharedRepository: false }
				: folder ? { uri: folder.workingDirectory, isSharedRepository: false } : { uri: this.changesViewService.getSharedRepositoryRoot(workspace), isSharedRepository: true };
		});
		disposables.add(keepObserved(labelRoot));
		return disposables.add(treeInstantiationService.createInstance(
			WorkbenchCompressibleObjectTree<ChangesTreeElement>,
			'ChangesViewTree',
			container,
			new ChangesTreeDelegate(),
			[rendererInstantiationService.createInstance(ChangesTreeRenderer, resourceLabels, actionRunner,
				// Pass in the tree root to be used to compute the label description
				() => labelRoot.get().uri, this.scope), new ChangesSectionRenderer()],
			{
				alwaysConsumeMouseWheel: false,
				accessibilityProvider: {
					getAriaLabel: (element: ChangesTreeElement) => isChangesFileItem(element)
						? this.getChangesFileAriaLabel(element, labelRoot.get())
						: isChangesSectionItem(element)
							? getChangesSectionAriaLabel(element)
							: isChangesRootItem(element) && element.failure
								? localize('changesRepositoryFailedAria', "{0}, its changes could not be loaded: {1}", element.name, element.failure.message)
								: element.name,
					getWidgetAriaLabel: () => localize('changesViewTree', "Changes Tree")
				},
				dnd: {
					getDragURI: (element: ChangesTreeElement) => isChangesSectionItem(element) ? null : element.uri.toString(),
					getDragLabel: (elements) => {
						const uris = elements.map(e => e.uri);
						if (uris.length === 1) {
							return this.labelService.getUriLabel(uris[0], { relative: true });
						}
						return `${uris.length}`;
					},
					dispose: () => { },
					onDragOver: () => false,
					drop: () => { },
					onDragStart: (data, originalEvent) => {
						try {
							const elements = data.getData() as ChangesTreeElement[];
							const uris = elements.filter(isChangesFileItem).map(e => e.uri);
							this.instantiationService.invokeFunction(accessor => fillEditorsDragData(accessor, uris, originalEvent));
						} catch {
							// noop
						}
					},
				},
				identityProvider: {
					getId: getChangesTreeElementId
				},
				indent: this.changesViewService.viewModeObs.get() === ChangesViewMode.List ? 0 : 8,
				compressionEnabled: true,
				sorter: new ChangesTreeSorter(() => this.changesViewService.viewModeObs.get()),
				twistieAdditionalCssClass: (e: unknown) => {
					if (isChangesSectionItem(e as ChangesTreeElement)) {
						return 'force-twistie';
					}
					return this.changesViewService.viewModeObs.get() === ChangesViewMode.List
						? 'force-no-twistie'
						: undefined;
				},
			}
		));
	}

	async openChanges(resource?: URI): Promise<void> {
		const changesByKind = this.changesByKindObs.get();
		const changes = [...changesByKind.files, ...changesByKind.testFiles];
		if (changes.length === 0) {
			return;
		}

		if (this.shouldOpenModalDiff()) {
			const changeToOpen = resource ? changes.find(c => isEqual(c.uri, resource)) : undefined;
			await this._openFileItem(changeToOpen ?? changes[0], changesByKind, false, false, false, changes.length > 1);
			return;
		}

		// Open multi-file diff editor
		await this._openMultiFileDiffEditor(resource);
	}

	/**
	 * Renders the files header (Branch Changes dropdown + diff stats) into the panel.
	 * Standard layout only; {@link DesktopChangesViewPane} overrides this to a no-op
	 * because the header lives in the custom Changes editor instead.
	 */
	protected createFilesHeader(contentContainer: HTMLElement): void {
		this.filesHeaderNode = dom.append(contentContainer, $('.changes-files-header'));

		const filesHeaderToolbarContainer = dom.append(this.filesHeaderNode, $('.changes-files-header-toolbar'));
		this._register(this.scopedInstantiationService.createInstance(MenuWorkbenchToolBar, filesHeaderToolbarContainer, MenuId.ChatEditingSessionChangesFileHeaderToolbar, {
			menuOptions: { shouldForwardArgs: true },
			actionViewItemProvider: (action) => {
				if (action.id === 'chatEditing.versionsPicker' && action instanceof MenuItemAction) {
					return this.scopedInstantiationService.createInstance(ChangesPickerActionItem, action, undefined, undefined, this.scope);
				}
				return undefined;
			},
		}));

		this.fileHeaderToolbarContainer = dom.append(this.filesHeaderNode, $('.changes-files-header-right-toolbar'));
		this._register(this.scopedInstantiationService.createInstance(MenuWorkbenchToolBar, this.fileHeaderToolbarContainer, MenuId.ChatEditingSessionChangesFileHeaderRightToolbar, {
			menuOptions: { shouldForwardArgs: true },
			actionViewItemProvider: (action, options) => {
				if (action.id === ChangesDiffStatsAction.ID && action instanceof MenuItemAction) {
					return this.scopedInstantiationService.createInstance(ChangesDiffStatsActionItem, action, options, this.scope);
				}
				return undefined;
			},
		}));
	}

	/**
	 * Renders the Create-PR actions button bar into the actions container. Standard
	 * layout only; {@link DesktopChangesViewPane} overrides this to a no-op because
	 * the actions render in the Changes editor header instead.
	 */
	protected createActionsButtonBar(): void {
		if (!this.actionsContainer) {
			return;
		}

		const isAgentHostSessionObs = derived(reader => {
			const activeSession = this.scope.session.read(reader);
			return activeSession ? isAgentHostProviderId(activeSession.providerId) : false;
		});

		const source = createChangesSessionScope(this.changesViewService, this.sessionHost);
		this.renderDisposables.add(autorun(reader => {
			dom.clearNode(this.actionsContainer!);

			const isAgentHostSession = isAgentHostSessionObs.read(reader);

			const widget = isAgentHostSession
				? this.scopedInstantiationService.createInstance(ChangesWorkbenchButtonBarWidget, this.actionsContainer!, source, new Set<string>(), undefined)
				: this.scopedInstantiationService.createInstance(ChangesMenuWorkbenchButtonBarWidget, this.actionsContainer!, source.changes, this.hasGitOperationInProgressObs);
			reader.store.add(widget);
		}));
	}

	/**
	 * Whether the actions container should be shown for the given session state.
	 * Standard layout shows it for non-untitled sessions; {@link DesktopChangesViewPane}
	 * never shows it (the actions live in the Changes editor).
	 */
	protected isActionsContainerVisible(isUntitled: boolean): boolean {
		return !isUntitled;
	}

	/**
	 * Whether the files header shows, with the Repository picker in it: for a session with a Git repository or changes, and
	 * while one of several repositories is shown, also one without changes, so that the user can switch to another.
	 */
	protected isFilesHeaderVisible({ isUntitled, hasGitRepository, hasEntries, showsRepository }: { readonly isUntitled: boolean; readonly hasGitRepository: boolean; readonly hasEntries: boolean; readonly showsRepository: boolean }): boolean {
		return !isUntitled && (hasGitRepository || hasEntries || showsRepository);
	}

	/**
	 * Whether clicking a file opens the modal single-file diff. {@link DesktopChangesViewPane}
	 * never uses the modal editor.
	 */
	protected shouldOpenModalDiff(): boolean {
		return this.configurationService.getValue<string>('workbench.editor.useModal') === 'all';
	}

	/**
	 * Whether clicking a file opens a single-file diff by default (vs the
	 * multi-file diff editor). Alt inverts this.
	 */
	protected shouldOpenSingleFileDiffByDefault(): boolean {
		return this.configurationService.getValue<boolean>(SESSIONS_CHANGES_OPEN_SINGLE_FILE_DIFF_SETTING);
	}

	/**
	 * Reveal the CI checks section: expand it if collapsed and move keyboard
	 * focus into it. No-op when there are no checks to show.
	 */
	revealChecks(): void {
		if (!this.ciStatusWidget || !this.ciStatusWidget.visible) {
			return;
		}
		this.ciStatusWidget.expand();
		this.ciStatusWidget.focus();
	}

	private async _openFileItem(item: IChangesFileItem, changesByKind: ISessionChangesByKind<IChangesFileItem>, sideBySide: boolean, preserveFocus: boolean, pinned: boolean, includeSidebar: boolean): Promise<void> {
		const items = [...changesByKind.files, ...changesByKind.testFiles];
		const { uri: modifiedFileUri, originalUri, isDeletion } = item;
		// By URI: the rows of a repository's files are copies of the items, with its root
		const currentIndex = items.findIndex(candidate => isEqual(candidate.uri, item.uri));

		const sidebar = includeSidebar ? {
			render: (container: unknown, onDidLayout: Event<{ readonly height: number; readonly width: number }>, contextKeyService: IContextKeyService) => {
				return this.renderSidebarList(container as HTMLElement, onDidLayout, contextKeyService, changesByKind, (file, nextChangesByKind, nextSideBySide, nextPreserveFocus, nextPinned, nextIncludeSidebar) =>
					this._openFileItem(file, nextChangesByKind, nextSideBySide, nextPreserveFocus, nextPinned, nextIncludeSidebar));
			}
		} : undefined;

		const navigation = {
			total: items.length,
			current: currentIndex,
			navigate: (index: number) => {
				const target = items[index];
				if (target) {
					this._openFileItem(target, changesByKind, false, false, false, includeSidebar);
				}
			}
		};

		const group = sideBySide ? SIDE_GROUP : ACTIVE_GROUP;
		const labels = getChangesEditorLabels(item.uri, this.labelService);

		if (isDeletion && originalUri) {
			this.editorService.openEditor({
				resource: originalUri,
				...labels,
				options: { preserveFocus, pinned, modal: { sidebar, navigation } }
			}, group);
			return;
		}

		if (originalUri) {
			this.editorService.openEditor({
				original: { resource: originalUri },
				modified: { resource: modifiedFileUri },
				...labels,
				options: { preserveFocus, pinned, modal: { sidebar, navigation } }
			}, group);
			return;
		}

		this.editorService.openEditor({
			resource: modifiedFileUri,
			...labels,
			options: { preserveFocus, pinned, modal: { sidebar, navigation } }
		}, group);
	}

	private async _openSingleFileDiffEditor(item: IChangesFileItem, sideBySide: boolean, preserveFocus: boolean, pinned: boolean): Promise<void> {
		const { uri, originalUri, isDeletion } = item;
		const group = sideBySide ? SIDE_GROUP : ACTIVE_GROUP;
		const labels = getChangesEditorLabels(uri, this.labelService);

		// Always open a diff editor. Added files (no original) and deleted files
		// (no modified) are shown as a diff against an empty side, matching the
		// "Open Changes" action.
		const modifiedUri = isDeletion ? undefined : uri;
		const pane = await this.editorService.openEditor({
			original: { resource: originalUri },
			modified: { resource: modifiedUri },
			...labels,
			options: { preserveFocus, pinned }
		}, group);

		// Show the whole file rather than folding unchanged regions, since this
		// diff is opened to review one specific file. No open-call option exists
		// for this, so apply it via updateOptions() once the pane resolves - but
		// the pane's diff editor control is reused across different inputs, so
		// restore the configured value once this input is no longer active,
		// rather than leaving the override stuck for whatever opens next.
		const control = pane?.getControl();
		if (pane && isDiffEditor(control)) {
			const openedInput = pane.input;
			control.updateOptions({ hideUnchangedRegions: { enabled: false } });
			const listener = pane.group.onDidActiveEditorChange(() => {
				if (pane.group.activeEditor === openedInput) {
					return;
				}
				listener.dispose();
				control.updateOptions({ hideUnchangedRegions: { enabled: this.configurationService.getValue<boolean>('diffEditor.hideUnchangedRegions.enabled') } });
			});
			this._register(listener);
		}
	}

	private async _openMultiFileDiffEditor(reveal?: URI): Promise<void> {
		const sessionResource = this.scope.changes.resourceObs.get();
		const changes = this.scope.changes.changesObs.get();

		if (!sessionResource || changes.length === 0) {
			return;
		}

		// Opening a file diff is a deliberate action, so reveal the (possibly hidden)
		// editor area explicitly to show it. The Changes editor is otherwise excluded
		// from auto reveal-on-open, and the explicit reveal is not undone by the
		// automatic desktop hide rules.
		this.hostLayoutService.revealEditorPartExplicitly();

		// Determine the reveal target (original/modified URI pair) from the
		// current change list, so the multi-diff editor can navigate to it.
		let options: IMultiDiffEditorOptions | undefined;
		if (reveal) {
			const target = changes.find(c => isChangesFileResource(c, reveal));
			if (target) {
				options = {
					viewState: {
						revealData: {
							resource: {
								original: target.originalUri,
								modified: target.modifiedUri,
							},
						},
					},
				} satisfies IMultiDiffEditorOptions;
			}
		}

		// Open the session Changes editor using the sessions source URI. The
		// resource list is resolved via `ChangesMultiDiffSourceResolver` and
		// updates reactively as `activeSessionChangesObs` changes.
		await this.sessionChangesService.openChangesEditor(sessionResource, options);
	}

	override dispose(): void {
		this.tree = undefined;
		super.dispose();
	}
}

/**
 * Changes view for the desktop layout: the files list lives in the docked
 * detail panel while the Branch Changes header, Create-PR actions, and diffs are
 * shown in the custom Changes editor. Overrides the standard hooks to omit the
 * in-panel header/actions.
 */
export class DesktopChangesViewPane extends ChangesViewPane {

	protected override createFilesHeader(_contentContainer: HTMLElement): void {
		// No in-panel header in desktop; it lives in the Changes editor.
	}

	protected override createActionsButtonBar(): void {
		// No in-panel Create-PR actions in desktop; they live in the Changes editor header.
	}

	protected override isActionsContainerVisible(_isUntitled: boolean): boolean {
		return false;
	}

	protected override shouldOpenModalDiff(): boolean {
		// Desktop never uses the modal editor.
		return false;
	}
}

export class ChangesViewPaneContainer extends ViewPaneContainer {
	constructor(
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IConfigurationService configurationService: IConfigurationService,
		@IExtensionService extensionService: IExtensionService,
		@IWorkspaceContextService contextService: IWorkspaceContextService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@ILogService logService: ILogService,
	) {
		super(CHANGES_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }, instantiationService, configurationService, layoutService, contextMenuService, telemetryService, extensionService, themeService, storageService, contextService, viewDescriptorService, logService);
	}

	override create(parent: HTMLElement): void {
		super.create(parent);
		parent.classList.add('changes-viewlet');
	}
}

// --- Action Runner

class ChangesViewActionRunner extends ActionRunner {

	constructor(
		private readonly getSessionResource: () => URI | undefined,
		private readonly getSessionDiscardRef: () => string,
		private readonly getSelectedFileItems: () => IChangesFileItem[]
	) {
		super();
	}

	protected override async runAction(action: IAction, context: ChangesTreeElement): Promise<void> {
		if (!(action instanceof MenuItemAction)) {
			return super.runAction(action, context);
		}

		const sessionResource = this.getSessionResource();
		const discardRef = this.getSessionDiscardRef();
		const selection = this.getSelectedFileItems();

		const contextIsSelected = selection.some(s => s === context);
		const actualContext = contextIsSelected ? selection : [context];
		const args = actualContext.map(e => {
			if (ResourceTree.isResourceNode(e)) {
				return ResourceTree.collect(e);
			}

			return isChangesFileItem(e) ? [e] : [];
		}).flat();
		await action.run(sessionResource, discardRef, ...args.map(item => item.uri));
	}
}

// --- Tree Delegate and Sorter

class ChangesTreeDelegate implements IListVirtualDelegate<ChangesTreeElement> {
	static readonly ROW_HEIGHT = 22;

	getHeight(_element: ChangesTreeElement): number {
		return ChangesTreeDelegate.ROW_HEIGHT;
	}

	getTemplateId(element: ChangesTreeElement): string {
		return isChangesSectionItem(element) ? ChangesSectionRenderer.TEMPLATE_ID : ChangesTreeRenderer.TEMPLATE_ID;
	}
}

class ChangesTreeSorter implements ITreeSorter<ChangesTreeElement> {
	constructor(private readonly viewMode: () => ChangesViewMode) { }

	compare(a: ChangesTreeElement, b: ChangesTreeElement): number {
		// Repository rows keep their order: the folders', with changes outside every repository last
		if (isChangesRootItem(a) && isChangesRootItem(b)) {
			return 0;
		}
		const aIsSection = isChangesSectionItem(a);
		const bIsSection = isChangesSectionItem(b);
		if (aIsSection !== bIsSection) {
			return aIsSection ? 1 : -1;
		}
		if (this.viewMode() === ChangesViewMode.List) {
			// List
			const aPath = (a as IChangesFileItem).uri.fsPath;
			const bPath = (b as IChangesFileItem).uri.fsPath;

			return comparePaths(aPath, bPath);
		}

		// Tree
		const aIsDirectory = ResourceTree.isResourceNode(a);
		const bIsDirectory = ResourceTree.isResourceNode(b);

		if (aIsDirectory !== bIsDirectory) {
			return aIsDirectory ? -1 : 1;
		}

		const aName = ResourceTree.isResourceNode(a)
			? a.name
			: basename((a as IChangesFileItem).uri);
		const bName = ResourceTree.isResourceNode(b)
			? b.name
			: basename((b as IChangesFileItem).uri);

		return compareFileNames(aName, bName);
	}
}

// --- View Mode Actions

export class SetChangesListViewModeAction extends ViewAction<ChangesViewPane> {
	constructor() {
		super({
			id: 'workbench.changesView.action.setListViewMode',
			title: localize('setListViewMode', "View as List"),
			viewId: CHANGES_VIEW_ID,
			f1: false,
			icon: Codicon.listFlat,
			toggled: ChangesContextKeys.ViewMode.isEqualTo(ChangesViewMode.List),
			menu: {
				id: MenuId.ChatEditingSessionTitleToolbar,
				group: '1_viewmode',
				order: 1
			}
		});
	}

	async runInView(accessor: ServicesAccessor, _view: ChangesViewPane): Promise<void> {
		logChangesViewViewModeChange(accessor.get(ITelemetryService), ChangesViewMode.List);
		accessor.get(IChangesViewService).setViewMode(ChangesViewMode.List);
	}
}

export class SetChangesTreeViewModeAction extends ViewAction<ChangesViewPane> {
	constructor() {
		super({
			id: 'workbench.changesView.action.setTreeViewMode',
			title: localize('setTreeViewMode', "View as Tree"),
			viewId: CHANGES_VIEW_ID,
			f1: false,
			icon: Codicon.listTree,
			toggled: ChangesContextKeys.ViewMode.isEqualTo(ChangesViewMode.Tree),
			menu: {
				id: MenuId.ChatEditingSessionTitleToolbar,
				group: '1_viewmode',
				order: 2
			}
		});
	}

	async runInView(accessor: ServicesAccessor, _view: ChangesViewPane): Promise<void> {
		logChangesViewViewModeChange(accessor.get(ITelemetryService), ChangesViewMode.Tree);
		accessor.get(IChangesViewService).setViewMode(ChangesViewMode.Tree);
	}
}

// --- Versions Picker Action

export class VersionsPickerAction extends Action2 {
	static readonly ID = 'chatEditing.versionsPicker';

	constructor() {
		super({
			id: VersionsPickerAction.ID,
			title: localize2('chatEditing.versionsPicker', 'Versions'),
			category: CHAT_CATEGORY,
			icon: Codicon.listFilter,
			f1: false,
			menu: [{
				id: MenuId.ChatEditingSessionChangesFileHeaderToolbar,
				group: 'navigation',
				order: 9,
				when: ActiveSessionContextKeys.HasGitRepository,
			}, {
				id: Menus.SessionsEditorHeaderPrimary,
				group: 'navigation',
				order: 1,
				when: desktopChangesEditorHeader,
			}, {
				// The header that the Changes editor draws itself, where the editor part around it does not
				id: Menus.SessionsEditorHeaderPrimary,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, SessionChangesEditorDrawsHeaderContext),
			}],
		});
	}

	override async run(): Promise<void> { }
}

/** A {@link ChangesPickerSummary} lease: the summary elements to host in a picker label. */
interface IChangesPickerSummaryLease extends IDisposable {
	readonly elements: readonly HTMLElement[];
}

/** The `· N Files +x -y` elements of the Changes picker, rendered with animated counters. */
class ChangesPickerSummaryContent extends Disposable {

	readonly elements: readonly HTMLElement[];

	constructor(
		summaryObs: IObservable<ISessionChangesSummary | undefined>,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		const separator = dom.$('span.changes-picker-separator', { 'aria-hidden': 'true' }, '\u00b7');
		const summaryElement = dom.$('span.changes-picker-summary', { 'aria-hidden': 'true' });
		this.elements = [separator, summaryElement];

		this._register(instantiationService.createInstance(ChangesStatsWidget, summaryElement, derived(reader => {
			const summary = summaryObs.read(reader);
			return summary ? { files: summary.files, insertions: summary.additions, deletions: summary.deletions } satisfies IChangesStats : undefined;
		}), true));
		this._register(autorun(reader => {
			dom.setVisibility(!!summaryObs.read(reader), separator, summaryElement);
		}));
	}
}

/**
 * A session's changes summary, shared by the Changes picker instances.
 *
 * Editor headers re-create their action view items whenever the active editor
 * changes, which happens several times while switching sessions. Leasing one
 * summary to consecutive pickers (moving its elements into each new label) lets
 * counter animations continue across those re-creations. The summary outlives
 * its last lease briefly so that the next picker can pick it up.
 */
export class ChangesPickerSummary extends Disposable {

	private static readonly RELEASE_DELAY = 1000;

	private readonly _content = this._register(new MutableDisposable<ChangesPickerSummaryContent>());
	private readonly _releaseScheduler = this._register(new RunOnceScheduler(() => this._content.clear(), ChangesPickerSummary.RELEASE_DELAY));
	private _leased = false;

	constructor(
		private readonly _summaryObs: IObservable<ISessionChangesSummary | undefined>,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
	}

	/**
	 * Leases the shared summary. While it is leased (e.g. two editor headers show
	 * a picker at once), additional callers receive a summary of their own.
	 */
	acquire(): IChangesPickerSummaryLease {
		if (this._leased) {
			const content = this._createContent();
			return { elements: content.elements, dispose: () => content.dispose() };
		}

		this._leased = true;
		this._releaseScheduler.cancel();
		const content = this._content.value ??= this._createContent();
		let released = false;
		return {
			elements: content.elements,
			dispose: () => {
				if (released) {
					return;
				}
				released = true;
				this._leased = false;
				if (!this._store.isDisposed) {
					this._releaseScheduler.schedule();
				}
			},
		};
	}

	private _createContent(): ChangesPickerSummaryContent {
		return this._instantiationService.createInstance(ChangesPickerSummaryContent, this._summaryObs);
	}
}

/** The branches a base branch selection can compare against, as they load. */
interface IBaseBranchCandidatesOfSelection {
	readonly selection: ISessionChangesetBaseBranchSelection;
	readonly state: BaseBranchCandidatesState;
}

export class ChangesPickerActionItem extends ActionWidgetDropdownActionViewItem {
	private readonly _labelObs: IObservable<IChangesPickerLabel | undefined>;
	private readonly _summaryObs: IObservable<ISessionChangesSummary | undefined> | undefined;
	/** Whether the Changes editor of this picker does not show the changes its summary is of yet. */
	private readonly _changesPendingObs: IObservable<boolean>;
	private readonly _pickerEnabledObs: IObservable<boolean>;
	private readonly _summaryLease = this._register(new MutableDisposable());
	private readonly _changes: IChangesSessionObservables;
	private readonly _onDidChangeActions: Emitter<void>;
	/** The branches the submenu of the Branch row lists while the list of changesets is open, and the selection they are of. */
	private _baseBranchCandidates: IBaseBranchCandidatesOfSelection | undefined;
	private readonly _baseBranchCandidatesRequest = this._register(new MutableDisposable<DisposableStore>());
	private _container: HTMLElement | undefined;
	private _labelElement: HTMLElement | undefined;

	constructor(
		action: MenuItemAction,
		private readonly _summary: ChangesPickerSummary | undefined,
		labelObs: IObservable<IChangesPickerLabel | undefined> | undefined,
		scope: IChangesSessionScope | undefined,
		@IActionWidgetService actionWidgetService: IActionWidgetService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChangesViewService changesViewService: IChangesViewService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IChangesEditorScope editorScope: IChangesEditorScope,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		// Without an explicit scope the picker follows the active session.
		const changes = scope?.changes ?? getActiveSessionChanges(changesViewService);
		const onDidChangeActions = new Emitter<void>();
		const actionProvider: IActionWidgetDropdownActionProvider = {
			onDidChangeActions: onDidChangeActions.event,
			getActions: () => {
				const changesets = changes.changesetsObs.get() ?? [];
				const selectedChangeset = changes.changesetObs.get();
				const sessionResource = changes.resourceObs.get();
				const catalogueLoading = changes.changesetsLoadingObs.get();
				const session = scope?.session.get();

				return changesets.map(changeset => ({
					...action,
					id: `agents.changes.changeset.${getWellKnownChangesetId(changeset.id)}`,
					label: changeset.label,
					detail: changeset.description,
					checked: selectedChangeset?.id === changeset.id,
					category: {
						label: this._getChangesetCategory(changeset),
						showHeader: false,
						order: 0
					},
					enabled: !catalogueLoading && changeset.isEnabled.get(),
					...(changeset.id === BRANCH_CHANGES_CHANGESET_ID ? this._getBaseBranchSubmenu() : undefined),
					run: async () => {
						if (changes.changesetsLoadingObs.get()
							|| !isEqual(changes.resourceObs.get(), sessionResource)) {
							return;
						}
						// An explicit scope without a session must never write to the active session.
						if (scope && !session) {
							return;
						}
						changesViewService.setChangesetId(changeset.id, session, scope?.chat.get());
						logChangesViewVersionModeChange(this.telemetryService, changeset.id);
					}
				} satisfies IActionWidgetDropdownAction));
			},
		};

		super(action, { actionProvider, listOptions: { detailItemHeight: 44 } }, actionWidgetService, keybindingService, contextKeyService, telemetryService);
		this._changes = changes;
		this._onDidChangeActions = this._register(onDidChangeActions);
		this._register(this.onDidChangeDropdownVisibility(visible => this._updateBaseBranchCandidates(visible)));

		this._labelObs = labelObs ?? createChangesPickerLabelObservable(this, changes);
		this._pickerEnabledObs = derived(reader => {
			const changesets = changes.changesetsObs.read(reader);
			if (changes.changesetsLoadingObs.read(reader)) {
				// Keep the picker stable; its retained entries cannot be selected until the new catalogue arrives.
				return (changesets?.length ?? 0) > 0;
			}
			return changesets?.some(changeset => changeset.isEnabled.read(reader)) ?? false;
		});

		const changesPendingObs = this._changesPendingObs = editorScope.changesPendingObs ?? constObservable(false);
		// Stats of other changes must not show over the editor's diffs, nor be announced, while it does not show these.
		this._summaryObs = this._summary
			? derived(reader => changesPendingObs.read(reader) ? undefined : changes.changesSummaryObs.read(reader))
			: undefined;
		this._register(autorun(reader => {
			this._labelObs.read(reader);
			this._summaryObs?.read(reader);
			const pickerEnabled = this._pickerEnabledObs.read(reader);
			this._container?.classList.toggle('changes-pending', changesPendingObs.read(reader));

			if (this.element) {
				this.updatePickerLabel();
				this.updateTooltip();
				this.updateAvailability(pickerEnabled);
			}
		}));
	}

	/** Ties the lifetime of `disposable` to this item. */
	own<T extends IDisposable>(disposable: T): T {
		return this._register(disposable);
	}

	override render(container: HTMLElement): void {
		this._container = container;
		super.render(container);

		container.classList.add('changes-picker-action-rich');
		// Only the pickers of a Changes editor's header have a summary
		container.classList.toggle('changes-picker-action-filled', !!this._summary);
		container.classList.toggle('changes-pending', this._changesPendingObs.get());
		this.updateAvailability(this._pickerEnabledObs.get());
	}

	private updateAvailability(available: boolean): void {
		const enabled = available && this.action.enabled;
		this.setDropdownEnabled(available);
		this._container?.classList.toggle('disabled', !enabled);
		this.element?.classList.toggle('disabled', !enabled);
		this.element?.setAttribute('aria-disabled', String(!enabled));
	}

	protected override updateEnabled(): void {
		super.updateEnabled();
		this.updateAvailability(this._pickerEnabledObs?.get() ?? false);
	}

	/**
	 * Builds the label structure once; {@link updatePickerLabel} updates it in place.
	 */
	protected override renderLabel(element: HTMLElement): IDisposable | null {
		this._labelElement = dom.$('span.changes-picker-label');
		const contents: HTMLElement[] = [this._labelElement];
		this._summaryLease.clear();
		if (this._summary) {
			const lease = this._summary.acquire();
			this._summaryLease.value = lease;
			contents.push(...lease.elements);
		}

		const chevron = renderIcon(Codicon.chevronDownCompact);
		chevron.setAttribute('aria-hidden', 'true');
		contents.push(chevron);
		dom.reset(element, ...contents);
		this.updatePickerLabel();

		return null;
	}

	private updatePickerLabel(): void {
		if (this._labelElement) {
			const label = this._labelObs.get();
			this._labelElement.textContent = label?.label ?? this.action.label;
			this._labelElement.classList.toggle('non-default', label?.isNonDefault ?? false);
		}
	}

	protected override getTooltip(): string {
		const label = this._labelObs.get();
		const tooltip = label?.tooltip || label?.label;
		if (!tooltip) {
			return super.getTooltip() || this.action.label;
		}

		const summary = this._summaryObs?.get();
		return summary
			? localize('changesView.picker.tooltipWithSummary', "{0}, {1}", tooltip, getChangesSummaryLabel(summary))
			: tooltip;
	}

	protected override setAriaLabelAttributes(element: HTMLElement): void {
		super.setAriaLabelAttributes(element);
		const label = this._labelObs.get();
		const tooltip = this.getTooltip();
		element.ariaLabel = label?.tooltip
			? localize('changesView.picker.ariaLabelWithDescription', "{0}: {1}", label.label, tooltip)
			: tooltip;
	}

	private _getChangesetCategory(changeset: ISessionChangeset): string {
		switch (changeset.id) {
			case BRANCH_CHANGES_CHANGESET_ID:
			case UNCOMMITTED_CHANGES_CHANGESET_ID:
				return 'repository';
			case SESSION_CHANGES_CHANGESET_ID:
			case TURN_CHANGES_CHANGESET_ID:
				return 'checkpoints';
			default:
				return '';
		}
	}

	private _getBaseBranchSelection(reader?: IReader): ISessionChangesetBaseBranchSelection | undefined {
		// One repository shown on its own compares against its own base branch, which the host does not yet change per repository
		if (this._changes.repositoryObs.read(reader)) {
			return undefined;
		}
		return this._changes.changesetsObs.read(reader)?.find(changeset => changeset.id === BRANCH_CHANGES_CHANGESET_ID)?.baseBranchSelection?.read(reader);
	}

	/** The submenu of the Branch row, which a pen opens to change the base branch it compares against, while the base can change. */
	private _getBaseBranchSubmenu(): Pick<IActionWidgetDropdownAction, 'submenuActions' | 'submenuOptions' | 'submenuButton' | 'hover'> | undefined {
		const selection = this._getBaseBranchSelection();
		const currentRef = selection && this._changes.baseBranchRefObs.get();
		const sessionResource = this._changes.resourceObs.get();
		// Branches of another selection are of another session, chat or changeset, as the changesets may be while the catalogue loads.
		if (!selection || !currentRef || this._changes.changesetsLoadingObs.get() || (this._baseBranchCandidates && this._baseBranchCandidates.selection !== selection)) {
			return undefined;
		}
		// The list asks for its rows before it tells this item it opens.
		const candidates = this._baseBranchCandidates?.state ?? { kind: 'loading' };
		if (candidates.kind === 'failed') {
			return undefined;
		}
		return {
			// Like the row's own run, a pick changes nothing while the catalogue loads, when it still lists the changesets shown before.
			submenuActions: getBaseBranchSubmenuActions(candidates, currentRef, selection, () => !this._changes.changesetsLoadingObs.get()
				&& isEqual(this._changes.resourceObs.get(), sessionResource)
				&& this._getBaseBranchSelection() === selection, this.notificationService),
			submenuOptions: getBaseBranchSubmenuOptions(),
			submenuButton: { icon: Codicon.editCompact, label: localize('changesView.picker.changeBaseBranch', "Change Base Branch...") },
			// The branches line up with the list of changesets rather than center on the Branch row.
			hover: { alignToParentTop: true },
		};
	}

	/** Loads the branches of the Branch row's submenu while the list of changesets is `visible`. */
	private _updateBaseBranchCandidates(visible: boolean): void {
		this._baseBranchCandidatesRequest.clear();
		if (!visible) {
			this._setBaseBranchCandidates(undefined);
			return;
		}
		const request = this._baseBranchCandidatesRequest.value = new DisposableStore();
		// Observing the selection keeps the Branch changeset loaded while another changeset is shown, so the pen shows as soon as its state arrives.
		const selectionObs = derived(reader => this._getBaseBranchSelection(reader));
		request.add(autorun(reader => {
			const selection = selectionObs.read(reader);
			if (!selection) {
				this._setBaseBranchCandidates(undefined);
				return;
			}
			const token = cancelOnDispose(reader.store);
			this._setBaseBranchCandidates({ selection, state: { kind: 'loading' } });
			selection.getCandidates(token).then(candidates => {
				if (!token.isCancellationRequested) {
					this._setBaseBranchCandidates({ selection, state: { kind: 'loaded', candidates } });
				}
			}, error => {
				if (token.isCancellationRequested) {
					return;
				}
				if (!isCancellationError(error)) {
					this.notificationService.error(error);
				}
				this._setBaseBranchCandidates({ selection, state: { kind: 'failed' } });
			});
		}));
	}

	private _setBaseBranchCandidates(candidates: IBaseBranchCandidatesOfSelection | undefined): void {
		this._baseBranchCandidates = candidates;
		this._onDidChangeActions.fire();
	}
}

function getChangesSummaryFilesLabel(files: number): string {
	return files === 1
		? localize('changesView.diffStats.file', "1 file")
		: localize('changesView.diffStats.files', "{0} files", files);
}

function getChangesSummaryLabel({ files, additions, deletions }: ISessionChangesSummary): string {
	return localize('changesView.diffStats.accessibleLabel', "{0}, {1} additions, {2} deletions", getChangesSummaryFilesLabel(files), additions, deletions);
}

// --- Diff Stats Actions

export class ChangesDiffStatsAction extends Action2 {
	static readonly ID = 'workbench.changesView.action.viewChanges';

	constructor() {
		super({
			id: ChangesDiffStatsAction.ID,
			title: localize2('changesView.viewChanges', 'View All Changes'),
			f1: false,
			menu: [{
				id: MenuId.ChatEditingSessionChangesFileHeaderRightToolbar,
				group: 'navigation',
				order: 1,
				when: ChatContextKeys.hasAgentSessionChanges
			}],
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const viewsService = accessor.get(IViewsService);
		const view = viewsService.getViewWithId<ChangesViewPane>(CHANGES_VIEW_ID);
		await view?.openChanges();
	}
}

/**
 * Opens the Changes view and reveals (expands + focuses) the CI checks section.
 */
export class RevealCIChecksAction extends Action2 {
	static readonly ID = REVEAL_CI_CHECKS_COMMAND_ID;

	constructor() {
		super({
			id: RevealCIChecksAction.ID,
			title: localize2('revealChecks', 'Reveal Checks'),
			category: CHAT_CATEGORY,
			f1: false,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const viewsService = accessor.get(IViewsService);
		const view = await viewsService.openView<ChangesViewPane>(CHANGES_VIEW_ID, true);
		view?.revealChecks();
	}
}

class ChangesDiffStatsActionItem extends ActionViewItem {
	protected readonly _widget: ChangesSummaryWidget;

	constructor(
		action: MenuItemAction,
		options: IActionViewItemOptions,
		scope: IChangesSessionScope,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(null, action, { ...options, icon: false, label: false });

		this._widget = this._register(instantiationService.createInstance(ChangesSummaryWidget, scope.changes.changesSummaryObs));

		this._register(autorun(reader => {
			const changesSummary = this._widget.summary.read(reader);
			if (changesSummary === undefined) {
				return;
			}

			this.updateTooltip();
		}));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('changes-diff-stats-action');

		if (!this.label) {
			return;
		}

		this.renderLabelContents(this.label);
	}

	protected renderLabelContents(label: HTMLElement): void {
		this._widget.render(label);
	}

	protected override getTooltip(): string | undefined {
		const changesSummary = this._widget.summary.get();
		if (changesSummary === undefined) {
			return undefined;
		}

		return getChangesSummaryLabel(changesSummary);
	}
}
