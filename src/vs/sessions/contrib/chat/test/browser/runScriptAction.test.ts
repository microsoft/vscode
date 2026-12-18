/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';

// Side-effect import to trigger module-level menu registrations.
// Only import runScriptAction which registers the Run dropdown submenu;
// avoid chat.contribution.js and sessionsTerminalContribution.js which
// bootstrap heavy workbench contributions and leak disposables from
// KeybindingsRegistry in this lightweight test context.
import { getPrimaryTask, RunScriptContribution, RunScriptDropdownMenuId } from '../../browser/runScriptAction.js';
import { timeout } from '../../../../../base/common/async.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { URI } from '../../../../../base/common/uri.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { IWorkbenchLayoutService } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { IFocusedSessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IChat, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsTasksService, ISessionTaskWithTarget } from '../../browser/sessionsTasksService.js';

const titleBarCenterRightMenu = MenuId.for('SessionsTitleBarCenterRight');

suite('RunScriptContribution', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('Run and F5 prefer regular tasks but still run a sole setup task', () => {
		const tasks: ISessionTaskWithTarget[] = [
			{ task: { label: 'install', runOptions: { runOn: 'worktreeCreated' } }, target: 'workspace' },
			{ task: { label: 'dev' }, target: 'workspace' },
		];
		assert.deepStrictEqual([
			getPrimaryTask(tasks.slice(0, 1), undefined, undefined)?.task.label,
			getPrimaryTask(tasks, undefined, undefined)?.task.label,
			getPrimaryTask(tasks, 'install', { label: 'install', target: 'workspace' })?.task.label,
		], ['install', 'dev', 'dev']);
	});

	test('the latest regular choice wins across pins, with a fallback for missing tasks', () => {
		const tasks: ISessionTaskWithTarget[] = [
			{ task: { label: 'dev' }, target: 'workspace' },
			{ task: { label: 'test' }, target: 'user' },
		];
		assert.deepStrictEqual([
			getPrimaryTask(tasks, 'test', { label: 'dev', target: 'workspace' })?.task.label,
			getPrimaryTask(tasks, 'test', { label: 'test', target: 'user' })?.task.label,
			getPrimaryTask(tasks, undefined, { label: 'test', target: 'user' })?.task.label,
			getPrimaryTask(tasks, 'test', { label: 'removed', target: 'workspace' })?.task.label,
			getPrimaryTask(tasks, 'removed', undefined)?.task.label,
		], ['dev', 'test', 'test', 'test', 'dev']);
	});

	test('a recent task retains its target while a label-only pin uses the first match', () => {
		const tasks: ISessionTaskWithTarget[] = [
			{ task: { label: 'dev', command: 'npm start' }, target: 'workspace' },
			{ task: { label: 'dev', command: 'npm run preview' }, target: 'user' },
		];
		assert.deepStrictEqual([
			getPrimaryTask(tasks, 'dev', undefined)?.task.command,
			getPrimaryTask(tasks, 'dev', { label: 'dev', target: 'user' })?.task.command,
		], ['npm start', 'npm run preview']);
	});

	test('contributes run dropdown to TitleBarCenterRight before Open in VS Code', () => {
		const items = MenuRegistry.getMenuItems(titleBarCenterRightMenu);

		const runAction = items.find(item => isISubmenuItem(item) && item.submenu.id === 'AgentSessionsRunScriptDropdown');

		assert.ok(runAction, 'run dropdown should be contributed to TitleBarCenterRight');
		assert.strictEqual(runAction.order, 6);
	});

	test('the dropdown\'s configure actions are registered once, statically: switching between sessions with different tasks leaves every menu alone', async () => {
		const store = new DisposableStore();
		const makeSession = (workingDirectory: URI | undefined) => ({ activeChat: constObservable({ workspace: constObservable({ folders: [{ root: URI.file('/r'), workingDirectory }] }) }) }) as unknown as ITestSessionWithChat;
		const withTasks = makeSession(URI.file('/r'));
		const withoutTasks = makeSession(undefined);
		const active = observableValue<ITestSessionWithChat | undefined>('active', withTasks);
		const tasksOf = (session: ITestSessionWithChat) => session === withTasks ? [{ task: { label: 'build', type: 'shell' }, target: 'workspace' }] as unknown as readonly ISessionTaskWithTarget[] : [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() { });
		instantiationService.stub(IFocusedSessionHostService, focusedSessionHostServiceOf(active));
		instantiationService.stub(ISessionsTasksService, new class extends mock<ISessionsTasksService>() {
			override getSessionTasks(chat: ISession | IChat) { return constObservable(tasksOf(chat === withTasks.activeChat.get() ? withTasks : withoutTasks)); }
			override getPinnedTaskLabel() { return constObservable(undefined); }
			override getLastRunTask() { return constObservable(undefined); }
			override getBrowserUrl() { return constObservable(undefined); }
			override getPinnedBrowser() { return constObservable(false); }
		});
		instantiationService.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() { override register() { return toDisposable(() => { }); } });
		instantiationService.stub(IKeybindingService, new class extends mock<IKeybindingService>() { });
		instantiationService.stub(IQuickInputService, new class extends mock<IQuickInputService>() { });
		instantiationService.stub(IWorkbenchLayoutService, new class extends mock<IWorkbenchLayoutService>() { });
		instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() { });
		instantiationService.stub(IChatWidgetService, new class extends mock<IChatWidgetService>() { });
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() { });
		const menuChanges: string[] = [];
		store.add(MenuRegistry.onDidChangeMenu(() => menuChanges.push('changed')));
		const dropdownItems = () => MenuRegistry.getMenuItems(RunScriptDropdownMenuId).filter(isIMenuItem).map(item => ({ id: item.command.id, group: item.group, order: item.order, when: item.when?.serialize() }));

		store.add(instantiationService.createInstance(RunScriptContribution));
		await timeout(0);
		const initialChanges = menuChanges.length;
		const before = dropdownItems();
		active.set(withoutTasks, undefined);
		active.set(withTasks, undefined);
		active.set(withoutTasks, undefined);
		await timeout(0);

		assert.deepStrictEqual({ items: before, same: dropdownItems(), menuChangesAfterSwitching: menuChanges.length - initialChanges }, {
			items: [
				{ id: 'workbench.action.agentSessions.configureDefaultRunAction', group: '1_configure', order: 0, when: undefined },
				{ id: 'workbench.action.agentSessions.generateRunAction', group: '1_configure', order: 1, when: undefined },
			],
			same: before,
			menuChangesAfterSwitching: 0,
		});
		store.dispose();
	});
});
