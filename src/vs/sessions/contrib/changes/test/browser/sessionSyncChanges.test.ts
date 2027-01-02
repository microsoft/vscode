/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append, getWindow } from '../../../../../base/browser/dom.js';
import { Action, ActionRunner } from '../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IActionViewItemFactory, NullActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { isIMenuItem, MenuId, MenuItemAction, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { AGENT_HOST_SYNC_CHANGESET_OPERATION_ID } from '../../../../../platform/agentHost/common/agentHostChangesetOperationService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { Context, ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { TestStorageService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { IsSessionsWindowContext } from '../../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { getNewSessionRepositoryConfigGroup, Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionActiveChatResourceContext, SessionIdContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { ISessionHost, SessionHostKind } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { ISessionsPartService } from '../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChat, ISession, ISessionChangeset, ISessionChangesetOperation, ISessionFolder, ISessionGitRepository, ISessionWorkspace, SessionChangesetOperationScope, SessionChangesetOperationStatus, UNCOMMITTED_CHANGES_CHANGESET_ID } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionInputPickerVisibility, SessionInputPickerVisibility } from '../../../../../workbench/contrib/sessions/common/sessionPickerVisibility.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { INotificationService, NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { SessionSyncChangesActionViewItem, SessionSyncChangesContribution } from '../../browser/sessionSyncChanges.js';
import '../../../../../base/browser/ui/actionbar/actionbar.css';
import '../../../../../workbench/browser/media/style.css';
import '../../../../../workbench/contrib/sessions/browser/chat/media/chatWidget.css';
import { ITestSessionWithChat, stubMissingSessionHostsFromSessionsService, testGridPanes } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IChatWidget, IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { createSessionsPartTestHarness, createTestActiveSession } from '../../../../test/browser/sessionViewTestUtils.js';
import { VisibleSessions } from '../../../../../workbench/services/sessions/browser/visibleSessions.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';


/** A host of `kind` that shows the active chat of `session`. */
function hostOf(kind: SessionHostKind, session: IObservable<ITestSessionWithChat | undefined>, parent?: ISessionHost): ISessionHost {
	return upcastPartial<ISessionHost>({ kind, parent, session, chat: derived(reader => session.read(reader)?.activeChat.read(reader)) });
}

/** The host of a pane that shows `session`: of the main window's grid, or a chat editor of a chat window. */
function gridPaneHost(session: ITestSessionWithChat, chatWindow?: boolean): ISessionHost {
	return hostOf(SessionHostKind.Pane, constObservable(session), hostOf(chatWindow ? SessionHostKind.ChatWindow : SessionHostKind.MainWindow, constObservable(session)));
}
suite('Session Sync Changes', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const commandId = 'workbench.action.sessions.syncChanges';

	function createWorkspace(incomingChanges?: number, outgoingChanges?: number, upstreamBranchName = 'origin/main', options?: { readonly workTreeUri?: URI; readonly isVirtualWorkspace?: boolean }): ISessionWorkspace {
		return upcastPartial<ISessionWorkspace>({
			isVirtualWorkspace: options?.isVirtualWorkspace,
			folders: [upcastPartial<ISessionFolder>({
				gitRepository: upcastPartial<ISessionGitRepository>({ incomingChanges, outgoingChanges, upstreamBranchName, workTreeUri: options?.workTreeUri, gitHubInfo: constObservable(undefined) }),
			})],
		});
	}

	function createSession(id: string) {
		const operation: ISessionChangesetOperation = {
			id: AGENT_HOST_SYNC_CHANGESET_OPERATION_ID,
			label: 'Sync Changes 2',
			description: 'Synchronize the repository',
			icon: Codicon.sync,
			scopes: [SessionChangesetOperationScope.Changeset],
			status: SessionChangesetOperationStatus.Idle,
		};
		const operations = observableValue<readonly ISessionChangesetOperation[]>('operations', [operation]);
		const enabled = observableValue('enabled', true);
		const invocations: Parameters<ISessionChangeset['invokeOperation']>[] = [];
		const changeset = upcastPartial<ISessionChangeset>({
			id: UNCOMMITTED_CHANGES_CHANGESET_ID,
			isDefault: constObservable(true),
			changes: constObservable([]),
			isEnabled: enabled,
			operations,
			invokeOperation: async (...args) => {
				invocations.push(args);
			},
		});
		const changesets = observableValue<readonly ISessionChangeset[] | undefined>('changesets', [changeset]);
		const workspace = observableValue<ISessionWorkspace | undefined>('workspace', createWorkspace(0, 2));
		const worktreePending = observableValue('worktreePending', false);
		const activeChat = upcastPartial<IChat>({
			resource: URI.parse(`test-chat:/${id}`),
			changesets,
			workspace,
		});
		const session = upcastPartial<ITestSessionWithChat>({
			sessionId: id,
			resource: URI.parse(`test-session:/${id}`),
			workspace,
			worktreePending,
			activeChat: constObservable(activeChat),
		});
		return { session, operation, operations, enabled, changeset, changesets, invocations, workspace, worktreePending };
	}

	function setup(sessions: readonly ITestSessionWithChat[]) {
		const visibleSessions = observableValue<readonly (ITestSessionWithChat | undefined)[]>('visibleSessions', sessions);
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', sessions[0]);
		const sessionsService = new class extends mock<ISessionsService>() {
			readonly gridShown = visibleSessions;
			override readonly slotPanes = testGridPanes(this.gridShown);
			override readonly panes = testGridPanes(visibleSessions);
			readonly activeSession = activeSession;
		}();
		let factory: IActionViewItemFactory | undefined;
		const actionViewItemService = new class extends NullActionViewItemService {
			override register(_menu: MenuId, _id: string | MenuId, provider: IActionViewItemFactory) {
				factory = provider;
				return toDisposable(() => { factory = undefined; });
			}
		}();
		const contribution = store.add(new SessionSyncChangesContribution(sessionsService, actionViewItemService));
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ISessionsService, sessionsService);
		const reportedErrors: NotificationMessage[] = [];
		instantiationService.stub(INotificationService, new class extends TestNotificationService {
			override error(error: NotificationMessage) {
				reportedErrors.push(error);
				return super.error(error);
			}
		}());
		stubMissingSessionHostsFromSessionsService(instantiationService);
		const invoke = async (...args: unknown[]) => instantiationService.invokeFunction(CommandsRegistry.getCommand(commandId)!.handler, ...args);
		return {
			contribution, visibleSessions, activeSession, invoke, reportedErrors,
			getFactory: () => {
				assert.ok(factory);
				return factory;
			},
		};
	}

	function getEntries() {
		return MenuRegistry.getMenuItems(Menus.NewSessionRepositoryConfig).filter(isIMenuItem).filter(item => item.command.id === commandId);
	}

	function getVisibleEntries(session: ITestSessionWithChat, aiEnabled = true) {
		const context = new Context(1, null);
		context.setValue(SessionIdContext.key, session.sessionId);
		context.setValue(SessionActiveChatResourceContext.key, session.activeChat.get().resource.toString());
		context.setValue(IsSessionsWindowContext.key, true);
		context.setValue(ChatContextKeys.enabled.key, aiEnabled);
		return getEntries().filter(item => item.when?.evaluate(context));
	}

	test('contributes a separate repository toolbar action scoped to each supported session', () => {
		const first = createSession('first');
		const second = createSession('second');
		second.operations.set([], undefined);
		setup([first.session, second.session]);

		assert.deepStrictEqual({
			first: getVisibleEntries(first.session).map(item => ({ id: item.command.id, group: item.group, order: item.order })),
			second: getVisibleEntries(second.session).length,
			aiDisabled: getVisibleEntries(first.session, false).length,
		}, {
			first: [{ id: commandId, group: getNewSessionRepositoryConfigGroup(Number.MAX_SAFE_INTEGER, commandId), order: Number.MAX_SAFE_INTEGER }],
			second: 0,
			aiDisabled: 0,
		});
	});

	test('requires counts before contributing a sync action', () => {
		const data = createSession('first');
		data.workspace.set(undefined, undefined);
		setup([data.session]);
		const counts = [getEntries().length];
		data.workspace.set(createWorkspace(0, 0), undefined);
		counts.push(getEntries().length);
		data.workspace.set(createWorkspace(1, 0), undefined);
		counts.push(getEntries().length);
		data.workspace.set(createWorkspace(0, 0), undefined);
		counts.push(getEntries().length);

		assert.deepStrictEqual(counts, [0, 0, 1, 0]);
	});

	test('standalone children retain independently scoped sync entries after their parent pane closes', () => {
		const parent = createSession('parent');
		const first = createSession('first-child');
		const second = createSession('second-child');
		const childPane = (session: ITestSessionWithChat): ITestSessionWithChat => ({
			...session, sessionId: parent.session.sessionId, resource: parent.session.resource, detachedChat: session.activeChat.get().resource,
		});
		const children = [childPane(first.session), childPane(second.session)];
		second.operations.set([{ ...second.operation, status: SessionChangesetOperationStatus.Disabled }], undefined);
		const { visibleSessions } = setup([parent.session, ...children]);
		const snapshot = () => [parent.session, ...children].map(session => getVisibleEntries(session).map(entry => entry.command.precondition === undefined));
		const before = snapshot();
		visibleSessions.set(children, undefined);
		assert.deepStrictEqual({ before, afterParentClose: snapshot() }, {
			before: [[true], [true], [false]], afterParentClose: [[], [true], [false]],
		});
	});

	test('only contributes a sync action for folder sessions', () => {
		const data = createSession('first');
		setup([data.session]);
		const counts = [getEntries().length];
		data.worktreePending.set(true, undefined);
		counts.push(getEntries().length);
		data.worktreePending.set(false, undefined);
		counts.push(getEntries().length);
		data.workspace.set(createWorkspace(0, 2, 'origin/main', { workTreeUri: URI.file('/worktrees/first') }), undefined);
		counts.push(getEntries().length);
		data.workspace.set(createWorkspace(0, 2, 'origin/main', { isVirtualWorkspace: true }), undefined);
		counts.push(getEntries().length);
		data.workspace.set(createWorkspace(0, 2), undefined);
		counts.push(getEntries().length);

		assert.deepStrictEqual(counts, [1, 0, 1, 0, 0, 1]);
	});

	test('registered sync shortcut focuses the control without synchronizing', () => {
		const data = createSession('first');
		const visibility = store.add(new SessionInputPickerVisibility());
		let runs = 0;
		const action = store.add(new Action(commandId, 'Sync Changes', undefined, true, async () => { runs++; }));
		const item = store.add(new SessionSyncChangesActionViewItem(action, {}, gridPaneHost(data.session), new class extends mock<ISessionsPartService>() { }(), visibility, new MockKeybindingService(), upcastPartial<IChatWidgetService>({})));
		const container = append(document.body, $('.action-item'));
		store.add(toDisposable(() => container.remove()));
		item.render(container);
		visibility.focusPicker('sync');
		assert.deepStrictEqual({ focused: document.activeElement === container.querySelector('.action-label'), runs, visible: visibility.visibility.get().sync }, { focused: true, runs: 0, visible: true });
	});

	test('disabled sync icon matches the count label color in every theme', () => {
		const data = createSession('first');
		const action = store.add(new Action(commandId, 'Sync Changes', undefined, false));
		const item = store.add(new SessionSyncChangesActionViewItem(action, {}, gridPaneHost(data.session), new class extends mock<ISessionsPartService>() { }(), store.add(new SessionInputPickerVisibility()), new MockKeybindingService(), upcastPartial<IChatWidgetService>({})));
		const root = append(document.body, $('.monaco-workbench.agent-sessions-workbench'));
		store.add(toDisposable(() => root.remove()));
		root.style.setProperty('--vscode-disabledForeground', 'rgb(128, 128, 128)');
		root.style.setProperty('--vscode-icon-foreground', 'rgb(240, 240, 240)');
		const widget = append(root, $('.new-chat-widget-container.revealed'));
		const bottom = append(widget, $('.new-chat-bottom-container'));
		const repository = append(bottom, $('.new-chat-repo-config-container'));
		const actionBar = append(repository, $('.monaco-action-bar'));
		const container = append(actionBar, $('.action-item'));
		item.render(container);
		const label = container.querySelector<HTMLElement>('.action-label')!;
		const icon = label.querySelector<HTMLElement>('.codicon')!;
		const counts = label.querySelector<HTMLElement>('span:not(.codicon)')!;
		const targetWindow = getWindow(root);
		const colors = [];
		for (const theme of ['vs', 'vs-dark', 'hc-black', 'hc-light']) {
			root.classList.add(theme);
			colors.push({
				theme,
				label: targetWindow.getComputedStyle(label).color,
				icon: targetWindow.getComputedStyle(icon).color,
				counts: targetWindow.getComputedStyle(counts).color,
			});
			root.classList.remove(theme);
		}

		assert.deepStrictEqual(colors, ['vs', 'vs-dark', 'hc-black', 'hc-light'].map(theme => ({
			theme, label: 'rgb(128, 128, 128)', icon: 'rgb(128, 128, 128)', counts: 'rgb(128, 128, 128)',
		})));
	});

	test('leaves the presentation untouched until the menu removes the completed sync action', async () => {
		const data = createSession('first');
		data.operations.set([{ ...data.operation, status: SessionChangesetOperationStatus.Running }], undefined);
		setup([data.session]);
		const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
		SessionIdContext.bindTo(contextKeyService).set(data.session.sessionId);
		SessionActiveChatResourceContext.bindTo(contextKeyService).set(data.session.activeChat.get().resource.toString());
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		const menuService = store.add(new MenuService(new class extends mock<ICommandService>() { }(), new MockKeybindingService(), store.add(new TestStorageService())));
		const menu = store.add(menuService.createMenu(Menus.NewSessionRepositoryConfig, contextKeyService, { eventDebounceDelay: 0 }));
		const item = store.add(new MutableDisposable<SessionSyncChangesActionViewItem>());
		const container = document.createElement('div');
		const renderMenu = () => {
			item.clear();
			container.replaceChildren();
			const action = menu.getActions().flatMap(([, actions]) => actions).find(action => action.id === commandId);
			if (action) {
				item.value = new SessionSyncChangesActionViewItem(action, {}, gridPaneHost(data.session), new class extends mock<ISessionsPartService>() { }(), store.add(new SessionInputPickerVisibility()), new MockKeybindingService(), upcastPartial<IChatWidgetService>({}));
				item.value.render(container);
			}
		};
		store.add(menu.onDidChange(renderMenu));
		renderMenu();
		const snapshot = () => ({ text: container.textContent, hasIcon: !!container.querySelector('.codicon') });
		const beforeCompletion = snapshot();
		const originalMarkup = container.innerHTML;
		const originalIcon = container.querySelector('.codicon');
		const removed = Event.toPromise(menu.onDidChange);
		data.workspace.set(createWorkspace(0, 0), undefined);
		const beforeMenuRemoval = snapshot();
		data.operations.set([], undefined);
		const presentationUnchanged = container.innerHTML === originalMarkup && container.querySelector('.codicon') === originalIcon;
		await removed;

		assert.deepStrictEqual({ beforeCompletion, beforeMenuRemoval, presentationUnchanged, afterRemoval: snapshot() }, {
			beforeCompletion: { text: '2\u2191', hasIcon: true },
			beforeMenuRemoval: { text: '2\u2191', hasIcon: true },
			presentationUnchanged: true,
			afterRemoval: { text: '', hasIcon: false },
		});
	});

	test('tracks changeset availability and enablement without rebuilding for label changes', () => {
		const data = createSession('first');
		const { visibleSessions, contribution } = setup([data.session]);
		const counts = [getEntries().length];
		data.operations.set([{ ...data.operation, status: SessionChangesetOperationStatus.Running, label: 'Updated label' }], undefined);
		const runningEntry = getEntries()[0];
		const disabledWhileRunning = runningEntry.command.precondition?.serialize();
		data.operations.set([{ ...data.operation, status: SessionChangesetOperationStatus.Running, label: 'Another label' }], undefined);
		const sameEntry = getEntries()[0] === runningEntry;
		data.operations.set([{ ...data.operation, status: SessionChangesetOperationStatus.Error }], undefined);
		const enabledAfterError = getEntries()[0].command.precondition === undefined;
		data.enabled.set(false, undefined);
		counts.push(getEntries().length);
		data.enabled.set(true, undefined);
		counts.push(getEntries().length);
		data.operations.set([{ ...data.operation, scopes: [SessionChangesetOperationScope.Resource] }], undefined);
		counts.push(getEntries().length);
		data.operations.set([data.operation], undefined);
		counts.push(getEntries().length);
		data.changesets.set([{ ...data.changeset, id: 'session' }], undefined);
		counts.push(getEntries().length);
		data.changesets.set([data.changeset], undefined);
		visibleSessions.set([undefined], undefined);
		counts.push(getEntries().length);
		visibleSessions.set([data.session], undefined);
		counts.push(getEntries().length);
		contribution.dispose();
		counts.push(getEntries().length);

		assert.deepStrictEqual({ sameEntry, disabledWhileRunning, enabledAfterError, counts, commandRemoved: !CommandsRegistry.getCommand(commandId) }, {
			sameEntry: true,
			disabledWhileRunning: 'false',
			enabledAfterError: true,
			counts: [1, 0, 1, 0, 1, 0, 0, 1, 0],
			commandRemoved: true,
		});
	});

	test('syncs the chat a composer\'s toolbar passes with its session, a provider session that carries no active chat', async () => {
		const data = createSession('composer');
		const { invoke } = setup([]);
		const session = upcastPartial<ISession>({ sessionId: data.session.sessionId, resource: data.session.resource, workspace: data.workspace, worktreePending: data.worktreePending });

		await invoke({ session, chat: data.session.activeChat.get() });

		assert.deepStrictEqual(data.invocations, [[AGENT_HOST_SYNC_CHANGESET_OPERATION_ID]]);
	});

	test('invokes the active session uncommitted changeset without command arguments or a resource target', async () => {
		const first = createSession('first');
		const second = createSession('second');
		const otherInvocations: string[] = [];
		second.changesets.set([upcastPartial<ISessionChangeset>({
			id: 'session',
			isEnabled: constObservable(true),
			isDefault: constObservable(true),
			operations: second.operations,
			invokeOperation: async id => { otherInvocations.push(id); },
		}), second.changeset], undefined);
		const { invoke, activeSession } = setup([first.session, second.session]);
		activeSession.set(second.session, undefined);
		await invoke();

		assert.deepStrictEqual({ first: first.invocations, second: second.invocations, other: otherInvocations }, {
			first: [],
			second: [[AGENT_HOST_SYNC_CHANGESET_OPERATION_ID]],
			other: [],
		});
	});

	test('revalidates missing, disabled and running operations before invocation', async () => {
		const data = createSession('first');
		const { invoke, activeSession } = setup([data.session]);
		for (const status of [SessionChangesetOperationStatus.Disabled, SessionChangesetOperationStatus.Running]) {
			data.operations.set([{ ...data.operation, status }], undefined);
			await assert.rejects(invoke(), /no longer available/);
		}
		data.operations.set([], undefined);
		await assert.rejects(invoke(), /no longer available/);
		data.operations.set([data.operation], undefined);
		data.enabled.set(false, undefined);
		await assert.rejects(invoke(), /no longer available/);
		data.enabled.set(true, undefined);
		data.worktreePending.set(true, undefined);
		await assert.rejects(invoke(), /no longer available/);
		data.worktreePending.set(false, undefined);
		data.workspace.set(createWorkspace(0, 2, 'origin/main', { workTreeUri: URI.file('/worktrees/first') }), undefined);
		await assert.rejects(invoke(), /no longer available/);
		data.workspace.set(createWorkspace(0, 2, 'origin/main', { isVirtualWorkspace: true }), undefined);
		await assert.rejects(invoke(), /no longer available/);
		data.workspace.set(createWorkspace(0, 2), undefined);
		activeSession.set(undefined, undefined);
		await assert.rejects(invoke(), /no longer available/);
		assert.deepStrictEqual(data.invocations, []);
	});

	test('allows retries, reports operation failures and propagates them', async () => {
		const data = createSession('first');
		const failures = [new Error('Sync failed'), new CancellationError()];
		data.operations.set([{ ...data.operation, status: SessionChangesetOperationStatus.Error }], undefined);
		const { invoke, reportedErrors } = setup([data.session]);
		for (const failure of failures) {
			data.changesets.set([{ ...data.changeset, invokeOperation: async () => { throw failure; } }], undefined);
			await assert.rejects(invoke(), error => error === failure);
		}
		assert.deepStrictEqual(reportedErrors, [failures[0]]);
	});

	test('does not fall back to the active session when the originating session is unavailable', async () => {
		const first = createSession('first');
		const second = createSession('second');
		const { invoke } = setup([second.session, first.session]);
		await assert.rejects(invoke({ session: undefined }), /no longer available/);
		first.operations.set([], undefined);
		await assert.rejects(invoke({ session: first.session }), /no longer available/);

		assert.deepStrictEqual({ first: first.invocations, second: second.invocations }, { first: [], second: [] });
	});

	test('uses the supplied menu action with menu-owned enablement and captures its session before command activation', async () => {
		const first = createSession('first');
		const second = createSession('second');
		second.operations.set([{ ...second.operation, description: undefined }], undefined);
		const { invoke, getFactory, activeSession } = setup([first.session, second.session]);
		const session = observableValue<ITestSessionWithChat | undefined>('session', second.session);
		const activation = new DeferredPromise<void>();
		const commandArguments: unknown[][] = [];
		const commandService = new class extends mock<ICommandService>() {
			override async executeCommand<T>(_id: string, ...args: unknown[]): Promise<T | undefined> {
				commandArguments.push(args);
				await activation.p;
				await invoke(...args);
				return undefined;
			}
		}();
		const contextKeyService = store.add(new ContextKeyService(new TestConfigurationService()));
		SessionIdContext.bindTo(contextKeyService).set(second.session.sessionId);
		SessionActiveChatResourceContext.bindTo(contextKeyService).set(second.session.activeChat.get().resource.toString());
		IsSessionsWindowContext.bindTo(contextKeyService).set(true);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		const menuService = store.add(new MenuService(commandService, new MockKeybindingService(), store.add(new TestStorageService())));
		const menu = store.add(menuService.createMenu(Menus.NewSessionRepositoryConfig, contextKeyService, { eventDebounceDelay: 0 }));
		const scopedInstantiationService = store.add(new TestInstantiationService());
		scopedInstantiationService.stub(ISessionHost, hostOf(SessionHostKind.Pane, session));
		scopedInstantiationService.stub(ISessionInputPickerVisibility, store.add(new SessionInputPickerVisibility()));
		scopedInstantiationService.stub(IKeybindingService, new MockKeybindingService());
		scopedInstantiationService.stub(IChatWidgetService, upcastPartial<IChatWidgetService>({}));
		scopedInstantiationService.stub(ISessionsPartService, new class extends mock<ISessionsPartService>() { }());
		const container = document.createElement('div');
		const item = store.add(new MutableDisposable<SessionSyncChangesActionViewItem>());
		const actionRunner = store.add(new ActionRunner());
		const renderMenu = () => {
			const action = menu.getActions({ get arg() { return { session: session.get(), chat: session.get()?.activeChat.get() }; } }).flatMap(([, actions]) => actions).find(action => action.id === commandId)!;
			assert.ok(action instanceof MenuItemAction);
			const viewItem = getFactory()(action, {}, scopedInstantiationService, 0)!;
			assert.ok(viewItem instanceof SessionSyncChangesActionViewItem);
			assert.strictEqual(viewItem.action, action);
			item.value = viewItem;
			viewItem.actionRunner = actionRunner;
			container.replaceChildren();
			viewItem.render(container);
			return action;
		};
		store.add(menu.onDidChange(() => renderMenu()));
		const action = renderMenu();
		const label = () => container.querySelector<HTMLElement>('.action-label')!;
		const snapshot = () => ({
			text: label().textContent,
			enabled: item.value!.action.enabled,
			busy: label().getAttribute('aria-busy'),
			disabled: label().getAttribute('aria-disabled'),
			spinning: !!label().querySelector('.codicon-modifier-spin'),
			icon: !!label().querySelector('.codicon-sync'),
			ariaLabel: label().getAttribute('aria-label'),
		});
		const idle = snapshot();
		const runningMenuChanged = Event.toPromise(menu.onDidChange);
		second.operations.set([{ ...second.operation, status: SessionChangesetOperationStatus.Running }], undefined);
		await runningMenuChanged;
		const running = snapshot();
		const retryMenuChanged = Event.toPromise(menu.onDidChange);
		second.operations.set([{ ...second.operation, description: undefined, status: SessionChangesetOperationStatus.Error, label: 'Sync Changes 3' }], undefined);
		second.workspace.set(createWorkspace(0, 3), undefined);
		await retryMenuChanged;
		const retry = snapshot();
		activeSession.set(second.session, undefined);
		const completed = Event.toPromise(actionRunner.onDidRun);
		label().click();
		session.set(first.session, undefined);
		activeSession.set(first.session, undefined);
		await activation.complete();
		await completed;
		await item.value!.action.run();

		assert.deepStrictEqual({
			idle, running, retry, first: first.invocations, second: second.invocations,
			menuAction: { label: action.label, tooltip: action.tooltip, enabled: action.enabled },
			commandArguments,
		}, {
			idle: { text: '2\u2191', enabled: true, busy: 'false', disabled: null, spinning: false, icon: true, ariaLabel: 'Push 2 commits to origin/main' },
			running: { text: '2\u2191', enabled: false, busy: 'true', disabled: 'true', spinning: true, icon: true, ariaLabel: 'Synchronizing Changes...' },
			retry: { text: '3\u2191', enabled: true, busy: 'false', disabled: null, spinning: false, icon: true, ariaLabel: 'Push 3 commits to origin/main' },
			first: [[AGENT_HOST_SYNC_CHANGESET_OPERATION_ID]],
			second: [[AGENT_HOST_SYNC_CHANGESET_OPERATION_ID]],
			menuAction: { label: 'Sync Changes', tooltip: '', enabled: true },
			commandArguments: [[{ session: second.session, chat: second.session.activeChat.get() }], [{ session: first.session, chat: first.session.activeChat.get() }]],
		});
	});

	test('renders incoming and outgoing counts from repository state without parsing the operation label', () => {
		const data = createSession('first');
		data.operations.set([{ ...data.operation, description: undefined, label: 'Localized sync operation' }], undefined);
		const action = store.add(new Action(commandId, 'Sync Changes'));
		const item = store.add(new SessionSyncChangesActionViewItem(action, {}, gridPaneHost(data.session), new class extends mock<ISessionsPartService>() { }(), store.add(new SessionInputPickerVisibility()), new MockKeybindingService(), upcastPartial<IChatWidgetService>({})));
		const container = document.createElement('div');
		item.render(container);
		const labels = [];
		for (const workspace of [createWorkspace(1, 0), createWorkspace(0, 2), createWorkspace(1, 2), createWorkspace(0, 0), createWorkspace(), undefined]) {
			data.workspace.set(workspace, undefined);
			labels.push(container.textContent);
		}

		assert.deepStrictEqual({ labels, ariaLabel: container.querySelector('.action-label')!.getAttribute('aria-label') }, {
			labels: ['1\u2193', '2\u2191', '1\u2193 2\u2191', '1\u2193 2\u2191', '1\u2193 2\u2191', '1\u2193 2\u2191'],
			ariaLabel: 'Pull 1 and push 2 commits between origin/main',
		});
	});

	test('matches the Git sync hover and accessible label as counts and upstream change', () => {
		const data = createSession('first');
		const action = store.add(new Action(commandId, 'Sync Changes'));
		const item = store.add(new SessionSyncChangesActionViewItem(action, {}, gridPaneHost(data.session), new class extends mock<ISessionsPartService>() { }(), store.add(new SessionInputPickerVisibility()), new MockKeybindingService(), upcastPartial<IChatWidgetService>({})));
		const container = document.createElement('div');
		item.render(container);
		const label = container.querySelector<HTMLElement>('.action-label')!;
		const hovers = [];
		for (const workspace of [
			createWorkspace(1, 0),
			createWorkspace(3, 0),
			createWorkspace(0, 1),
			createWorkspace(1, 2),
			createWorkspace(2, 0, 'upstream/feature/test'),
			createWorkspace(0, 0),
			createWorkspace(1, 0, ''),
			undefined,
		]) {
			data.workspace.set(workspace, undefined);
			hovers.push(label.getAttribute('aria-label'));
		}

		assert.deepStrictEqual(hovers, [
			'Pull 1 commits from origin/main',
			'Pull 3 commits from origin/main',
			'Push 1 commits to origin/main',
			'Pull 1 and push 2 commits between origin/main',
			'Pull 2 commits from upstream/feature/test',
			'Pull 2 commits from upstream/feature/test',
			'Synchronize Changes',
			'Synchronize Changes',
		]);
	});

	/** Removes the focused action of a sync button in the host `hostOf` makes for a session, and reports where focus went. */
	function focusAfterRemovingAction(hostOfSession: (session: ITestSessionWithChat) => ISessionHost, removeAction: (data: ReturnType<typeof createSession>) => void) {
		const data = createSession('first');
		const action = store.add(new Action(commandId, 'Sync Changes'));
		const widget = document.createElement('div');
		widget.className = 'new-chat-widget-container';
		const input = document.createElement('textarea');
		input.setAttribute('role', 'textbox');
		const focused: string[] = [];
		const sessionsPartService = new class extends mock<ISessionsPartService>() {
			override focusViewOfHost(host: ISessionHost) {
				focused.push(`grid pane of ${host.session.get()?.sessionId}`);
				input.focus();
			}
		}();
		const chatWidgetService = upcastPartial<IChatWidgetService>({
			getWidgetBySessionResource: resource => upcastPartial<IChatWidget>({ focusInput: () => { focused.push(`input of ${resource.toString()}`); input.focus(); } }),
		});
		const item = store.add(new SessionSyncChangesActionViewItem(action, {}, hostOfSession(data.session), sessionsPartService, store.add(new SessionInputPickerVisibility()), new MockKeybindingService(), chatWidgetService));
		const container = document.createElement('div');
		widget.append(input, container);
		document.body.append(widget);
		store.add(toDisposable(() => widget.remove()));
		item.render(container);
		item.focus();
		removeAction(data);
		item.dispose();
		return { inputFocused: document.activeElement === input, focused, chat: data.session.activeChat.get().resource.toString() };
	}

	for (const [name, removeAction] of [
		['is removed', (data: ReturnType<typeof createSession>) => data.operations.set([], undefined)],
		['no longer applies', (data: ReturnType<typeof createSession>) => data.worktreePending.set(true, undefined)],
	] as const) {
		test(`returns keyboard focus to its grid pane when the focused action ${name}`, () => {
			const result = focusAfterRemovingAction(session => gridPaneHost(session), removeAction);
			assert.deepStrictEqual({ inputFocused: result.inputFocused, focused: result.focused }, { inputFocused: true, focused: ['grid pane of first'] });
		});
	}

	test('in a pane of a real grid, whose host shows the provider\'s session object, returns keyboard focus to that pane\'s view when the focused action is removed', () => {
		// Regressed in B8 (the host's session became the provider's object while the part found views by the grid's view of
		// the session), fixed in D13a: the part focuses the view of the button's own host.
		const { part, content } = createSessionsPartTestHarness(store);
		const data = createSession('first');
		const base = createTestActiveSession('first');
		const chat: IChat = { ...base.mainChat.get(), changesets: data.changesets, workspace: data.workspace };
		const session: ISession = { ...base, workspace: data.workspace, worktreePending: data.worktreePending, chats: constObservable([chat]), mainChat: constObservable(chat) };
		const grid = store.add(new VisibleSessions(candidate => candidate.mainChat.get(), () => [], () => [], () => { }, new class extends mock<IUriIdentityService>() {
			override readonly extUri = extUriBiasedIgnorePathCase;
		}));
		grid.restoreGrid([{ session, sticky: false }], 0);
		content.updatePanes(grid.panes.get(), grid.activePane.get(), grid.getRenderedGridSlots());
		part.layout(800, 600, 0, 0);
		const view = content.getViewOfPane(grid.panes.get()[0])!;
		const action = store.add(new Action(commandId, 'Sync Changes'));
		const sessionsPartService = upcastPartial<ISessionsPartService>({ focusViewOfHost: host => content.focusViewOfHost(host) });
		const chatWidgetService = upcastPartial<IChatWidgetService>({ getWidgetBySessionResource: () => undefined });
		const item = store.add(new SessionSyncChangesActionViewItem(action, {}, view.host, sessionsPartService, store.add(new SessionInputPickerVisibility()), new MockKeybindingService(), chatWidgetService));
		const container = document.createElement('div');
		document.body.append(container);
		store.add(toDisposable(() => container.remove()));
		item.render(container);
		item.focus();
		const shown = { hostSession: view.host.session.get() === session, buttonFocused: container.contains(document.activeElement) };

		data.operations.set([], undefined);
		item.dispose();

		assert.deepStrictEqual({ shown, viewFocused: view.element.contains(document.activeElement) }, { shown: { hostSession: true, buttonFocused: true }, viewFocused: true });
	});

	test('in a chat editor whose session the main window\'s grid also shows, returns keyboard focus to the editor\'s chat input, not the grid', () => {
		const result = focusAfterRemovingAction(session => gridPaneHost(session, true), data => data.operations.set([], undefined));
		assert.deepStrictEqual({ inputFocused: result.inputFocused, focused: result.focused }, { inputFocused: true, focused: [`input of ${result.chat}`] });
	});
});
