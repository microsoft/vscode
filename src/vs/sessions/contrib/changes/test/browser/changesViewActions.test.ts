/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IAction, SubmenuAction } from '../../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { constObservable, derivedObservableWithCache, IObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuItemAction, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { NullCommandService } from '../../../../../platform/commands/test/common/nullCommandService.js';
import { TestStorageService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionListDelegate, IActionListItem, IActionListUpdateOptions } from '../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetDropdownAction } from '../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { Context, ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { INotificationHandle, NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { EditorContextKeys } from '../../../../../editor/common/editorContextKeys.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { ICommandActionToggleInfo } from '../../../../../platform/action/common/action.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDiffEditorOptionsService, SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, SESSIONS_EDITOR_WORD_WRAP_SETTING, SessionsDiffViewModeContext, SessionsWordWrap } from '../../../../../workbench/services/editor/common/diffEditorOptionsService.js';
import { ActiveEditorContext, AuxiliaryBarVisibleContext, IsAuxiliaryWindowContext, IsSessionsWindowContext, IsTopRightEditorGroupContext, LayoutModeContext, MainEditorAreaVisibleContext, TextCompareEditorActiveContext } from '../../../../../workbench/common/contextkeys.js';
import { ChatPetAchievementId, ChatPetAchievementIds } from '../../../../../workbench/contrib/chat/browser/chatPetAchievements.js';
import { IChatPetService } from '../../../../../workbench/contrib/chat/browser/chatPetService.js';
import { TEXT_FILE_EDITOR_ID } from '../../../../../workbench/contrib/files/common/files.js';
import { OpenMultiDiffEditorLayoutDebugAction } from '../../../../../workbench/contrib/multiDiffEditor/browser/actions.js';
import { MultiDiffEditorFileListAvailableContext, MultiDiffEditorFilesViewAndPositionMenu } from '../../../../../workbench/contrib/multiDiffEditor/common/multiDiffEditor.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IVisibleEditorPane } from '../../../../../workbench/common/editor.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { SESSIONS_FLOATING_DETAILS_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { AgentsWindowMenus } from '../../../../browser/agentsWindowMenus.js';
import { setHostSessionContextKeys } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { createTestActiveSession } from '../../../../test/browser/sessionViewTestUtils.js';
import { IFocusedSessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ITestSessionWithChat, stubSessionHosts, stubSessionHostsFromSessionsService, testGridPanes, withCreatedStatus, testPaneContentOf } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChat, ISessionChangeset, ISessionChangesetBaseBranchCandidates, ISessionChangesetBaseBranchSelection, ISessionChangesSummary, ISessionFolder, ISessionWorkspace } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ActiveSessionContextKeys, ChangesContextKeys, ChangesViewMode, SessionChangesTestFilesSeparatedContext } from '../../../../../workbench/contrib/sessions/common/changes.js';
import { IChangesSessionObservables, IChangesSessionScope, IChangesViewService, NoChangesEditorScope } from '../../../../../workbench/contrib/sessions/common/changesViewService.js';
import { IsPhoneLayoutContext, SessionArtifactIntegrationsEnabledContext, SessionHasChangesContext, SessionHasWorkspaceContext, SessionIsCreatedContext, SessionWorkspaceIsVirtualContext, DesktopChangesEditorTransitionContext, DesktopDiffEditorInputActiveContext, DesktopLayoutContext, SessionChangesEditorDrawsHeaderContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { activeSessionCIFixRequested, hasActiveSessionFailedCIChecks } from '../../../../../workbench/contrib/sessions/browser/fixCIChecks.js';
import { CustomViewVisibleContext } from '../../../../common/agentsWindowContextKeys.js';
import { SessionChangesEditor } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import { MultiDiffEditor } from '../../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditor.js';
import { CHANGES_HEADER_ACTIONS_ID, ChangesPickerActionItem, ChangesPickerSummary, isChangesActionsWorkspaceReady, unlockChatPetCreatePullRequestAchievement } from '../../../../../workbench/contrib/sessionChanges/browser/changesView.js';
import { SessionsChangesAccessibilityHelp } from '../../../../../workbench/contrib/sessionChanges/browser/sessionsChangesAccessibilityHelp.js';
import '../../browser/changesViewActions.js';
import '../../../../browser/layoutActions.js';
import { FIX_CI_CHECKS_COMMAND_ID } from '../../browser/checksActions.js';
import '../../../codeReview/browser/codeReview.contributions.js';
import '../../../editor/browser/editor.contribution.js';

// Awaited while this file loads so that the contribution's permanent registrations are in place before
// any suite runs instead of being registered by this suite.
const { changesViewWhen } = await import('../../browser/changes.contribution.js');

function contextWith(values: Record<string, unknown>): Context {
	const context = new Context(1, null);
	for (const [key, value] of Object.entries(values)) {
		context.setValue(key, value);
	}
	return context;
}

function getToggledExpression(toggled: ContextKeyExpression | ICommandActionToggleInfo | undefined): ContextKeyExpression | undefined {
	return toggled && hasKey(toggled, { condition: true }) ? toggled.condition : toggled;
}

/** The Changes editor's own actions, which a chat window shows in the editor's header row rather than in its tab row. */
const CHANGES_EDITOR_OWN_ACTIONS = ['workbench.action.agentSessions.collapseAllDiffs', 'workbench.action.agentSessions.expandAllDiffs', 'workbench.action.agentSessions.toggleDiffEditorWordWrap', 'multiDiffEditor.toggleSyncSplitView', 'Diff View'];

suite('Changes View Actions', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('Changes view is available for new and created workspace sessions', () => {
		assert.ok(changesViewWhen);
		const context = new Context(1, null);
		context.setValue(IsPhoneLayoutContext.key, false);
		context.setValue(SessionHasWorkspaceContext.key, true);
		context.setValue(SessionIsCreatedContext.key, false);
		const whileNew = changesViewWhen.evaluate(context);

		context.setValue(SessionIsCreatedContext.key, true);
		assert.deepStrictEqual({
			whileNew,
			afterCreation: changesViewWhen.evaluate(context),
		}, {
			whileNew: true,
			afterCreation: true,
		});
	});

	test('Open Pull Request delegates to the shared GitHub action', async () => {
		const activeSession = new class extends mock<ITestSessionWithChat>() { };
		const calls: { readonly commandId: string; readonly args: readonly unknown[] }[] = [];
		const instantiationService = new TestInstantiationService();
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<R = unknown>(commandId: string, ...args: unknown[]): Promise<R | undefined> {
				calls.push({ commandId, args });
				return undefined;
			}
		});

		instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
			readonly activeSession = constObservable<ITestSessionWithChat | undefined>(activeSession);
		});
		stubSessionHostsFromSessionsService(instantiationService);

		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('workbench.action.agentSessions.openPullRequest')!.handler(accessor));

		assert.deepStrictEqual(calls, [{
			commandId: 'workbench.agentSessions.action.openPullRequest',
			args: [activeSession],
		}]);
	});

	test('the title bar leaves Fix Checks and Open Pull Request to the pull request artifact while artifact integrations apply to the session', () => {
		const fixChecks = MenuRegistry.getMenuItems(MenuId.AgentsChangesPrimaryActionSubMenu).filter(isIMenuItem).find(item => item.command.id === FIX_CI_CHECKS_COMMAND_ID)!;
		const openPullRequest = MenuRegistry.getMenuItems(MenuId.AgentsChangesToolbar).filter(isIMenuItem).find(item => item.command.id === 'workbench.action.agentSessions.openPullRequest')!;
		const visible = (artifactIntegrationsEnabled: boolean) => {
			const context = contextWith({
				[IsSessionsWindowContext.key]: true,
				[ActiveSessionContextKeys.HasPullRequest.key]: true,
				[hasActiveSessionFailedCIChecks.key]: true,
				[activeSessionCIFixRequested.key]: false,
				[SessionArtifactIntegrationsEnabledContext.key]: artifactIntegrationsEnabled,
			});
			return [fixChecks, openPullRequest].map(item => item.when?.evaluate(context) ?? true);
		};

		assert.deepStrictEqual({ disabled: visible(false), enabled: visible(true) }, { disabled: [true, true], enabled: [false, false] });
	});

	suite('Open Changes', () => {
		const workspaceResource = URI.file('/workspace/file.ts');
		const originalSnapshot = URI.parse('readonly-content:/before/file.ts');
		const modifiedSnapshot = URI.parse('readonly-content:/after/file.ts');
		const sessionResource = URI.parse('test-session:/session');
		const otherSessionResource = URI.parse('test-session:/other');

		async function openChanges(sessionArg: URI, visible: readonly ITestSessionWithChat[]): Promise<{ readonly original: string | undefined; readonly modified: string | undefined }[]> {
			const opened: { readonly original: string | undefined; readonly modified: string | undefined }[] = [];
			const activeChat = upcastPartial<IChat>({});
			const activeSession = upcastPartial<ITestSessionWithChat>({ sessionId: 'active', resource: sessionResource, mainChat: constObservable(activeChat), activeChat: constObservable(activeChat) });
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(ILogService, new NullLogService());
			const { mainHost } = stubSessionHosts(instantiationService, disposables);
			instantiationService.stub(IFocusedSessionHostService, upcastPartial<IFocusedSessionHostService>({ getFocusedHost: () => mainHost }));
			instantiationService.stub(ISessionsService, new class extends mock<ISessionsService>() {
				readonly activeSession = constObservable<ITestSessionWithChat | undefined>(activeSession);
				readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
				readonly gridShown = constObservable<readonly (ITestSessionWithChat | undefined)[]>(visible);
				override readonly slotPanes = testGridPanes(this.gridShown);
			});
			stubSessionHostsFromSessionsService(instantiationService);
			instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
				getSession: resource => [activeSession, ...visible].find(session => session.resource.toString() === resource.toString()),
				getSessionForChatResource: () => undefined,
			}));
			instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
				override readonly activeSessionChangesObs = constObservable([{
					uri: workspaceResource,
					originalUri: originalSnapshot,
					modifiedUri: modifiedSnapshot,
					insertions: 1,
					deletions: 1,
				}]);
				override getSessionChanges() {
					return upcastPartial<IChangesSessionObservables>({ changesObs: constObservable([{ uri: workspaceResource, originalUri: URI.parse('readonly-content:/other/before.ts'), modifiedUri: URI.parse('readonly-content:/other/after.ts'), insertions: 1, deletions: 1 }]) });
				}
			});
			instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
				override async openEditor(...args: unknown[]): Promise<undefined> {
					const input = args[0] as {
						readonly original?: { readonly resource?: URI };
						readonly modified?: { readonly resource?: URI };
					};
					opened.push({
						original: input.original?.resource?.toString(),
						modified: input.modified?.resource?.toString(),
					});
					return undefined;
				}
			});

			await instantiationService.invokeFunction(accessor =>
				CommandsRegistry.getCommand('workbench.action.agentSessions.openChanges')!.handler(accessor, sessionArg, 'ref', workspaceResource));
			return opened;
		}

		test('resolves a workspace resource to its snapshot-backed diff', async () => {
			assert.deepStrictEqual(await openChanges(sessionResource, []), [{
				original: originalSnapshot.toString(),
				modified: modifiedSnapshot.toString(),
			}]);
		});

		test('opens the changes of a visible non-active session', async () => {
			const other = upcastPartial<ITestSessionWithChat>({ sessionId: 'other', resource: otherSessionResource, mainChat: constObservable(upcastPartial<IChat>({})) });
			assert.deepStrictEqual(await openChanges(otherSessionResource, [other]), [{
				original: 'readonly-content:/other/before.ts',
				modified: 'readonly-content:/other/after.ts',
			}]);
		});

		test('does nothing for a session that is not shown instead of using the active session', async () => {
			assert.deepStrictEqual(await openChanges(URI.parse('test-session:/gone'), []), []);
		});
	});

	test('Create PR button actions unlock Ship it without drafts or updates', () => {
		const attemptedUnlocks: ChatPetAchievementId[] = [];
		const chatPetService = new class extends mock<IChatPetService>() {
			override unlockAchievement(id: ChatPetAchievementId): boolean {
				attemptedUnlocks.push(id);
				return true;
			}
		}();

		const results = [
			'create-pr',
			'create-pr-auto-merge',
			'create-pr-auto-squash',
			'create-pr-auto-rebase',
			'create-pr-agent-merge',
			'github.copilot.chat.createPullRequestCopilotCLIAgentSession.createPR',
			'workbench.action.agentSessions.runSkill.createPR',
			'create-draft-pr',
			'workbench.action.agentSessions.runSkill.createDraftPR',
			'workbench.action.agentSessions.runSkill.updatePR',
		].map(actionId => unlockChatPetCreatePullRequestAchievement(actionId, chatPetService));

		assert.deepStrictEqual({ results, attemptedUnlocks }, {
			results: [true, true, true, true, true, true, true, false, false, false],
			attemptedUnlocks: Array(7).fill(ChatPetAchievementIds.CreatePullRequest),
		});
	});

	test('waits for the active chat folder before rendering its Changes actions', () => {
		const folder = URI.file('/repo.worktrees/feature');
		const workspace = observableValue<ISessionWorkspace | undefined>('activeChatWorkspace', undefined);
		const chat = upcastPartial<IChat>({ workspace });
		const session = upcastPartial<ITestSessionWithChat>({
			...withCreatedStatus(constObservable(true)),
			isQuickChat: constObservable(false),
			activeChat: constObservable(chat),
		});
		const mounted = (uri: URI) => [upcastPartial<IWorkspaceFolder>({ uri })];

		const pending = isChangesActionsWorkspaceReady(session, session.activeChat.get(), mounted(URI.file('/old-folder')), undefined);
		workspace.set(upcastPartial<ISessionWorkspace>({
			folders: [upcastPartial<ISessionFolder>({ workingDirectory: folder })],
		}), undefined);
		const wrongFolder = isChangesActionsWorkspaceReady(session, session.activeChat.get(), mounted(URI.file('/old-folder')), undefined);
		const ready = isChangesActionsWorkspaceReady(session, session.activeChat.get(), mounted(folder), undefined);
		workspace.set(undefined, undefined);
		const quickChat = isChangesActionsWorkspaceReady({ ...session, isQuickChat: constObservable(true) }, session.activeChat.get(), [], undefined);

		assert.deepStrictEqual({ pending, wrongFolder, ready, quickChat }, {
			pending: false,
			wrongFolder: false,
			ready: true,
			quickChat: true,
		});
	});

	test('desktop header consolidates change stats into the picker while the mobile header keeps its action', () => {
		const items = MenuRegistry.getMenuItems(Menus.SessionsEditorHeaderPrimary)
			.filter(isIMenuItem)
			.filter(item => item.command.id === 'chatEditing.versionsPicker' || item.command.id === 'workbench.changesView.action.viewChanges');
		const picker = items.find(item => item.command.id === 'chatEditing.versionsPicker');
		assert.ok(picker?.when);
		const context = new Context(1, null);
		context.setValue(DesktopLayoutContext.key, true);
		context.setValue(ActiveEditorContext.key, SessionChangesEditor.ID);
		context.setValue(ActiveSessionContextKeys.HasGitRepository.key, false);
		const visibleWhileCatalogueLoads = picker.when.evaluate(context);
		context.setValue(ActiveEditorContext.key, undefined);
		const hiddenWithoutEditor = !picker.when.evaluate(context);
		context.setValue(DesktopChangesEditorTransitionContext.key, true);
		const visibleWhileEditorIsRestored = picker.when.evaluate(context);
		context.setValue(DesktopChangesEditorTransitionContext.key, false);
		context.setValue(ActiveEditorContext.key, 'workbench.editors.textEditor');
		const hiddenForOtherEditor = !picker.when.evaluate(context);
		const mobileHeaderHasDiffStatsAction = MenuRegistry.getMenuItems(MenuId.ChatEditingSessionChangesFileHeaderRightToolbar)
			.filter(isIMenuItem)
			.some(item => item.command.id === 'workbench.changesView.action.viewChanges');

		assert.deepStrictEqual({
			desktopHeader: items.map(item => {
				const when = item.when?.serialize() ?? '';
				return {
					id: item.command.id,
					hasActiveEditorGate: when.includes(ActiveEditorContext.key) && when.includes(SessionChangesEditor.ID),
					hasTransitionGate: when.includes(DesktopChangesEditorTransitionContext.key),
					hasDesktopLayoutGate: when.includes(DesktopLayoutContext.key),
					hasOwnHeaderGate: when.includes(SessionChangesEditorDrawsHeaderContext.key),
				};
			}),
			visibleWhileCatalogueLoads,
			hiddenWithoutEditor,
			visibleWhileEditorIsRestored,
			hiddenForOtherEditor,
			mobileHeaderHasDiffStatsAction,
		}, {
			// The header that the editor part draws, then the one that the Changes editor draws itself where it does not
			desktopHeader: [{
				id: 'chatEditing.versionsPicker',
				hasActiveEditorGate: true,
				hasTransitionGate: true,
				hasDesktopLayoutGate: true,
				hasOwnHeaderGate: false,
			}, {
				id: 'chatEditing.versionsPicker',
				hasActiveEditorGate: false,
				hasTransitionGate: false,
				hasDesktopLayoutGate: false,
				hasOwnHeaderGate: true,
			}],
			visibleWhileCatalogueLoads: true,
			hiddenWithoutEditor: true,
			visibleWhileEditorIsRestored: true,
			hiddenForOtherEditor: true,
			mobileHeaderHasDiffStatsAction: true,
		});
	});

	test('keeps the picker enabled while its next catalogue loads, including after remounting', () => {
		const isEnabled = observableValue('picker.changesetEnabled', true);
		const changeset = upcastPartial<ISessionChangeset>({
			id: 'branch',
			label: 'Branch Changes',
			isEnabled,
			isDefault: constObservable(true),
		});
		const changesets = observableValue<readonly ISessionChangeset[] | undefined>('picker.changesets', [changeset]);
		const loading = observableValue('picker.loading', false);
		const selected = observableValue<ISessionChangeset | undefined>('picker.selected', changeset);
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionChangesetsObs = changesets;
			override readonly activeSessionChangesetsLoadingObs = loading;
			override readonly activeSessionChangesetObs = selected;
			override readonly activeSessionRepositoriesObs = constObservable([]);
			override readonly activeSessionRepositoryObs = constObservable(undefined);
			override readonly activeSessionResourceObs = constObservable(URI.parse('test-session:/session'));
		}();
		const contextKeyService = new MockContextKeyService();
		const action = new MenuItemAction({ id: 'test.versionsPicker', title: 'Versions' }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { }());
		const actionWidgetService = new class extends mock<IActionWidgetService>() { }();
		const telemetryService = new class extends mock<ITelemetryService>() { }();
		const labelObs = derivedObservableWithCache<{ label: string; isNonDefault: boolean } | undefined>(disposables, (reader, lastValue) => {
			const changeset = selected.read(reader);
			if (!changeset && loading.read(reader)) {
				return lastValue;
			}
			return changeset ? { label: changeset.label, isNonDefault: false } : undefined;
		});
		const renderPicker = () => {
			const container = document.createElement('div');
			disposables.add(new ChangesPickerActionItem(action, undefined, labelObs, undefined, actionWidgetService, new MockKeybindingService(), contextKeyService, changesViewService, telemetryService, new NoChangesEditorScope(), new TestNotificationService())).render(container);
			return container;
		};
		const snapshot = (container: HTMLElement) => ({
			label: container.querySelector('.action-label')?.textContent,
			disabled: container.classList.contains('disabled'),
			ariaDisabled: container.querySelector('.action-label')?.getAttribute('aria-disabled'),
		});

		const first = renderPicker();
		const before = snapshot(first);
		loading.set(true, undefined);
		isEnabled.set(false, undefined);
		selected.set(undefined, undefined);
		const pending = snapshot(first);
		const remounted = snapshot(renderPicker());
		changesets.set([], undefined);
		loading.set(false, undefined);
		const empty = snapshot(first);

		assert.deepStrictEqual({ before, pending, remounted, empty }, {
			before: { label: 'Branch Changes', disabled: false, ariaDisabled: 'false' },
			pending: { label: 'Branch Changes', disabled: false, ariaDisabled: 'false' },
			remounted: { label: 'Branch Changes', disabled: false, ariaDisabled: 'false' },
			empty: { label: 'Versions', disabled: true, ariaDisabled: 'true' },
		});
	});

	test('marks the picker label when the selected changeset is not the default', () => {
		const createChangeset = (id: string, label: string, isDefault: IObservable<boolean>) => upcastPartial<ISessionChangeset>({
			id,
			label,
			isEnabled: constObservable(true),
			isDefault,
		});
		const sessionIsDefault = observableValue('picker.sessionIsDefault', true);
		const branchIsDefault = observableValue('picker.branchIsDefault', false);
		const sessionChangeset = createChangeset('session', 'Session Changes', sessionIsDefault);
		const branchChangeset = createChangeset('branch', 'Branch Changes', branchIsDefault);
		const matchingLabelChangeset = createChangeset('matching-label', 'Session Changes', constObservable(false));
		const changesets = observableValue<readonly ISessionChangeset[] | undefined>('picker.changesets', [sessionChangeset, branchChangeset]);
		const loading = observableValue('picker.loading', false);
		const selected = observableValue<ISessionChangeset | undefined>('picker.selected', sessionChangeset);
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionChangesetsObs = changesets;
			override readonly activeSessionChangesetsLoadingObs = loading;
			override readonly activeSessionChangesetObs = selected;
			override readonly activeSessionRepositoriesObs = constObservable([]);
			override readonly activeSessionRepositoryObs = constObservable(undefined);
			override readonly activeSessionBaseBranchRefObs = constObservable(undefined);
			override readonly activeSessionResourceObs = constObservable(URI.parse('test-session:/session'));
		}();
		const contextKeyService = new MockContextKeyService();
		const action = new MenuItemAction({ id: 'test.versionsPicker', title: 'Versions' }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { }());
		const container = document.createElement('div');
		disposables.add(new ChangesPickerActionItem(action, undefined, undefined, undefined, new class extends mock<IActionWidgetService>() { }(), new MockKeybindingService(), contextKeyService, changesViewService, new class extends mock<ITelemetryService>() { }(), new NoChangesEditorScope(), new TestNotificationService())).render(container);
		const snapshot = () => {
			const label = container.querySelector('.changes-picker-label');
			return {
				label: label?.textContent,
				nonDefault: label?.classList.contains('non-default'),
				ariaLabel: container.querySelector<HTMLElement>('.action-label')?.ariaLabel,
			};
		};

		const defaultSelected = snapshot();
		selected.set(branchChangeset, undefined);
		const nonDefaultSelected = snapshot();
		transaction(tx => {
			sessionIsDefault.set(false, tx);
			branchIsDefault.set(true, tx);
		});
		const changedDefault = snapshot();
		transaction(tx => {
			sessionIsDefault.set(true, tx);
			branchIsDefault.set(false, tx);
		});
		changesets.set([sessionChangeset, branchChangeset, matchingLabelChangeset], undefined);
		selected.set(matchingLabelChangeset, undefined);
		const matchingLabelSelected = snapshot();
		selected.set(branchChangeset, undefined);
		transaction(tx => {
			loading.set(true, tx);
			selected.set(undefined, tx);
		});
		const loadingCatalogue = snapshot();
		transaction(tx => {
			changesets.set([branchChangeset], tx);
			loading.set(false, tx);
			selected.set(branchChangeset, tx);
		});
		const onlyEnabledFallback = snapshot();

		assert.deepStrictEqual({ defaultSelected, nonDefaultSelected, changedDefault, matchingLabelSelected, loadingCatalogue, onlyEnabledFallback }, {
			defaultSelected: { label: 'Session Changes', nonDefault: false, ariaLabel: 'Session Changes' },
			nonDefaultSelected: { label: 'Branch Changes', nonDefault: true, ariaLabel: 'Branch Changes' },
			changedDefault: { label: 'Branch Changes', nonDefault: false, ariaLabel: 'Branch Changes' },
			matchingLabelSelected: { label: 'Session Changes', nonDefault: true, ariaLabel: 'Session Changes' },
			loadingCatalogue: { label: 'Branch Changes', nonDefault: true, ariaLabel: 'Branch Changes' },
			onlyEnabledFallback: { label: 'Branch Changes', nonDefault: false, ariaLabel: 'Branch Changes' },
		});
	});

	test('uses the branch description in the picker tooltip while preserving its accessible label', () => {
		const createChangeset = (id: string, label: string, description?: string) => upcastPartial<ISessionChangeset>({
			id,
			label,
			description,
			isEnabled: constObservable(true),
			isDefault: constObservable(true),
		});
		const branch = createChangeset('branch', 'Branch', 'feature -> main');
		const updatedBranch = createChangeset('branch', 'Branch', 'feature -> release');
		const withoutDescription = createChangeset('branch', 'Branch');
		const emptyDescription = createChangeset('branch', 'Branch', '');
		const session = createChangeset('session', 'Session', 'Session description');
		const selected = observableValue<ISessionChangeset | undefined>('picker.selected', branch);
		const loading = observableValue('picker.loading', false);
		const baseBranch = observableValue<string | undefined>('picker.baseBranch', 'origin/main');
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionChangesetsObs = constObservable([branch]);
			override readonly activeSessionChangesetsLoadingObs = loading;
			override readonly activeSessionChangesetObs = selected;
			override readonly activeSessionRepositoriesObs = constObservable([]);
			override readonly activeSessionRepositoryObs = constObservable(undefined);
			override readonly activeSessionBaseBranchRefObs = baseBranch;
			override readonly activeSessionResourceObs = constObservable(URI.parse('test-session:/session'));
		}();
		const contextKeyService = new MockContextKeyService();
		const action = new MenuItemAction({ id: 'test.versionsPicker', title: 'Versions' }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { }());
		const container = document.createElement('div');
		const picker = disposables.add(new class extends ChangesPickerActionItem {
			override getTooltip(): string {
				return super.getTooltip();
			}
		}(action, undefined, undefined, undefined, new class extends mock<IActionWidgetService>() { }(), new MockKeybindingService(), contextKeyService, changesViewService, new class extends mock<ITelemetryService>() { }(), new NoChangesEditorScope(), new TestNotificationService()));
		picker.render(container);
		const snapshot = () => ({
			label: container.querySelector('.changes-picker-label')?.textContent,
			tooltip: picker.getTooltip(),
			ariaLabel: container.querySelector<HTMLElement>('.action-label')?.ariaLabel,
		});

		const initial = snapshot();
		baseBranch.set('origin/release/1.108', undefined);
		const baseChanged = snapshot();
		transaction(tx => {
			baseBranch.set('origin/release', tx);
			selected.set(updatedBranch, tx);
		});
		const updated = snapshot();
		transaction(tx => {
			loading.set(true, tx);
			selected.set(undefined, tx);
		});
		const loadingCatalogue = snapshot();
		transaction(tx => {
			loading.set(false, tx);
			baseBranch.set('origin/main', tx);
			selected.set(withoutDescription, tx);
		});
		const missing = snapshot();
		transaction(tx => {
			baseBranch.set(undefined, tx);
			selected.set(branch, tx);
		});
		const noBase = snapshot();
		selected.set(emptyDescription, undefined);
		const empty = snapshot();
		transaction(tx => {
			baseBranch.set('origin/main', tx);
			selected.set(session, tx);
		});
		const otherChangeset = snapshot();
		selected.set(undefined, undefined);
		const noChangeset = snapshot();

		assert.deepStrictEqual({ initial, baseChanged, updated, loadingCatalogue, missing, noBase, empty, otherChangeset, noChangeset }, {
			initial: { label: 'Branch → origin/main', tooltip: 'feature -> main', ariaLabel: 'Branch → origin/main: feature -> main' },
			baseChanged: { label: 'Branch → origin/release/1.108', tooltip: 'feature -> main', ariaLabel: 'Branch → origin/release/1.108: feature -> main' },
			updated: { label: 'Branch → origin/release', tooltip: 'feature -> release', ariaLabel: 'Branch → origin/release: feature -> release' },
			loadingCatalogue: { label: 'Branch', tooltip: 'feature -> release', ariaLabel: 'Branch: feature -> release' },
			missing: { label: 'Branch → origin/main', tooltip: 'Branch → origin/main', ariaLabel: 'Branch → origin/main' },
			noBase: { label: 'Branch', tooltip: 'feature -> main', ariaLabel: 'Branch: feature -> main' },
			empty: { label: 'Branch', tooltip: 'Branch', ariaLabel: 'Branch' },
			otherChangeset: { label: 'Session', tooltip: 'Session', ariaLabel: 'Session' },
			noChangeset: { label: 'Versions', tooltip: 'Versions', ariaLabel: 'Versions' },
		});
	});

	/** Renders the picker of Branch and Session changes, Branch compared against `refs/remotes/origin/feature`, recording the lists it shows and the errors it reports. */
	function renderBaseBranchPicker(baseBranchSelection: IObservable<ISessionChangesetBaseBranchSelection | undefined>) {
		const branch = upcastPartial<ISessionChangeset>({ id: 'branch', label: 'Branch', isEnabled: constObservable(true), isDefault: constObservable(true), baseBranchSelection });
		const session = upcastPartial<ISessionChangeset>({ id: 'session', label: 'Session', isEnabled: constObservable(true), isDefault: constObservable(false) });
		const selected = observableValue<ISessionChangeset | undefined>('picker.selected', branch);
		const baseBranchRef = observableValue<string | undefined>('picker.baseBranchRef', 'refs/remotes/origin/feature');
		const loading = observableValue('picker.loading', false);
		const resource = observableValue('picker.resource', URI.parse('test-session:/session'));
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionChangesetsObs = constObservable([branch, session]);
			override readonly activeSessionChangesetsLoadingObs = loading;
			override readonly activeSessionChangesetObs = selected;
			override readonly activeSessionBaseBranchRefObs = baseBranchRef;
			override readonly activeSessionResourceObs = resource;
			override readonly activeSessionRepositoriesObs = constObservable([]);
			override readonly activeSessionRepositoryObs = constObservable(undefined);
		}();
		const lists: (readonly IActionListItem<unknown>[])[] = [];
		const updates: (IActionListUpdateOptions | undefined)[] = [];
		let visible: IActionListDelegate<unknown> | undefined;
		const actionWidgetService = new class extends mock<IActionWidgetService>() {
			override show(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<unknown>[], delegate: IActionListDelegate<unknown>): void {
				lists.push(items);
				visible = delegate;
			}
			override updateItems(items: readonly IActionListItem<unknown>[], _focusItemId?: string, options?: IActionListUpdateOptions): void {
				lists.push(items);
				updates.push(options);
			}
			override hide(): void {
				const hidden = visible;
				visible = undefined;
				hidden?.onHide();
			}
		}();
		const errors: string[] = [];
		const notificationService = new class extends TestNotificationService {
			override error(error: NotificationMessage): INotificationHandle {
				errors.push(error instanceof Error ? error.message : String(error));
				return super.error(error);
			}
		}();
		const contextKeyService = new MockContextKeyService();
		const action = new MenuItemAction({ id: 'test.versionsPicker', title: 'Versions' }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { }());
		const container = document.createElement('div');
		const picker = disposables.add(new ChangesPickerActionItem(action, undefined, undefined, undefined, actionWidgetService, new MockKeybindingService(), contextKeyService, changesViewService, new class extends mock<ITelemetryService>() { }(), new NoChangesEditorScope(), notificationService));
		picker.render(container);
		return { picker, container, lists, updates, selected, baseBranchRef, loading, resource, session, errors };
	}

	/** The submenus of the rows of `items` by row: group labels as `[label]`, the checked row marked ✓ and disabled rows marked so. */
	function listSubmenus(items: readonly IActionListItem<unknown>[]): Record<string, string[]> {
		const describe = (actions: readonly IAction[]): string[] => actions.flatMap(action => action instanceof SubmenuAction
			? [...(action.label ? [`[${action.label}]`] : []), ...describe(action.actions)]
			: [`${action.label}${action.checked ? ' ✓' : ''}${action.enabled ? '' : ' (disabled)'}`]);
		return Object.fromEntries(items.flatMap(item => item.submenuActions ? [[item.label ?? '', describe(item.submenuActions)]] : []));
	}

	/** Runs the action labeled `label` in the submenu of the Branch row of `items`. */
	async function runBranchSubmenuAction(items: readonly IActionListItem<unknown>[], label: string): Promise<void> {
		const actions = items.find(item => item.label === 'Branch')?.submenuActions?.flatMap(action => action instanceof SubmenuAction ? action.actions : [action]);
		await actions?.find(action => action.label === label)?.run();
	}

	test('the label names the base branch without a pen, and only the Branch row offers its base branches in a submenu while its base can change', () => {
		const selection = upcastPartial<ISessionChangesetBaseBranchSelection>({ getCandidates: () => new DeferredPromise<ISessionChangesetBaseBranchCandidates>().p });
		const selectionObs = observableValue<ISessionChangesetBaseBranchSelection | undefined>('picker.baseBranchSelection', selection);
		const { picker, container, lists, selected, baseBranchRef, session } = renderBaseBranchPicker(selectionObs);
		const open = () => {
			picker.show();
			picker.hide();
			return listSubmenus(lists.at(-1)!);
		};

		const label = { text: container.querySelector('.action-label')?.textContent, children: [...container.querySelector('.action-label')?.children ?? []].map(child => child.className) };
		const branchSelected = open();
		selected.set(session, undefined);
		const sessionSelected = open();
		baseBranchRef.set(undefined, undefined);
		const withoutBase = open();
		baseBranchRef.set('refs/remotes/origin/feature', undefined);
		selectionObs.set(undefined, undefined);
		const withoutSelection = open();

		assert.deepStrictEqual({ label, branchSelected, sessionSelected, withoutBase, withoutSelection }, {
			label: { text: 'Branch → origin/feature', children: ['changes-picker-label', 'codicon codicon-chevron-down-compact'] },
			branchSelected: { Branch: ['Loading branches… (disabled)'] },
			sessionSelected: { Branch: ['Loading branches… (disabled)'] },
			withoutBase: {},
			withoutSelection: {},
		});
	});

	test('a Change Base Branch pen on the Branch row opens its submenu, which focuses its filter, and the row offers neither while the catalogue loads', () => {
		const selection = upcastPartial<ISessionChangesetBaseBranchSelection>({ getCandidates: () => new DeferredPromise<ISessionChangesetBaseBranchCandidates>().p });
		const { picker, lists, loading } = renderBaseBranchPicker(constObservable(selection));
		const open = () => {
			picker.show();
			picker.hide();
			const branch = lists.at(-1)!.find(item => item.label === 'Branch');
			return { submenuButton: branch?.submenuButton, focusFilterOnOpen: branch?.submenuOptions?.focusFilterOnOpen, hasSubmenu: !!branch?.submenuActions };
		};

		const loaded = open();
		loading.set(true, undefined);
		const catalogueLoading = open();

		assert.deepStrictEqual({ loaded, catalogueLoading }, {
			loaded: { submenuButton: { icon: Codicon.editCompact, label: 'Change Base Branch...' }, focusFilterOnOpen: true, hasSubmenu: true },
			catalogueLoading: { submenuButton: undefined, focusFilterOnOpen: undefined, hasSubmenu: false },
		});
	});

	test('the Branch submenu shows a loading row, then the branches grouped as they load, with the current base checked', async () => {
		const candidates = new DeferredPromise<ISessionChangesetBaseBranchCandidates>();
		const selection: ISessionChangesetBaseBranchSelection = {
			getCandidates: () => candidates.p,
			setBaseBranch: async () => { },
		};
		const { picker, lists, updates } = renderBaseBranchPicker(constObservable(selection));

		picker.show();
		candidates.complete({ refs: ['refs/remotes/origin/main', 'refs/remotes/origin/feature', 'refs/remotes/origin/release'], defaultRef: 'refs/remotes/origin/main' });
		await timeout(0);

		assert.deepStrictEqual({ lists: lists.map(listSubmenus), updates }, {
			lists: [
				{ Branch: ['Loading branches… (disabled)'] },
				{ Branch: ['[Current Base]', 'origin/feature ✓', '[Default Branch]', 'origin/main', '[Branches]', 'origin/release'] },
			],
			updates: [{ preserveHover: true, preserveScrollPosition: true }],
		});
	});

	test('a branch of the Branch submenu changes the base to its full ref, unless it is the current base or Branch carries another selection by then', async () => {
		const sets: string[] = [];
		const selection: ISessionChangesetBaseBranchSelection = {
			getCandidates: async () => ({ refs: ['refs/remotes/origin/main', 'refs/remotes/origin/feature', 'refs/remotes/origin/release'], defaultRef: 'refs/remotes/origin/main' }),
			setBaseBranch: async ref => { sets.push(ref); },
		};
		const selectionObs = observableValue<ISessionChangesetBaseBranchSelection | undefined>('picker.baseBranchSelection', selection);
		const { picker, lists } = renderBaseBranchPicker(selectionObs);

		picker.show();
		await timeout(0);
		const items = lists.at(-1)!;
		await runBranchSubmenuAction(items, 'origin/release');
		await runBranchSubmenuAction(items, 'origin/feature');
		const picked = [...sets];
		// Another session, whose Branch changeset has a selection of its own, becomes active.
		selectionObs.set(upcastPartial<ISessionChangesetBaseBranchSelection>({ getCandidates: () => new DeferredPromise<ISessionChangesetBaseBranchCandidates>().p }), undefined);
		await runBranchSubmenuAction(items, 'origin/main');

		assert.deepStrictEqual({ picked, sets }, {
			picked: ['refs/remotes/origin/release'],
			sets: ['refs/remotes/origin/release'],
		});
	});

	test('a pick from an open Branch submenu changes no base while the catalogue loads, or once the list shows another session', async () => {
		const sets: string[] = [];
		const selection: ISessionChangesetBaseBranchSelection = {
			getCandidates: async () => ({ refs: ['refs/remotes/origin/main', 'refs/remotes/origin/feature', 'refs/remotes/origin/release'], defaultRef: 'refs/remotes/origin/main' }),
			setBaseBranch: async ref => { sets.push(ref); },
		};
		const { picker, lists, loading, resource } = renderBaseBranchPicker(constObservable(selection));

		picker.show();
		await timeout(0);
		const items = lists.at(-1)!;
		// Another session is shown, and its catalogue loads while the previous one's changesets, and selection, are still listed.
		loading.set(true, undefined);
		await runBranchSubmenuAction(items, 'origin/release');
		loading.set(false, undefined);
		resource.set(URI.parse('test-session:/other'), undefined);
		await runBranchSubmenuAction(items, 'origin/main');

		assert.deepStrictEqual(sets, []);
	});

	test('the Branch row drops the branches that load for a selection it no longer carries, and loads those of the new one', async () => {
		const candidates = new DeferredPromise<ISessionChangesetBaseBranchCandidates>();
		const sets: string[] = [];
		const selectionObs = observableValue<ISessionChangesetBaseBranchSelection | undefined>('picker.baseBranchSelection', {
			getCandidates: () => candidates.p,
			setBaseBranch: async ref => { sets.push(ref); },
		});
		const { picker, lists } = renderBaseBranchPicker(selectionObs);

		picker.show();
		// Another session, whose Branch changeset has a selection of its own, becomes active while the branches load.
		selectionObs.set({
			getCandidates: () => new DeferredPromise<ISessionChangesetBaseBranchCandidates>().p,
			setBaseBranch: async ref => { sets.push(`other session: ${ref}`); },
		}, undefined);
		candidates.complete({ refs: ['refs/remotes/origin/main', 'refs/remotes/origin/feature'], defaultRef: 'refs/remotes/origin/main' });
		await timeout(0);
		await runBranchSubmenuAction(lists.at(-1)!, 'origin/main');

		assert.deepStrictEqual({ lists: lists.map(listSubmenus), sets }, {
			lists: [{ Branch: ['Loading branches… (disabled)'] }, { Branch: ['Loading branches… (disabled)'] }],
			sets: [],
		});
	});

	test('the Branch submenu lists a local branch beside its remote twin and a base that is no candidate by their labels, and records the full ref picked', async () => {
		const sets: string[] = [];
		const selection: ISessionChangesetBaseBranchSelection = {
			getCandidates: async () => ({ refs: ['refs/remotes/origin/main', 'refs/heads/main'], defaultRef: 'refs/remotes/origin/main' }),
			setBaseBranch: async ref => { sets.push(ref); },
		};
		const { picker, lists } = renderBaseBranchPicker(constObservable(selection));

		picker.show();
		await timeout(0);
		await runBranchSubmenuAction(lists.at(-1)!, 'main');

		assert.deepStrictEqual({ submenus: listSubmenus(lists.at(-1)!), sets }, {
			submenus: { Branch: ['[Current Base]', 'origin/feature ✓', '[Default Branch]', 'origin/main', '[Branches]', 'main'] },
			sets: ['refs/heads/main'],
		});
	});

	test('the Branch row drops its submenu and the error is reported when its branches fail to load', async () => {
		const selection: ISessionChangesetBaseBranchSelection = {
			getCandidates: async () => { throw new Error('Git failed'); },
			setBaseBranch: async () => { },
		};
		const { picker, lists, errors } = renderBaseBranchPicker(constObservable(selection));

		picker.show();
		await timeout(0);

		assert.deepStrictEqual({ lists: lists.map(listSubmenus), errors }, {
			lists: [{ Branch: ['Loading branches… (disabled)'] }, {}],
			errors: ['Git failed'],
		});
	});

	test('an open list of changesets loads the Branch changeset while another is selected, and gives the Branch row its submenu once its base can change', async () => {
		const candidates = new DeferredPromise<ISessionChangesetBaseBranchCandidates>();
		const selection: ISessionChangesetBaseBranchSelection = {
			getCandidates: () => candidates.p,
			setBaseBranch: async () => { },
		};
		const selectionObs = observableValue<ISessionChangesetBaseBranchSelection | undefined>('picker.baseBranchSelection', undefined);
		const { picker, lists, selected, session } = renderBaseBranchPicker(selectionObs);
		selected.set(session, undefined);

		picker.show();
		// The Branch changeset's state, which no one else loads, arrives while the list is open.
		selectionObs.set(selection, undefined);
		candidates.complete({ refs: ['refs/remotes/origin/main', 'refs/remotes/origin/feature'], defaultRef: 'refs/remotes/origin/main' });
		await timeout(0);

		assert.deepStrictEqual(lists.map(listSubmenus), [
			{},
			{ Branch: ['Loading branches… (disabled)'] },
			{ Branch: ['[Current Base]', 'origin/feature ✓', '[Default Branch]', 'origin/main'] },
		]);
	});

	test('closing the list of changesets stops loading the branches of the Branch submenu', async () => {
		const candidates = new DeferredPromise<ISessionChangesetBaseBranchCandidates>();
		let token: CancellationToken | undefined;
		const selection: ISessionChangesetBaseBranchSelection = {
			getCandidates: requestToken => {
				token = requestToken;
				return candidates.p;
			},
			setBaseBranch: async () => { },
		};
		const { picker, lists } = renderBaseBranchPicker(constObservable(selection));

		picker.show();
		const cancelledWhileOpen = token?.isCancellationRequested;
		picker.hide();
		candidates.complete({ refs: ['refs/remotes/origin/main'], defaultRef: 'refs/remotes/origin/main' });
		await timeout(0);

		assert.deepStrictEqual({ cancelledWhileOpen, cancelled: token?.isCancellationRequested, lists: lists.map(listSubmenus) }, {
			cancelledWhileOpen: false,
			cancelled: true,
			lists: [{ Branch: ['Loading branches… (disabled)'] }],
		});
	});

	test('renders the changes summary with the shared stats widget and updates it in place', async () => {
		const changeset = upcastPartial<ISessionChangeset>({
			id: 'branch',
			label: 'Branch',
			description: 'feature -> main',
			isEnabled: constObservable(true),
			isDefault: constObservable(true),
		});
		const summary = observableValue<ISessionChangesSummary | undefined>('picker.summary', { files: 2, additions: 5, deletions: 1 });
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionChangesetsObs = constObservable([changeset]);
			override readonly activeSessionChangesetsLoadingObs = constObservable(false);
			override readonly activeSessionChangesetObs = constObservable(changeset);
			override readonly activeSessionRepositoriesObs = constObservable([]);
			override readonly activeSessionRepositoryObs = constObservable(undefined);
			override readonly activeSessionBaseBranchRefObs = constObservable(undefined);
			override readonly activeSessionChangesSummaryObs = summary;
			override readonly activeSessionResourceObs = constObservable(URI.parse('test-session:/session'));
		}();
		const contextKeyService = new MockContextKeyService();
		const action = new MenuItemAction({ id: 'test.versionsPicker', title: 'Versions' }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { }());
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAccessibilityService, { isMotionReduced: () => true });
		instantiationService.stub(IChangesViewService, changesViewService);
		const pickerSummary = disposables.add(instantiationService.createInstance(ChangesPickerSummary, changesViewService.activeSessionChangesSummaryObs));
		const container = document.createElement('div');
		disposables.add(new ChangesPickerActionItem(action, pickerSummary, undefined, undefined, new class extends mock<IActionWidgetService>() { }(), new MockKeybindingService(), contextKeyService, changesViewService, new class extends mock<ITelemetryService>() { }(), new NoChangesEditorScope(), new TestNotificationService())).render(container);

		const summaryElement = container.querySelector<HTMLElement>('.changes-picker-summary');
		const snapshot = () => ({
			label: container.querySelector('.changes-picker-label')?.textContent,
			ariaLabel: container.querySelector('.action-label')?.getAttribute('aria-label'),
			summaryVisible: summaryElement?.style.display !== 'none',
			summary: [...summaryElement?.children ?? []].map(child => child.textContent),
			summaryTags: [...summaryElement?.children ?? []].map(child => child.tagName),
			sameSummaryElement: container.querySelector('.changes-picker-summary') === summaryElement,
		});

		const initial = snapshot();
		summary.set({ files: 1, additions: 7, deletions: 3 }, undefined);
		await timeout(0);
		const updated = snapshot();
		summary.set(undefined, undefined);
		await timeout(0);
		const empty = snapshot();

		assert.deepStrictEqual({ initial, updated, empty }, {
			initial: { label: 'Branch', ariaLabel: 'Branch: feature -> main, 2 files, 5 additions, 1 deletions', summaryVisible: true, summary: ['2 Files', '+5', '-1'], summaryTags: ['SPAN', 'SPAN', 'SPAN'], sameSummaryElement: true },
			updated: { label: 'Branch', ariaLabel: 'Branch: feature -> main, 1 file, 7 additions, 3 deletions', summaryVisible: true, summary: ['1 File', '+7', '-3'], summaryTags: ['SPAN', 'SPAN', 'SPAN'], sameSummaryElement: true },
			empty: { label: 'Branch', ariaLabel: 'Branch: feature -> main', summaryVisible: false, summary: ['', '', ''], summaryTags: ['SPAN', 'SPAN', 'SPAN'], sameSummaryElement: true },
		});
	});

	test('shows the data of an explicit session scope and selects changesets in that session', async () => {
		const createChangeset = (id: string, label: string) => upcastPartial<ISessionChangeset>({ id, label, isEnabled: constObservable(true), isDefault: constObservable(true) });
		const activeChangeset = createChangeset('active', 'Active Changes');
		const otherChangeset = createChangeset('other', 'Other Changes');
		const otherSession = upcastPartial<ITestSessionWithChat>({});
		const otherResource = URI.parse('test-session:/other');
		const selections: [string | undefined, ITestSessionWithChat | undefined][] = [];
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionChangesetsObs = constObservable([activeChangeset]);
			override readonly activeSessionChangesetsLoadingObs = constObservable(false);
			override readonly activeSessionChangesetObs = constObservable(activeChangeset);
			override readonly activeSessionRepositoriesObs = constObservable([]);
			override readonly activeSessionRepositoryObs = constObservable(undefined);
			override readonly activeSessionChangesSummaryObs = constObservable<ISessionChangesSummary | undefined>({ files: 1, additions: 1, deletions: 1 });
			override readonly activeSessionResourceObs = constObservable(URI.parse('test-session:/active'));
			override setChangesetId(id: string | undefined, session?: ITestSessionWithChat): void { selections.push([id, session]); }
		}();
		const scope: IChangesSessionScope = {
			session: constObservable(otherSession),
			chat: constObservable(undefined),
			isMainWindow: false,
			changes: upcastPartial<IChangesSessionObservables>({
				changesetsObs: constObservable([otherChangeset]),
				changesetsLoadingObs: constObservable(false),
				changesetObs: constObservable(otherChangeset),
				repositoriesObs: constObservable([]),
				repositoryObs: constObservable(undefined),
				changesSummaryObs: constObservable<ISessionChangesSummary | undefined>({ files: 4, additions: 9, deletions: 2 }),
				resourceObs: constObservable(otherResource),
			}),
		};
		const contextKeyService = new MockContextKeyService();
		const action = new MenuItemAction({ id: 'test.versionsPicker', title: 'Versions' }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { }());
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAccessibilityService, { isMotionReduced: () => true });
		instantiationService.stub(IChangesViewService, changesViewService);
		const pickerSummary = disposables.add(instantiationService.createInstance(ChangesPickerSummary, scope.changes.changesSummaryObs));
		const container = document.createElement('div');
		let items: readonly IActionWidgetDropdownAction[] = [];
		const actionWidgetService = new class extends mock<IActionWidgetService>() {
			override show(_user: string, _supportsPreview: boolean, listItems: readonly IActionListItem<unknown>[]): void {
				items = listItems.flatMap(item => item.item ? [item.item as IActionWidgetDropdownAction] : []);
			}
			override hide(): void { }
		}();
		const picker = disposables.add(new ChangesPickerActionItem(action, pickerSummary, undefined, scope, actionWidgetService, new MockKeybindingService(), contextKeyService, changesViewService, new class extends mock<ITelemetryService>() { override publicLog2(): void { } }(), new NoChangesEditorScope(), new TestNotificationService()));
		picker.render(container);
		picker.show();
		await items[0].run();
		await timeout(0);

		assert.deepStrictEqual({
			label: container.querySelector('.changes-picker-label')?.textContent,
			summary: [...container.querySelector('.changes-picker-summary')?.children ?? []].map(child => child.textContent),
			items: items.map(item => item.label),
			selections,
		}, {
			label: 'Other Changes',
			summary: ['4 Files', '+9', '-2'],
			items: ['Other Changes'],
			selections: [['other', otherSession]],
		});
	});

	test('re-created pickers take over the shared summary so its counters keep animating', () => {
		const changeset = upcastPartial<ISessionChangeset>({
			id: 'branch',
			label: 'Branch Changes',
			isEnabled: constObservable(true),
			isDefault: constObservable(true),
		});
		const changesViewService = new class extends mock<IChangesViewService>() {
			override readonly activeSessionChangesetsObs = constObservable([changeset]);
			override readonly activeSessionChangesetsLoadingObs = constObservable(false);
			override readonly activeSessionChangesetObs = constObservable(changeset);
			override readonly activeSessionRepositoriesObs = constObservable([]);
			override readonly activeSessionRepositoryObs = constObservable(undefined);
			override readonly activeSessionBaseBranchRefObs = constObservable(undefined);
			override readonly activeSessionChangesSummaryObs = constObservable<ISessionChangesSummary | undefined>({ files: 2, additions: 5, deletions: 1 });
			override readonly activeSessionResourceObs = constObservable(URI.parse('test-session:/session'));
		}();
		const contextKeyService = new MockContextKeyService();
		const action = new MenuItemAction({ id: 'test.versionsPicker', title: 'Versions' }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { }());
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAccessibilityService, { isMotionReduced: () => true });
		instantiationService.stub(IChangesViewService, changesViewService);
		const pickerSummary = disposables.add(instantiationService.createInstance(ChangesPickerSummary, changesViewService.activeSessionChangesSummaryObs));
		const renderPicker = () => {
			const container = document.createElement('div');
			const picker = new ChangesPickerActionItem(action, pickerSummary, undefined, undefined, new class extends mock<IActionWidgetService>() { }(), new MockKeybindingService(), contextKeyService, changesViewService, new class extends mock<ITelemetryService>() { }(), new NoChangesEditorScope(), new TestNotificationService());
			picker.render(container);
			return { picker, summary: container.querySelector<HTMLElement>('.changes-picker-summary') };
		};

		const first = renderPicker();
		first.picker.dispose();
		const recreated = renderPicker();
		const concurrent = renderPicker();

		assert.deepStrictEqual({
			recreatedTakesOver: recreated.summary === first.summary,
			concurrentGetsOwn: !!concurrent.summary && concurrent.summary !== recreated.summary,
			concurrentSummary: [...concurrent.summary?.children ?? []].map(child => child.textContent),
		}, {
			recreatedTakesOver: true,
			concurrentGetsOwn: true,
			concurrentSummary: ['2 Files', '+5', '-1'],
		});

		recreated.picker.dispose();
		concurrent.picker.dispose();
	});

	test('collapse all diffs is contributed to the More Actions menu of the Changes editor header', () => {
		const item = MenuRegistry.getMenuItems(Menus.SessionsEditorHeaderSecondary)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'workbench.action.agentSessions.collapseAllDiffs');

		assert.ok(item, 'expected collapse all diffs action in the More Actions menu of the Changes editor header');
		const when = item.when?.serialize() ?? '';
		assert.deepStrictEqual({
			group: item.group,
			order: item.order,
			icon: ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : undefined,
			hasSessionsWindowGate: when.includes(IsSessionsWindowContext.key),
			hasActiveEditorGate: when.includes(ActiveEditorContext.key) && when.includes(SessionChangesEditor.ID),
			hasDesktopLayoutGate: when.includes(DesktopLayoutContext.key),
			hasEditorAreaVisibleGate: when.includes(MainEditorAreaVisibleContext.key),
		}, {
			group: 'secondary/1_diff',
			order: 10,
			icon: Codicon.collapseAll.id,
			hasSessionsWindowGate: true,
			hasActiveEditorGate: true,
			hasDesktopLayoutGate: true,
			hasEditorAreaVisibleGate: true,
		});
	});

	test('Changes editor header shows Run Code Review and the More Actions menu of its diff actions, no files view or Toggle Files where its host enables the list, and its tab row none of them', () => {
		const menuService = disposables.add(new MenuService(NullCommandService, new MockKeybindingService(), disposables.add(new TestStorageService())));
		const getLabels = (menuId: MenuId, contextKeyService: ContextKeyService) => menuService.getMenuActions(menuId, contextKeyService)
			.map(([group, actions]) => [group, actions.map(action => action.label)] as const);
		const render = (fileListAvailable: boolean) => {
			const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
			for (const [key, value] of Object.entries({
				[IsSessionsWindowContext.key]: true,
				[ActiveEditorContext.key]: SessionChangesEditor.ID,
				[DesktopLayoutContext.key]: true,
				[IsAuxiliaryWindowContext.key]: false,
				[IsTopRightEditorGroupContext.key]: true,
				[MainEditorAreaVisibleContext.key]: true,
				[AuxiliaryBarVisibleContext.key]: true,
				[SessionIsCreatedContext.key]: true,
				[SessionHasChangesContext.key]: true,
				[SessionWorkspaceIsVirtualContext.key]: false,
				[MultiDiffEditorFileListAvailableContext.key]: fileListAvailable,
			})) {
				contextKeyService.createKey(key, value);
			}
			// The header renders the groups of its secondary menu that start with `secondary/` in its More Actions menu, then
			// its layout menu behind a separator.
			const secondary = getLabels(Menus.SessionsEditorHeaderSecondary, contextKeyService);
			const layout = getLabels(Menus.SessionsEditorHeaderLayout, contextKeyService).flatMap(([, labels]) => labels);
			return {
				headerRow: [
					...secondary.filter(([group]) => !group.startsWith('secondary/')).flatMap(([, labels]) => labels),
					'More Actions',
					...(layout.length ? ['|', ...layout] : []),
				],
				moreActions: secondary.filter(([group]) => group.startsWith('secondary/')),
				tabRow: getLabels(Menus.SessionsEditorTitle, contextKeyService),
			};
		};
		const diffActions = ['secondary/1_diff', ['Collapse All Diffs', 'Word Wrap', 'Resize All Diffs Together', 'Diff View']] as const;
		// The dropdown of Toggle Details offers how the side pane shows its files; where the editor shows its own files
		// list, such as in a chat window, the list follows the view mode and position of the multi diff editors.
		assert.deepStrictEqual({ withFileList: render(true), withoutFileList: render(false) }, {
			withFileList: { headerRow: ['Run Code Review', 'More Actions'], moreActions: [diffActions], tabRow: [] },
			withoutFileList: { headerRow: ['Run Code Review', 'More Actions'], moreActions: [diffActions], tabRow: [] },
		});
	});

	test('expand all diffs is contributed to the More Actions menu of the Changes editor header', () => {
		const item = MenuRegistry.getMenuItems(Menus.SessionsEditorHeaderSecondary)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'workbench.action.agentSessions.expandAllDiffs');

		assert.ok(item, 'expected expand all diffs action in the More Actions menu of the Changes editor header');
		const when = item.when?.serialize() ?? '';
		assert.deepStrictEqual({
			group: item.group,
			order: item.order,
			icon: ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : undefined,
			hasSessionsWindowGate: when.includes(IsSessionsWindowContext.key),
			hasActiveEditorGate: when.includes(ActiveEditorContext.key) && when.includes(SessionChangesEditor.ID),
			hasDesktopLayoutGate: when.includes(DesktopLayoutContext.key),
			hasEditorAreaVisibleGate: when.includes(MainEditorAreaVisibleContext.key),
			hasAllCollapsedGate: when.includes(EditorContextKeys.multiDiffEditorAllCollapsed.key),
		}, {
			group: 'secondary/1_diff',
			order: 10,
			icon: Codicon.expandAll.id,
			hasSessionsWindowGate: true,
			hasActiveEditorGate: true,
			hasDesktopLayoutGate: true,
			hasEditorAreaVisibleGate: true,
			hasAllCollapsedGate: true,
		});
	});

	test('Diff View submenu is contributed for text and multi-diff editors in both Agents layouts', () => {
		const getSubmenu = (menuId: MenuId) => MenuRegistry.getMenuItems(menuId)
			.filter(isISubmenuItem)
			.find(item => item.submenu === Menus.SessionsDiffEditorView);
		const desktop = getSubmenu(Menus.SessionsEditorTitle);
		const mobile = getSubmenu(MenuId.EditorTitle);

		assert.ok(desktop);
		assert.ok(mobile);
		const desktopWhen = desktop.when?.serialize() ?? '';
		const mobileWhen = mobile.when?.serialize() ?? '';
		assert.deepStrictEqual({
			desktopTitle: typeof desktop.title === 'string' ? desktop.title : desktop.title.value,
			desktopGroup: desktop.group,
			desktopOrder: desktop.order,
			desktopInEditorHeader: getSubmenu(Menus.SessionsEditorHeaderSecondary)?.group,
			desktopHasTextDiffGate: desktopWhen.includes(TextCompareEditorActiveContext.key),
			desktopHasChangesGate: desktopWhen.includes(SessionChangesEditor.ID),
			desktopHasMultiDiffGate: desktopWhen.includes(MultiDiffEditor.ID),
			desktopHasLayoutGate: desktopWhen.includes(DesktopLayoutContext.key),
			mobileTitle: typeof mobile.title === 'string' ? mobile.title : mobile.title.value,
			mobileHasSessionsGate: mobileWhen.includes(IsSessionsWindowContext.key),
			mobileHasTextDiffGate: mobileWhen.includes(TextCompareEditorActiveContext.key),
			mobileHasChangesGate: mobileWhen.includes(SessionChangesEditor.ID),
			mobileHasMultiDiffGate: mobileWhen.includes(MultiDiffEditor.ID),
			mobileHasLayoutGate: mobileWhen.includes(DesktopLayoutContext.key),
		}, {
			desktopTitle: 'Diff View',
			desktopGroup: '1_diff',
			desktopOrder: 30,
			desktopInEditorHeader: 'secondary/1_diff',
			desktopHasTextDiffGate: true,
			desktopHasChangesGate: true,
			desktopHasMultiDiffGate: true,
			desktopHasLayoutGate: true,
			mobileTitle: 'Diff View',
			mobileHasSessionsGate: true,
			mobileHasTextDiffGate: true,
			mobileHasChangesGate: true,
			mobileHasMultiDiffGate: true,
			mobileHasLayoutGate: true,
		});
	});

	test('Agents Diff View submenu exposes inline, side-by-side, and automatic modes', () => {
		const items = MenuRegistry.getMenuItems(Menus.SessionsDiffEditorView)
			.filter(isIMenuItem)
			.map(item => ({
				id: item.command.id,
				title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
				group: item.group,
				order: item.order,
			}));
		const modeContext = new Context(1, null);
		modeContext.setValue(SessionsDiffViewModeContext.key, 'sideBySide');

		assert.deepStrictEqual({
			items,
			selectedMode: modeContext.getValue(SessionsDiffViewModeContext.key),
		}, {
			items: [
				{ id: 'diffEditor.setViewMode.inline', title: 'Inline', group: '1_view', order: 1 },
				{ id: 'diffEditor.setViewMode.sideBySide', title: 'Side by Side', group: '1_view', order: 2 },
				{ id: 'diffEditor.setViewMode.automatic', title: 'Automatic (Currently Side by Side)', group: '1_view', order: 3 },
				{ id: 'diffEditor.setViewMode.automatic', title: 'Automatic (Currently Inline)', group: '1_view', order: 3 },
				{ id: 'diffEditor.viewMode.inlineTemporary', title: 'Inline (Temporary)', group: '1_view', order: 4 },
			],
			selectedMode: 'sideBySide',
		});
	});

	test('the Changes editor shows the same title and header actions, in the same places and order, in the editor area of a chat window as in the main window, and none while its editor area is hidden', () => {
		const context = (values: Record<string, unknown>) => {
			const result = new Context(1, null);
			for (const [key, value] of Object.entries({
				[IsSessionsWindowContext.key]: true,
				[ActiveEditorContext.key]: SessionChangesEditor.ID,
				[DesktopLayoutContext.key]: true,
				[IsTopRightEditorGroupContext.key]: true,
				[SessionIsCreatedContext.key]: true,
				[SessionHasChangesContext.key]: true,
				...values,
			})) {
				result.setValue(key, value);
			}
			return result;
		};
		// The menus of the editor parts of both windows: the tab row's actions and "…", and the header row.
		const menus = { tabRow: Menus.SessionsEditorTitle, headerPrimary: Menus.SessionsEditorHeaderPrimary, headerSecondary: Menus.SessionsEditorHeaderSecondary, headerLayout: Menus.SessionsEditorHeaderLayout };
		const shown = (values: Record<string, unknown>) => Object.fromEntries([false, true].map(allCollapsed => [allCollapsed ? 'allCollapsed' : 'expanded', Object.fromEntries(Object.entries(menus).map(([name, menu]) => [name, MenuRegistry.getMenuItems(menu)
			.filter(item => item.when?.evaluate(context({ ...values, multiDiffEditorAllCollapsed: allCollapsed })) ?? true)
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0))
			.map(item => `${item.group ?? ''}:${isIMenuItem(item) ? item.command.id : typeof item.title === 'string' ? item.title : item.title.value}`)]))]));
		const main = shown({ [IsAuxiliaryWindowContext.key]: false, [MainEditorAreaVisibleContext.key]: true });
		// A chat window's editor area is in an auxiliary window, and binds whether it is visible in its own context, as the main window does.
		const chatWindow = shown({ [IsAuxiliaryWindowContext.key]: true, [MainEditorAreaVisibleContext.key]: true });
		const hidden = shown({ [IsAuxiliaryWindowContext.key]: true, [MainEditorAreaVisibleContext.key]: false });

		// Its own diff actions show in the header row above its diffs, not in the tab row.
		const ownActions = (state: typeof main) => Object.fromEntries(Object.entries(state).map(([key, lists]) => [key, [...(lists as Record<string, string[]>).tabRow, ...(lists as Record<string, string[]>).headerSecondary].filter(entry => CHANGES_EDITOR_OWN_ACTIONS.includes(entry.slice(entry.indexOf(':') + 1)))]));
		assert.deepStrictEqual({
			chatWindow,
			mainShowsRunCodeReview: main.expanded.headerSecondary.some(entry => entry.endsWith(':sessions.codeReview.run')),
			ownActionsInTheHeaderRow: ownActions(chatWindow),
			hiddenShowsNoOwnActions: Object.values(ownActions(hidden)).every(list => list.length === 0),
		}, {
			chatWindow: main,
			mainShowsRunCodeReview: true,
			ownActionsInTheHeaderRow: {
				expanded: ['secondary/1_diff:workbench.action.agentSessions.collapseAllDiffs', 'secondary/1_diff:workbench.action.agentSessions.toggleDiffEditorWordWrap', 'secondary/1_diff:multiDiffEditor.toggleSyncSplitView', 'secondary/1_diff:Diff View'],
				allCollapsed: ['secondary/1_diff:workbench.action.agentSessions.expandAllDiffs', 'secondary/1_diff:workbench.action.agentSessions.toggleDiffEditorWordWrap', 'secondary/1_diff:multiDiffEditor.toggleSyncSplitView', 'secondary/1_diff:Diff View'],
			},
			hiddenShowsNoOwnActions: true,
		});
	});

	test('Resize All Diffs Together shows below Word Wrap in the Changes editor, except while its diffs are inline', () => {
		const shownIn = (viewMode: string) => {
			const context = new Context(1, null);
			for (const [key, value] of Object.entries({
				[IsSessionsWindowContext.key]: true,
				[ActiveEditorContext.key]: SessionChangesEditor.ID,
				[DesktopLayoutContext.key]: true,
				[IsTopRightEditorGroupContext.key]: true,
				[MainEditorAreaVisibleContext.key]: true,
				[SessionsDiffViewModeContext.key]: viewMode,
			})) {
				context.setValue(key, value);
			}
			return MenuRegistry.getMenuItems(Menus.SessionsEditorHeaderSecondary)
				.filter(isIMenuItem)
				.filter(item => item.group === 'secondary/1_diff' && (item.when?.evaluate(context) ?? true))
				.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
				.map(item => item.command.id);
		};
		const sideBySide = ['workbench.action.agentSessions.collapseAllDiffs', 'workbench.action.agentSessions.toggleDiffEditorWordWrap', 'multiDiffEditor.toggleSyncSplitView'];
		assert.deepStrictEqual({ automatic: shownIn('automatic'), sideBySide: shownIn('sideBySide'), inline: shownIn('inline') }, {
			automatic: sideBySide,
			sideBySide,
			inline: ['workbench.action.agentSessions.collapseAllDiffs', 'workbench.action.agentSessions.toggleDiffEditorWordWrap'],
		});
	});

	test('Word Wrap uses independent actions for code and multi-diff editors, both in the editor title overflow menu on desktop', () => {
		const actionIds = [
			'workbench.action.agentSessions.toggleDiffEditorWordWrap',
			'workbench.action.agentSessions.toggleEditorWordWrap',
		];
		const getItems = (menuId: MenuId) => MenuRegistry.getMenuItems(menuId)
			.filter(isIMenuItem)
			.filter(item => actionIds.includes(item.command.id));
		const createContext = (editorWordWrap: string, diffEditorWordWrap: string, effectiveWordWrap: boolean) => {
			const context = new Context(1, null);
			context.setValue(`config.${SESSIONS_EDITOR_WORD_WRAP_SETTING}`, editorWordWrap);
			context.setValue(`config.${SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING}`, diffEditorWordWrap);
			context.setValue('config.editor.wordWrap', effectiveWordWrap ? 'on' : 'off');
			return context;
		};
		const editorOnContext = createContext('on', 'off', false);
		const diffEditorOnContext = createContext('off', 'on', false);
		const inheritedOnContext = createContext('inherit', 'inherit', true);
		const inheritedOffContext = createContext('inherit', 'inherit', false);
		const summarize = (items: ReturnType<typeof getItems>) => items.map(item => {
			const when = item.when?.serialize() ?? '';
			const toggled = getToggledExpression(item.command.toggled);
			return {
				id: item.command.id,
				title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
				group: item.group,
				order: item.order,
				hasSessionsGate: when.includes(IsSessionsWindowContext.key),
				hasTextDiffGate: when.includes(TextCompareEditorActiveContext.key),
				hasChangesGate: when.includes(SessionChangesEditor.ID),
				hasMultiDiffGate: when.includes(MultiDiffEditor.ID),
				hasTextEditorGate: when.includes(TEXT_FILE_EDITOR_ID),
				hasLayoutGate: when.includes(DesktopLayoutContext.key),
				checkedWhenEditorOn: toggled?.evaluate(editorOnContext),
				checkedWhenDiffEditorOn: toggled?.evaluate(diffEditorOnContext),
				checkedWhenInheritedOn: toggled?.evaluate(inheritedOnContext),
				checkedWhenInheritedOff: toggled?.evaluate(inheritedOffContext),
			};
		}).sort((a, b) => a.id.localeCompare(b.id));

		const diffEditorItem = (group: string, order: number, hasChangesGate = true, hasMultiDiffGate = true) => ({
			id: 'workbench.action.agentSessions.toggleDiffEditorWordWrap',
			title: 'Word Wrap',
			group,
			order,
			hasSessionsGate: true,
			hasTextDiffGate: false,
			hasChangesGate,
			hasMultiDiffGate,
			hasTextEditorGate: false,
			hasLayoutGate: true,
			checkedWhenEditorOn: false,
			checkedWhenDiffEditorOn: true,
			checkedWhenInheritedOn: true,
			checkedWhenInheritedOff: false,
		});
		const textEditorItem = {
			id: 'workbench.action.agentSessions.toggleEditorWordWrap',
			title: 'Word Wrap',
			group: '1_diff',
			order: 20,
			hasSessionsGate: true,
			hasTextDiffGate: false,
			hasChangesGate: false,
			hasMultiDiffGate: false,
			hasTextEditorGate: true,
			hasLayoutGate: true,
			checkedWhenEditorOn: true,
			checkedWhenDiffEditorOn: false,
			checkedWhenInheritedOn: true,
			checkedWhenInheritedOff: false,
		};
		assert.deepStrictEqual({
			desktopHeaderLayout: summarize(getItems(Menus.SessionsEditorHeaderLayout)),
			desktopHeader: summarize(getItems(Menus.SessionsEditorHeaderSecondary)),
			desktopEditorTitle: summarize(getItems(Menus.SessionsEditorTitle)),
			mobile: summarize(getItems(MenuId.EditorTitle)),
		}, {
			desktopHeaderLayout: [],
			desktopHeader: [diffEditorItem('secondary/1_diff', 20, true, false)],
			desktopEditorTitle: [diffEditorItem('1_diff', 20, false, true), textEditorItem],
			mobile: [diffEditorItem('1_diff', 20), textEditorItem],
		});
	});

	test('Word Wrap actions update their respective editor settings', async () => {
		const updates: Array<{ target: 'editor' | 'diffEditor'; wordWrap: SessionsWordWrap }> = [];
		const requestedGroupIds: number[] = [];
		const instantiationService = new TestInstantiationService();
		instantiationService.stub(ICodeEditorService, new class extends mock<ICodeEditorService>() {
			override getFocusedCodeEditor() { return null; }
			override getActiveCodeEditor() { return null; }
		});
		instantiationService.stub(IConfigurationService, new TestConfigurationService({
			'editor.wordWrap': 'off',
		}));
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override get activeEditorPane() { return undefined; }
		});
		instantiationService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() {
			override getGroup(groupId: number): IEditorGroup | undefined {
				requestedGroupIds.push(groupId);
				return new class extends mock<IEditorGroup>() {
					override get activeEditorPane() { return undefined; }
				};
			}
		});
		instantiationService.stub(IDiffEditorOptionsService, new class extends mock<IDiffEditorOptionsService>() {
			override readonly editorWordWrap = observableValue<SessionsWordWrap>('test', 'off');
			override readonly diffEditorWordWrap = observableValue<SessionsWordWrap>('test', 'off');
			override async setEditorWordWrap(wordWrap: SessionsWordWrap): Promise<void> {
				updates.push({ target: 'editor', wordWrap });
			}
			override async setDiffEditorWordWrap(wordWrap: SessionsWordWrap): Promise<void> {
				updates.push({ target: 'diffEditor', wordWrap });
			}
		});

		// Editor title menus pass the active editor's resource before the editor context.
		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('workbench.action.agentSessions.toggleEditorWordWrap')!.handler(accessor, URI.file('/repo/a.ts'), { groupId: 17 }));
		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('workbench.action.agentSessions.toggleDiffEditorWordWrap')!.handler(accessor));

		assert.deepStrictEqual({
			updates,
			requestedGroupIds,
		}, {
			updates: [
				{ target: 'editor', wordWrap: 'on' },
				{ target: 'diffEditor', wordWrap: 'on' },
			],
			requestedGroupIds: [17],
		});
	});

	test('preferred diff view is contributed to the command palette (Changes category)', () => {
		const item = MenuRegistry.getMenuItems(MenuId.CommandPalette)
			.filter(isIMenuItem)
			.find(item => item.command.id === 'toggle.diff.renderSideBySide' && item.command.category !== undefined && (typeof item.command.category === 'string' ? item.command.category : item.command.category.value) === 'Changes');

		assert.ok(item, 'expected the toggle inline view action in the command palette');
		const when = item.when?.serialize() ?? '';
		assert.deepStrictEqual({
			id: item.command.id,
			title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
			category: item.command.category && typeof item.command.category !== 'string' ? item.command.category.value : item.command.category,
			hasSessionsWindowGate: when.includes(IsSessionsWindowContext.key),
			hasActiveEditorGate: when.includes(ActiveEditorContext.key) && when.includes(SessionChangesEditor.ID),
			hasTextCompareEditorGate: when.includes(TextCompareEditorActiveContext.key),
			hasMultiDiffEditorGate: when.includes(MultiDiffEditor.ID),
		}, {
			id: 'toggle.diff.renderSideBySide',
			title: 'Toggle Preferred Diff View',
			category: 'Changes',
			hasSessionsWindowGate: true,
			hasActiveEditorGate: true,
			hasTextCompareEditorGate: true,
			hasMultiDiffEditorGate: true,
		});
	});

	test('multi-diff layout debug state is contributed to the command palette for the Changes editor', () => {
		const item = MenuRegistry.getMenuItems(MenuId.CommandPalette)
			.filter(isIMenuItem)
			.find(item => item.command.id === OpenMultiDiffEditorLayoutDebugAction.ID && item.when?.serialize().includes(SessionChangesEditor.ID));

		assert.ok(item, 'expected the multi-diff layout debug action in the command palette');
		const when = item.when?.serialize() ?? '';
		assert.deepStrictEqual({
			title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
			category: item.command.category && typeof item.command.category !== 'string' ? item.command.category.value : item.command.category,
			hasSessionsWindowGate: when.includes(IsSessionsWindowContext.key),
			hasActiveEditorGate: when.includes(ActiveEditorContext.key) && when.includes(SessionChangesEditor.ID),
			hasDesktopLayoutGate: when.includes(DesktopLayoutContext.key),
			hasSharedPrecondition: !!item.command.precondition,
		}, {
			title: 'Open Multi Diff Editor Layout Debug State',
			category: 'Developer',
			hasSessionsWindowGate: true,
			hasActiveEditorGate: true,
			hasDesktopLayoutGate: true,
			hasSharedPrecondition: false,
		});
	});

	function getChangesAccessibilityHelp(): string {
		const instantiationService = new TestInstantiationService();
		instantiationService.stub(IViewsService, new class extends mock<IViewsService>() { });
		const provider = new SessionsChangesAccessibilityHelp().getProvider(instantiationService);

		const content = provider.provideContent();
		provider.dispose();
		return content;
	}

	test('Changes accessibility help describes the desktop diff action', () => {
		assert.strictEqual(getChangesAccessibilityHelp().includes('Use Diff View in the editor title area\'s More Actions menu'), true);
	});

	test('Changes accessibility help describes Word Wrap', () => {
		assert.strictEqual(getChangesAccessibilityHelp().includes('Use Word Wrap in the editor title area\'s More Actions menu'), true);
	});

	test('Changes accessibility help includes the floating Markdown guidance', () => {
		assert.strictEqual(getChangesAccessibilityHelp().includes('The floating Files widget remains available alongside Markdown Editor and Markdown previews.'), true);
	});

	test('Changes accessibility help describes separating test files and its setting', () => {
		assert.strictEqual(getChangesAccessibilityHelp().includes('The dropdown beside Toggle Details in the Changes editor, Files View in the More Actions menu of the editor title area, and the Changes view title menu also contain Separate Test Files. When it is selected, files whose paths match the glob patterns of the `sessions.changes.testFilePatterns` setting appear in a collapsible Test Files section at the end of the Changes view'), true);
	});

	test('Changes accessibility help describes where to switch the view mode and its selection state', () => {
		const content = getChangesAccessibilityHelp();
		assert.deepStrictEqual({
			hasMenuLocation: content.includes('Use the dropdown beside Toggle Details in the editor toolbar of the Changes editor, Files View in the More Actions menu of the editor title area'),
			hasSelectionState: content.includes('These menus show both options and mark the active one as selected'),
		}, {
			hasMenuLocation: true,
			hasSelectionState: true,
		});
	});

	test('Changes accessibility help describes the header actions', () => {
		const content = getChangesAccessibilityHelp();
		assert.deepStrictEqual({
			hasToolbarLocation: content.includes('Run Code Review and the diff actions of the Changes editor are on the right of its header row'),
			hasFilesViewGroup: content.includes('Files View submenu'),
		}, {
			hasToolbarLocation: true,
			hasFilesViewGroup: false,
		});
	});

	test('Files View is in its own final group of the More Actions menu of the tab row, and not in the Changes editor header', () => {
		const getGroups = (menuId: MenuId) => [...new Set(MenuRegistry.getMenuItems(menuId).flatMap(item => item.group ? [item.group] : []))].sort();
		const getGroupItems = (menuId: MenuId, group: string) => MenuRegistry.getMenuItems(menuId)
			.filter(item => item.group === group)
			.map(item => isIMenuItem(item) ? item.command.id : item.submenu.id);
		assert.deepStrictEqual({
			inHeader: MenuRegistry.getMenuItems(Menus.SessionsEditorHeaderSecondary).filter(isISubmenuItem).some(item => item.submenu === Menus.ChangesFilesView),
			lastOverflowGroup: getGroups(Menus.SessionsEditorTitle).filter(group => group !== 'navigation').at(-1),
			filesViewGroupItems: getGroupItems(Menus.SessionsEditorTitle, 'z_filesView'),
		}, {
			inHeader: false,
			lastOverflowGroup: 'z_filesView',
			filesViewGroupItems: [Menus.ChangesFilesView.id],
		});
	});

	test('Files View submenu of the editor title overflow shows for single-file diffs, and the Changes editor offers the view modes in the dropdown of Toggle Details', () => {
		const submenu = MenuRegistry.getMenuItems(Menus.SessionsEditorTitle)
			.filter(isISubmenuItem)
			.find(item => item.submenu === Menus.ChangesFilesView);
		assert.ok(submenu);

		const isVisible = (overrides: Record<string, string | boolean>) => {
			const context = new Context(1, null);
			for (const [key, value] of Object.entries({
				[IsSessionsWindowContext.key]: true,
				[DesktopDiffEditorInputActiveContext.key]: true,
				[DesktopLayoutContext.key]: true,
				[IsAuxiliaryWindowContext.key]: false,
				[IsTopRightEditorGroupContext.key]: true,
				[AuxiliaryBarVisibleContext.key]: true,
				...overrides,
			})) {
				context.setValue(key, value);
			}
			return submenu.when?.evaluate(context) ?? true;
		};
		const getDirectViewModeItems = (menuId: MenuId) => MenuRegistry.getMenuItems(menuId)
			.filter(isIMenuItem)
			.filter(item => item.command.id === 'workbench.action.agentSessions.setChangesListViewMode' || item.command.id === 'workbench.action.agentSessions.setChangesTreeViewMode')
			.map(item => item.command.id);

		assert.deepStrictEqual({
			title: typeof submenu.title === 'string' ? submenu.title : submenu.title.value,
			group: submenu.group,
			order: submenu.order,
			visibleInListMode: isVisible({ [ChangesContextKeys.ViewMode.key]: ChangesViewMode.List }),
			visibleInTreeMode: isVisible({ [ChangesContextKeys.ViewMode.key]: ChangesViewMode.Tree }),
			visibleForChangesEditor: isVisible({ [DesktopDiffEditorInputActiveContext.key]: false, [ActiveEditorContext.key]: SessionChangesEditor.ID }),
			visibleForUnrelatedEditor: isVisible({ [DesktopDiffEditorInputActiveContext.key]: false }),
			visibleOutsideSessions: isVisible({ [IsSessionsWindowContext.key]: false }),
			visibleInMobileLayout: isVisible({ [DesktopLayoutContext.key]: false }),
			visibleInAuxiliaryWindow: isVisible({ [IsAuxiliaryWindowContext.key]: true }),
			visibleInOtherGroup: isVisible({ [IsTopRightEditorGroupContext.key]: false }),
			visibleWithoutChangesPane: isVisible({ [AuxiliaryBarVisibleContext.key]: false }),
			headerLayoutItems: getDirectViewModeItems(Menus.SessionsEditorHeaderLayout),
			editorTitleItems: getDirectViewModeItems(Menus.SessionsEditorTitle),
			// Above the details positions in their `2_organize` group.
			toggleDetailsItems: MenuRegistry.getMenuItems(Menus.DetailsToggle)
				.filter(isIMenuItem)
				.filter(item => item.command.id === 'workbench.action.agentSessions.setChangesListViewMode' || item.command.id === 'workbench.action.agentSessions.setChangesTreeViewMode')
				.map(item => ({
					id: item.command.id,
					group: item.group,
					order: item.order,
					forChangesEditor: item.when?.evaluate(contextWith({ [ActiveEditorContext.key]: SessionChangesEditor.ID })) ?? true,
					forTextEditor: item.when?.evaluate(contextWith({ [ActiveEditorContext.key]: TEXT_FILE_EDITOR_ID })) ?? true,
				})),
		}, {
			title: 'Files View',
			group: 'z_filesView',
			order: 20,
			visibleInListMode: true,
			visibleInTreeMode: true,
			visibleForChangesEditor: false,
			visibleForUnrelatedEditor: false,
			visibleOutsideSessions: false,
			visibleInMobileLayout: false,
			// As in the editor area of a chat window; the Agents window's editor windows do not show the menu.
			visibleInAuxiliaryWindow: true,
			visibleInOtherGroup: false,
			visibleWithoutChangesPane: false,
			headerLayoutItems: [],
			editorTitleItems: [],
			toggleDetailsItems: [
				{ id: 'workbench.action.agentSessions.setChangesListViewMode', group: '1_viewMode', order: 1, forChangesEditor: true, forTextEditor: false },
				{ id: 'workbench.action.agentSessions.setChangesTreeViewMode', group: '1_viewMode', order: 2, forChangesEditor: true, forTextEditor: false },
			],
		});
	});

	test('Files View shows both modes and selects only the active mode', () => {
		const items = MenuRegistry.getMenuItems(Menus.ChangesFilesView)
			.filter(isIMenuItem)
			.filter(item => item.group === '1_viewMode')
			.map(item => {
				const getState = (mode: ChangesViewMode) => {
					const context = new Context(1, null);
					context.setValue(ChangesContextKeys.ViewMode.key, mode);
					return {
						visible: item.when?.evaluate(context) ?? true,
						selected: getToggledExpression(item.command.toggled)?.evaluate(context) ?? false,
					};
				};
				return {
					id: item.command.id,
					title: typeof item.command.title === 'string' ? item.command.title : item.command.title.value,
					group: item.group,
					order: item.order,
					icon: ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : undefined,
					inListMode: getState(ChangesViewMode.List),
					inTreeMode: getState(ChangesViewMode.Tree),
				};
			})
			.sort((a, b) => a.id.localeCompare(b.id));

		assert.deepStrictEqual(items, [{
			id: 'workbench.action.agentSessions.setChangesListViewMode',
			title: 'View as List',
			group: '1_viewMode',
			order: 1,
			icon: Codicon.listFlat.id,
			inListMode: { visible: true, selected: true },
			inTreeMode: { visible: true, selected: false },
		}, {
			id: 'workbench.action.agentSessions.setChangesTreeViewMode',
			title: 'View as Tree',
			group: '1_viewMode',
			order: 2,
			icon: Codicon.listTree.id,
			inListMode: { visible: true, selected: false },
			inTreeMode: { visible: true, selected: true },
		}]);
	});

	test('Toggle Details, Files View, and the Changes view title menu offer Separate Test Files as a checkable option after the view modes', () => {
		const menuService = disposables.add(new MenuService(NullCommandService, new MockKeybindingService(), disposables.add(new TestStorageService())));
		const render = (menuId: MenuId, separated: boolean, activeEditor: string = SessionChangesEditor.ID) => {
			const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
			contextKeyService.createKey(IsSessionsWindowContext.key, true);
			contextKeyService.createKey(ActiveEditorContext.key, activeEditor);
			contextKeyService.createKey(SessionChangesTestFilesSeparatedContext.key, separated);
			return menuService.getMenuActions(menuId, contextKeyService)
				.map(([group, actions]) => [group, actions.map(action => `${action.label}${action.checked ? ' ✓' : ''}`)] as const);
		};
		const groupOf = (menuId: MenuId, groupName: string, separated: boolean, activeEditor?: string) =>
			render(menuId, separated, activeEditor).filter(([group]) => group === groupName);

		assert.deepStrictEqual({
			filesView: render(Menus.ChangesFilesView, false),
			filesViewSeparated: groupOf(Menus.ChangesFilesView, '2_organize', true),
			toggleDetailsForChanges: render(Menus.DetailsToggle, false).filter(([group]) => group.startsWith('1_')),
			toggleDetailsSeparated: groupOf(Menus.DetailsToggle, '1_viewOptions', true),
			toggleDetailsForTextEditor: groupOf(Menus.DetailsToggle, '1_viewOptions', true, TEXT_FILE_EDITOR_ID),
			changesViewTitleSeparated: groupOf(MenuId.ChatEditingSessionTitleToolbar, '2_organize', true),
		}, {
			filesView: [['1_viewMode', ['View as List', 'View as Tree']], ['2_organize', ['Separate Test Files']]],
			filesViewSeparated: [['2_organize', ['Separate Test Files ✓']]],
			toggleDetailsForChanges: [['1_viewMode', ['View as List', 'View as Tree']], ['1_viewOptions', ['Separate Test Files']]],
			toggleDetailsSeparated: [['1_viewOptions', ['Separate Test Files ✓']]],
			toggleDetailsForTextEditor: [],
			changesViewTitleSeparated: [['2_organize', ['Separate Test Files ✓']]],
		});
	});

	test('Files View & Position is in the editor title overflow for multi diff editors with a file list in a chat window', () => {
		const items = MenuRegistry.getMenuItems(Menus.SessionsEditorTitle)
			.filter(isISubmenuItem)
			.filter(item => item.submenu.id === MultiDiffEditorFilesViewAndPositionMenu.id);
		const matches = (activeEditor: string, fileListAvailable: boolean, chatWindow = true, detailsFloating = false) => {
			const context = new Context(1, null);
			context.setValue(IsSessionsWindowContext.key, true);
			context.setValue(DesktopLayoutContext.key, true);
			context.setValue(IsAuxiliaryWindowContext.key, chatWindow);
			context.setValue(IsTopRightEditorGroupContext.key, true);
			context.setValue(MainEditorAreaVisibleContext.key, true);
			context.setValue(ActiveEditorContext.key, activeEditor);
			context.setValue(MultiDiffEditorFileListAvailableContext.key, fileListAvailable);
			context.setValue(`config.${SESSIONS_FLOATING_DETAILS_SETTING}`, detailsFloating);
			return items.map(item => item.when?.evaluate(context) ?? true);
		};

		// The main window offers them in the dropdown of Toggle Details, also while the details float.
		assert.deepStrictEqual({
			items: items.map(item => ({ title: typeof item.title === 'string' ? item.title : item.title.value, group: item.group, order: item.order })),
			multiDiffEditorWithFileList: matches(MultiDiffEditor.ID, true),
			multiDiffEditorWithFileListInMainWindow: matches(MultiDiffEditor.ID, true, false),
			multiDiffEditorWithFileListInMainWindowWhileFloating: matches(MultiDiffEditor.ID, true, false, true),
			multiDiffEditorWithoutFileList: matches(MultiDiffEditor.ID, false),
			changesEditor: matches(SessionChangesEditor.ID, true),
		}, {
			items: [{ title: 'Files View & Position', group: '2_viewMode', order: 10 }],
			multiDiffEditorWithFileList: [true],
			multiDiffEditorWithFileListInMainWindow: [false],
			multiDiffEditorWithFileListInMainWindowWhileFloating: [false],
			multiDiffEditorWithoutFileList: [false],
			changesEditor: [false],
		});
	});

	test('Create Pull Request anchor shows in the title bar of each window for the session it shows, by the keys of that window: in a chat window for its session, and not in an editor window, such as the Process Explorer, which shows none but inherits the keys of the main window', () => {
		const item = MenuRegistry.getMenuItems(AgentsWindowMenus.TitleBarSessionMenu).filter(isIMenuItem).find(item => item.command.id === CHANGES_HEADER_ACTIONS_ID)!;
		// The main window's context: its session is not created yet, and it shows a custom view.
		const mainContextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
		IsSessionsWindowContext.bindTo(mainContextKeyService).set(true);
		DesktopLayoutContext.bindTo(mainContextKeyService).set(true);
		SessionIsCreatedContext.bindTo(mainContextKeyService).set(false);
		const customView = CustomViewVisibleContext.bindTo(mainContextKeyService);
		customView.set(true);
		// A chat window's context, an auxiliary window's with layout modes, which binds the keys of the created session it shows.
		const chatWindowContextKeyService = disposables.add(mainContextKeyService.createScoped(document.createElement('div')));
		IsAuxiliaryWindowContext.bindTo(chatWindowContextKeyService).set(true);
		LayoutModeContext.bindTo(chatWindowContextKeyService).set('sideBySide');
		// As the chat window's provider binds them for the session it shows.
		CustomViewVisibleContext.bindTo(chatWindowContextKeyService).set(false);
		const chatWindowSession = createTestActiveSession('chat');
		setHostSessionContextKeys(chatWindowSession, chatWindowSession.activeChat.get(), testPaneContentOf(chatWindowSession, () => { }).state, chatWindowContextKeyService, undefined);
		// An editor window's context, an auxiliary window's, which binds no session keys of its own.
		const editorWindowContextKeyService = disposables.add(mainContextKeyService.createScoped(document.createElement('div')));
		IsAuxiliaryWindowContext.bindTo(editorWindowContextKeyService).set(true);
		const visible = () => [mainContextKeyService, chatWindowContextKeyService, editorWindowContextKeyService].map(contextKeyService => contextKeyService.contextMatchesRules(item.when));
		const whileMainShowsCustomView = visible();
		customView.set(false);
		SessionIsCreatedContext.bindTo(mainContextKeyService).set(true);

		assert.deepStrictEqual({ whileMainShowsCustomView, mainCreated: visible() }, {
			whileMainShowsCustomView: [false, true, false],
			mainCreated: [true, true, false],
		});
	});

	test('collapse and expand all diffs act on the Changes editor whose title they are invoked from, such as in a chat window, else on the active one', async () => {
		const calls: string[] = [];
		// A Changes editor, as the actions check, that records what they do to it.
		const pane = (name: string) => upcastPartial<IVisibleEditorPane>(Object.assign(Object.create(SessionChangesEditor.prototype) as SessionChangesEditor, {
			collapseAllDiffs: () => { calls.push(`collapse:${name}`); },
			expandAllDiffs: () => { calls.push(`expand:${name}`); },
		}));
		const invoking = pane('invoking');
		const active = pane('active');
		const instantiationService = new TestInstantiationService();
		instantiationService.stub(IEditorGroupsService, new class extends mock<IEditorGroupsService>() {
			override getGroup(id: number) { return id === 7 ? upcastPartial<IEditorGroup>({ activeEditorPane: invoking }) : undefined; }
		});
		instantiationService.stub(IEditorService, new class extends mock<IEditorService>() {
			override get activeEditorPane() { return active; }
		});
		for (const id of ['workbench.action.agentSessions.collapseAllDiffs', 'workbench.action.agentSessions.expandAllDiffs']) {
			instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor, URI.parse('changes:/session'), { groupId: 7 }));
			instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor));
		}

		assert.deepStrictEqual(calls, ['collapse:invoking', 'collapse:active', 'expand:invoking', 'expand:active']);
	});

	test('Create Pull Request anchor stays mounted while session changes resolve but is hidden for custom views', () => {
		const item = MenuRegistry.getMenuItems(AgentsWindowMenus.TitleBarSessionMenu)
			.filter(isIMenuItem)
			.find(item => item.command.id === CHANGES_HEADER_ACTIONS_ID);
		const editorTitleItem = MenuRegistry.getMenuItems(Menus.SessionsEditorTitle)
			.filter(isIMenuItem)
			.find(item => item.command.id === CHANGES_HEADER_ACTIONS_ID);

		assert.ok(item, 'expected the changes header actions anchor on the title bar session menu');
		const when = item.when?.serialize() ?? '';
		const context = new Context(1, null);
		context.setValue(IsSessionsWindowContext.key, true);
		context.setValue(IsAuxiliaryWindowContext.key, false);
		context.setValue(CustomViewVisibleContext.key, false);
		context.setValue(DesktopLayoutContext.key, true);
		context.setValue(SessionIsCreatedContext.key, true);
		const visibleWhileChangesResolve = item.when?.evaluate(context) ?? false;
		context.setValue(CustomViewVisibleContext.key, true);
		assert.deepStrictEqual({
			editorTitleItem,
			group: item.group,
			order: item.order,
			hasSessionsWindowGate: when.includes(IsSessionsWindowContext.key),
			hasAuxiliaryWindowGate: when.includes(IsAuxiliaryWindowContext.key),
			hasDesktopLayoutGate: when.includes(DesktopLayoutContext.key),
			hasCreatedSessionGate: when.includes(SessionIsCreatedContext.key),
			visibleWhileChangesResolve,
			visibleForCustomView: item.when?.evaluate(context) ?? false,
		}, {
			editorTitleItem: undefined,
			group: 'navigation',
			order: 5,
			hasSessionsWindowGate: true,
			// Only in the main window and windows with layout modes: an editor window inherits the main window's session keys.
			hasAuxiliaryWindowGate: true,
			hasDesktopLayoutGate: true,
			hasCreatedSessionGate: true,
			visibleWhileChangesResolve: true,
			visibleForCustomView: false,
		});
	});
});
