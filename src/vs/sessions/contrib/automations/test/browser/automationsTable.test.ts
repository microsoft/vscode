/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../base/browser/dom.js';
import { getFlatActionBarActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, isIMenuItem, MenuRegistry, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { Event as BaseEvent } from '../../../../../base/common/event.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { useFakeTimers } from 'sinon';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IChatModel, IChatRequestModel } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMissionControlEnvironmentService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IExtensionRemoteAgentHost, IExtensionRemoteAgentHostsService } from '../../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { getEntryAddress, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId, storeSSHRemoteAgentHostEntries } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IWSLCachedDistro, IWSLRemoteAgentHostService, WSL_ADDRESS_PREFIX } from '../../../../../platform/agentHost/common/wslRemoteAgentHost.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING, CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationDescriptor } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationCatalogueState, AutomationMutationGuard, IAutomationService, IGuardedAutomationUpdateResult, IUpdateAutomationOptions } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { IAutomationDialogService, IShowAutomationDialogOptions } from '../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { IAutomationRunner, IAutomationRunDispatch, IAutomationRunOperation } from '../../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { AgentsWindowMenus } from '../../../../browser/agentsWindowMenus.js';
import { AutomationsModalCommands } from '../../browser/automationsModalActions.js';
import { AutomationCommands } from '../../browser/automationCommands.js';
import { AutomationsModalWidget } from '../../browser/automationsModalWidget.js';
import { TableAutomationService, TableEnvironmentService, TableExtensionRemoteHostsService, TableRemoteService, TableWslService, tableAutomation, setupModalHistoryServices } from './automationsTableTestUtils.js';
import { createDragEvent, fileDataTransfer, ProtectedModeDataTransfer } from './automationDragTestUtils.js';
import { createTestSession } from '../../../sessions/test/browser/sessionsListTestUtils.js';
import { SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { AutomationDisableConditionKind } from '../../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { SessionItemIsAutomationContext, SessionItemIsInSessionsListContext } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { SessionIsArchivedContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID, OPEN_REMOTES_EDITOR_COMMAND_ID, SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';

suite('Automations modal table', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	class TestAutomationsModalWidget extends AutomationsModalWidget {
		localizeEnabledLabels(): void {
			for (let index = 0; index < this.table.length; index++) {
				const row = this.table.row(index);
				Object.assign(row, { enabled: row.automation.enabled ? 'Aktiviert' : 'Deaktiviert' });
			}
		}
	}

	function setup(applyCommand = false, initialAutomations?: readonly IAutomationDescriptor[], remotes: readonly IRemoteAgentHostEntry[] = []) {
		const container = dom.append(dom.getActiveDocument().body, dom.$('div'));
		container.style.width = '1100px';
		container.style.height = '560px';
		store.add(toDisposable(() => container.remove()));
		const services = workbenchInstantiationService(undefined, store);
		const historyServices = setupModalHistoryServices(services, store);
		const updates: { id: string; patch: IUpdateAutomationOptions; expected: IAutomationDescriptor }[] = [];
		const automations = new class extends TableAutomationService {
			override readonly historyState = observableValue<AutomationCatalogueState>(this, 'ready');
			override readonly isRefreshing = observableValue(this, false);
			conflict = false;
			override async updateAutomationIfUnchanged(id: string, patch: IUpdateAutomationOptions, expected: IAutomationDescriptor, guard?: AutomationMutationGuard): Promise<IGuardedAutomationUpdateResult> {
				guard?.();
				updates.push({ id, patch, expected });
				return this.conflict ? { kind: 'conflict', current: expected } : { kind: 'updated', automation: expected };
			}
		}();
		if (initialAutomations) {
			automations.automations.set(initialAutomations, undefined);
		}
		const commands: { id: string; args: readonly unknown[] }[] = [];
		const contextMenus: IContextMenuMenuDelegate[] = [];
		services.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuMenuDelegate): void { contextMenus.push(delegate); }
		}());
		services.stub(IAutomationService, automations);
		const editDialogs: IShowAutomationDialogOptions[] = [];
		const failures = { edit: false };
		services.stub(IAutomationDialogService, new class extends mock<IAutomationDialogService>() {
			override async showAutomationDialog(options: IShowAutomationDialogOptions): Promise<undefined> {
				editDialogs.push(options);
				if (failures.edit) {
					await Promise.resolve();
					throw new Error('Edit failed asynchronously');
				}
				return undefined;
			}
		}());
		const errors: string[] = [];
		services.stub(IDialogService, new class extends mock<IDialogService>() {
			override async error(message: string, detail?: string): Promise<void> { errors.push(`${message} ${detail ?? ''}`); }
			override async info(message: string): Promise<void> { errors.push(message); }
		}());
		const runs: IAutomationDescriptor[] = [];
		const dispatch: { result: Promise<IAutomationRunDispatch> } = { result: Promise.resolve({ kind: 'accepted' }) };
		services.stub(IAutomationRunner, new class extends mock<IAutomationRunner>() {
			override runOnce(automation: IAutomationDescriptor): IAutomationRunOperation {
				runs.push(automation);
				return { whenDispatched: dispatch.result, whenCompleted: Promise.resolve() };
			}
		}());
		services.stub(IRemoteAgentHostService, new TableRemoteService(remotes));
		services.stub(IMissionControlEnvironmentService, new TableEnvironmentService());
		const extensionHosts = observableValue<readonly IExtensionRemoteAgentHost[]>('extensionHosts', []);
		services.stub(IExtensionRemoteAgentHostsService, new TableExtensionRemoteHostsService(extensionHosts));
		const wslDistros: IWSLCachedDistro[] = [];
		services.stub(IWSLRemoteAgentHostService, new TableWslService(wslDistros));
		const configurationService = new TestConfigurationService({ chat: { automations: { enabled: true, cloud: { enabled: true } } } });
		services.stub(IConfigurationService, configurationService);
		const contextKeyService = store.add(services.createInstance(ContextKeyService));
		services.stub(IContextKeyService, contextKeyService);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(true);
		services.stub(ICommandService, new class extends mock<ICommandService>() {
			override readonly onWillExecuteCommand = BaseEvent.None;
			override readonly onDidExecuteCommand = BaseEvent.None;
			override async executeCommand<T>(id: string, ...args: readonly unknown[]): Promise<T> {
				commands.push({ id, args });
				if ([AutomationsModalCommands.createWithAgent.id, AutomationsModalCommands.run.id, AutomationCommands.edit.id, AutomationCommands.run.id, AutomationCommands.showSharedByOthers.id].includes(id)) {
					const result: unknown = await services.invokeFunction(CommandsRegistry.getCommand(id)!.handler, ...args);
					return result as T;
				}
				if (applyCommand && (id === 'sessions.automations.disable' || id === 'sessions.automations.enable')) {
					const automation = args[0] as IAutomationDescriptor;
					automations.automations.set(automations.automations.get().map(item => item.id === automation.id ? { ...item, enabled: id === 'sessions.automations.enable' } : item), undefined);
				}
				return undefined as T;
			}
		}());
		const menuService = store.add(services.createInstance(MenuService));
		services.stub(IMenuService, menuService);
		let agentDrafts = 0;
		const openedRuns: string[] = [];
		const widget = store.add(services.createInstance(TestAutomationsModalWidget, container, async () => { agentDrafts++; }, async resource => { openedRuns.push(resource.toString()); }));
		widget.layout();
		const click = (label: string) => {
			const button = [...container.querySelectorAll<HTMLElement>('.monaco-button')].find(button => button.textContent === label || button.getAttribute('aria-label') === label);
			assert.ok(button, label);
			button.click();
		};
		const clickCategory = (category: string) => {
			const item = container.querySelector<HTMLElement>(`.automations-modal-nav-item[data-category="${category}"]`);
			assert.ok(item, category);
			item.click();
		};
		const names = () => [...container.querySelectorAll('.automations-modal-table .monaco-list-row')].map(row => row.querySelector('.automations-modal-cell')?.textContent);
		const filter = (state: 'enabled' | 'disabled' | 'all') => {
			const segment = container.querySelector<HTMLElement>(`.automations-modal-segment[data-filter="${state}"]`);
			assert.ok(segment, state);
			segment.click();
		};
		const sortBy = (label: string) => {
			const header = [...container.querySelectorAll<HTMLElement>('.automations-modal-sort-header')].find(header => header.textContent === label);
			assert.ok(header, label);
			header.click();
		};
		const openContextMenu = (index: number) => {
			const row = container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-list-row')[index];
			assert.ok(row);
			contextMenus.length = 0;
			row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
			const contextMenu = contextMenus.at(-1);
			assert.ok(contextMenu);
			assert.ok(contextMenu.menuId && contextMenu.contextKeyService);
			return {
				...contextMenu,
				getActions: () => getFlatActionBarActions(menuService.getMenuActions(contextMenu.menuId!, contextMenu.contextKeyService!, contextMenu.menuActionOptions)),
			};
		};
		return { container, widget, automations, commands, configurationService, contextKeyService, menuService, contextMenus, editDialogs, updates, errors, runs, click, clickCategory, names, filter, sortBy, openContextMenu, historyServices, openedRuns, failures, dispatch, agentDrafts: () => agentDrafts, extensionHosts, wslDistros, storageService: services.get(IStorageService) };
	}

	const remoteRecoveries = ['Reconnect it in Manage Remotes, or select Refresh to check again.', 'Reconnect remotes in Manage Remotes, or select Refresh to check again.', 'Select Refresh to check again.'];

	/** Turns on remote management, which Manage Remotes needs. */
	async function enableRemoteManagement(configurationService: TestConfigurationService): Promise<void> {
		const settings = [RemoteAgentHostsEnabledSettingId, ENVIRONMENT_PICKER_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING];
		for (const setting of settings) {
			await configurationService.setUserConfiguration(setting, true);
		}
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => settings.includes(key),
			affectedKeys: new Set(settings),
			change: { keys: settings, overrides: [] },
			source: ConfigurationTarget.USER,
		});
	}

	/** Reports the hosts as disconnected and returns the top bar's items, its visible Manage Remotes and its recovery sentence. */
	function disconnectHosts({ container, widget, automations }: ReturnType<typeof setup>, ...hosts: readonly { readonly name: string; readonly address: string }[]) {
		automations.unavailableProviders.set(hosts.map(host => ({ id: `agenthost-${agentHostAuthority(host.address)}`, label: host.name, unavailableReasonCode: 'disconnected' })), undefined);
		return {
			items: [...container.querySelectorAll('.automations-modal-topbar-status-item')].map(item => item.textContent),
			manageRemotes: [...container.querySelectorAll<HTMLElement>('.automations-modal-topbar-status-link')].filter(link => link.getClientRects().length > 0).length,
			recovery: widget.getAccessibilityContent().split('\n').find(line => remoteRecoveries.includes(line)),
		};
	}

	test('row context menu deletes the clicked automation through the existing guarded command', async () => {
		const { container, automations, commands, openContextMenu } = setup();
		const menu = openContextMenu(1);
		const actions = await menu.getActions();
		const action = actions.at(-1);
		assert.ok(action);
		await action.run();
		assert.deepStrictEqual({
			actions: actions.map(action => ({ id: action.id, enabled: action.enabled })),
			command: commands[0]?.id,
			automation: (commands[0]?.args[0] as IAutomationDescriptor).id,
			focused: container.querySelector('.monaco-list-row.focused')?.textContent?.includes('Bravo daily'),
			definitions: automations.automations.get().length,
		}, {
			actions: [{ id: AutomationsModalCommands.run.id, enabled: true }, { id: 'vs.actions.separator', enabled: false }, { id: 'sessions.automations.disable', enabled: true }, { id: 'vs.actions.separator', enabled: false }, { id: AutomationCommands.duplicate.id, enabled: true }, { id: AutomationCommands.export.id, enabled: true }, { id: 'vs.actions.separator', enabled: false }, { id: AutomationCommands.edit.id, enabled: true }, { id: 'sessions.automations.delete', enabled: true }],
			command: 'sessions.automations.delete', automation: 'bravo', focused: true, definitions: 3,
		});
	});

	test('Send Later hides scheduled chats before and after dispatch', async () => {
		const { configurationService, automations, names } = setup();
		await configurationService.setUserConfiguration(SESSIONS_SEND_LATER_ENABLED_SETTING, true);
		automations.automations.set([
			tableAutomation('regular', 'Regular'),
			tableAutomation('pending', 'Pending chat', { purpose: 'scheduledChat' }),
			tableAutomation('sent', 'Sent chat', { purpose: 'scheduledChat', oneTimeDispatchedAt: '2026-02-02T00:00:00Z' }),
		], undefined);
		const hidden = names();
		await configurationService.setUserConfiguration(SESSIONS_SEND_LATER_ENABLED_SETTING, false);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === SESSIONS_SEND_LATER_ENABLED_SETTING,
			affectedKeys: new Set([SESSIONS_SEND_LATER_ENABLED_SETTING]),
			change: { keys: [SESSIONS_SEND_LATER_ENABLED_SETTING], overrides: [] },
			source: ConfigurationTarget.USER,
		});
		assert.deepStrictEqual({ hidden, shown: names() }, {
			hidden: ['Regular'], shown: ['Pending chat', 'Regular', 'Sent chat'],
		});
	});

	test('row context menu reflects provider mutation capabilities', async () => {
		const { automations, openContextMenu, filter } = setup();
		automations.mutable = false;
		automations.runnable = false;
		filter('all');
		const actions = await openContextMenu(2).getActions();
		assert.deepStrictEqual(actions.filter(action => action.id !== 'vs.actions.separator').map(action => ({ id: action.id, enabled: action.enabled })), [
			{ id: AutomationsModalCommands.run.id, enabled: false },
			{ id: 'sessions.automations.enable', enabled: false },
			{ id: AutomationCommands.duplicate.id, enabled: true },
			{ id: AutomationCommands.edit.id, enabled: false },
			{ id: 'sessions.automations.delete', enabled: false },
		]);
	});

	test('empty modal owns its creation buttons without the cards contribution', async () => {
		const { container, agentDrafts } = setup(false, []);
		const create = container.querySelector<HTMLAnchorElement>('.automations-modal-actions .chat-pill-button');
		assert.ok(create);
		create.click();
		await Promise.resolve();
		assert.deepStrictEqual({
			label: create.textContent,
			agentDrafts: agentDrafts(),
			cardsClass: container.querySelector('.custom-view-header-actions'),
			rowCount: container.querySelectorAll('.monaco-list-row').length,
		}, { label: 'Create with Agent', agentDrafts: 1, cardsClass: null, rowCount: 0 });
	});

	test('row details use the invoking modal and follow authoritative removal', () => {
		const first = setup();
		const second = setup();
		first.container.querySelectorAll<HTMLElement>('.monaco-list-row')[1].click();
		const detail = first.container.querySelector<HTMLElement>('.automations-modal-detail')!;
		const shown = { visible: !detail.hidden, name: detail.querySelector('h3')?.textContent, otherHidden: second.container.querySelector<HTMLElement>('.automations-modal-detail')!.hidden };
		first.automations.automations.set(first.automations.automations.get().filter(automation => automation.id !== 'bravo'), undefined);
		assert.deepStrictEqual({ shown, hiddenAfterRemoval: detail.hidden }, { shown: { visible: true, name: 'Bravo daily', otherHidden: true }, hiddenAfterRemoval: true });
	});

	test('details history filters exact automation identity, switches scope and opens the exact run session', async () => {
		const { container, automations, historyServices, openedRuns, widget } = setup();
		const first = createTestSession('Alpha run', { resourceId: 'local/run', status: SessionStatus.Completed }).session;
		const other = createTestSession('Bravo run', { resourceId: 'remote/run', status: SessionStatus.Completed }).session;
		historyServices.sessions.sessions = [first, other];
		automations.runs.set([
			{ id: 'one', automationId: 'alpha', sessionResource: first.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' },
			{ id: 'one-continued', automationId: 'alpha', sessionResource: first.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T12:00:00Z' },
			{ id: 'two', automationId: 'bravo', sessionResource: other.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T11:00:00Z' },
		], undefined);
		const rows = () => container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-list-row');
		rows()[0].click();
		const history = () => [...container.querySelectorAll('.automations-modal-history .session-title')].map(element => element.textContent);
		const firstScope = history();
		const accessible = widget.getAccessibilityContent();
		rows()[1].click();
		const secondScope = history();
		container.querySelector<HTMLElement>('.automations-modal-history .monaco-list-row')!.click();
		await Promise.resolve();
		await Promise.resolve();
		const globalMarkAllRead = container.querySelector('.automations-modal-history .automations-mark-all-read');
		container.querySelector<HTMLElement>('.automations-modal-history .monaco-list')!.focus();
		automations.automations.set(automations.automations.get().filter(automation => automation.id !== 'bravo'), undefined);
		assert.deepStrictEqual({
			firstScope, secondScope, openedRuns,
			accessibleSelected: accessible.includes('Alpha run'),
			accessibleOther: accessible.includes('Bravo run'),
			globalMarkAllRead,
			historyRemoved: container.querySelector('.automations-modal-history') === null,
			focusRestored: dom.getActiveElement() === container.querySelector('input'),
		}, { firstScope: ['Alpha run'], secondScope: ['Bravo run'], openedRuns: [other.resource.toString()], accessibleSelected: true, accessibleOther: false, globalMarkAllRead: null, historyRemoved: true, focusRestored: true });
	});

	test('selected history reveals pages reactively and resets when switching or reopening details', () => {
		const { container, automations, historyServices, click, widget } = setup();
		const sessions = Array.from({ length: 31 }, (_, index) => createTestSession(`Alpha ${index}`, {
			resourceId: `modal-history-${index}`, status: SessionStatus.Completed,
		}).session);
		historyServices.sessions.sessions = sessions;
		automations.runs.set(sessions.map((session, index) => ({
			id: `run-${index}`, automationId: 'alpha', sessionResource: session.resource,
			status: 'completed', trigger: 'manual', startedAt: new Date(Date.UTC(2026, 1, 1, 12, 31 - index)).toISOString(),
		})), undefined);
		const open = () => container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		const rows = () => container.querySelectorAll('.automations-modal-history .session-title').length;
		open();
		const initial = rows();
		const includesOlderAccessibleHistory = widget.getAccessibilityContent().includes('Alpha 30');
		const more = container.querySelector<HTMLElement>('.automations-modal-history .automations-history-show-more')!;
		const moreLabel = more.getAttribute('aria-label');
		more.click();
		const secondPage = rows();
		container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-list-row')[1].click();
		open();
		const afterSwitch = rows();
		container.querySelector<HTMLElement>('.automations-modal-history .automations-history-show-more')!.click();
		const currentMore = container.querySelector<HTMLElement>('.automations-modal-history .automations-history-show-more')!;
		currentMore.click();
		const lastPage = { count: rows(), moreHidden: currentMore.style.display === 'none' };
		click('Close Details');
		open();
		assert.deepStrictEqual({ initial, moreLabel, secondPage, afterSwitch, lastPage, reopened: rows(), includesOlderAccessibleHistory }, {
			initial: 10, moreLabel: 'Show more sessions, 21 remaining', secondPage: 30, afterSwitch: 10, lastPage: { count: 31, moreHidden: true }, reopened: 10, includesOlderAccessibleHistory: true,
		});
	});

	test('selected details expose the prompt and read-only reason in Accessible View', () => {
		const { container, widget, click } = setup(false, [tableAutomation('alpha', 'Alpha', { prompt: 'Selected instructions', readOnlyReason: 'Provider disconnected' })]);
		container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		const selected = widget.getAccessibilityContent();
		click('Close Details');
		assert.deepStrictEqual({
			prompt: selected.includes('Selected instructions'), reason: selected.includes('Provider disconnected'),
			closed: widget.getAccessibilityContent().includes('Selected instructions'),
		}, { prompt: true, reason: true, closed: false });
	});

	test('asynchronous edit failures retain the original error', async () => {
		const { failures, errors, openContextMenu } = setup();
		failures.edit = true;
		await openContextMenu(0).getActions().find(action => action.id === AutomationCommands.edit.id)!.run();
		assert.deepStrictEqual(errors, ['Failed to update automation. Edit failed asynchronously']);
	});

	test('repeated Run is guarded until dispatch settles and permits retry after failure', async () => {
		const { dispatch, runs, errors, openContextMenu } = setup();
		const pending = new DeferredPromise<IAutomationRunDispatch>();
		dispatch.result = pending.p;
		const menu = openContextMenu(0);
		const action = menu.getActions().find(action => action.id === AutomationsModalCommands.run.id)!;
		const first = action.run(menu.getActionsContext!());
		await action.run(menu.getActionsContext!());
		const pendingRequests = runs.length;
		await pending.error(new Error('Dispatch failed asynchronously'));
		await first;
		dispatch.result = Promise.resolve({ kind: 'accepted' });
		await action.run(menu.getActionsContext!());
		assert.deepStrictEqual({ pendingRequests, total: runs.length, errors }, {
			pendingRequests: 1, total: 2, errors: ['Failed to run automation. Dispatch failed asynchronously'],
		});
	});

	test('catalogue refresh repeats while visible, waits for in-flight work and stops on disposal', async () => {
		const clock = useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const { automations, widget } = setup();
			await clock.tickAsync(0);
			const initial = automations.refreshCalls;
			await clock.tickAsync(60_000);
			const periodic = automations.refreshCalls;
			automations.isRefreshing.set(true, undefined);
			await clock.tickAsync(120_000);
			const whileRefreshing = automations.refreshCalls;
			automations.isRefreshing.set(false, undefined);
			await clock.tickAsync(60_000);
			const resumed = automations.refreshCalls;
			widget.dispose();
			await clock.tickAsync(120_000);
			assert.deepStrictEqual({ initial, periodic, whileRefreshing, resumed, disposed: automations.refreshCalls }, {
				initial: 1, periodic: 2, whileRefreshing: 2, resumed: 3, disposed: 3,
			});
		} finally {
			clock.restore();
		}
	});

	test('accepted Run stays disabled until history reconciles or the cards recovery conditions apply', async () => {
		const { openContextMenu, automations, runs, container } = setup();
		const menu = openContextMenu(0);
		const run = menu.getActions().find(action => action.id === AutomationsModalCommands.run.id)!;
		const invoke = () => run.run(menu.getActionsContext!());
		const enabled = () => openContextMenu(0).getActions().find(action => action.id === AutomationsModalCommands.run.id)!.enabled;
		await invoke();
		await invoke();
		assert.deepStrictEqual({ calls: runs.length, enabled: enabled(), starting: container.textContent!.includes('Starting run...') }, { calls: 1, enabled: false, starting: true });
		automations.runs.set([{ id: 'accepted', automationId: 'alpha', status: 'completed', trigger: 'manual', startedAt: '2026-02-02T00:00:00Z' }], undefined);
		assert.strictEqual(enabled(), true);
		await invoke();
		automations.historyState.set('error', undefined);
		assert.strictEqual(enabled(), true);
		automations.historyState.set('ready', undefined);
		await invoke();
		automations.catalogueState.set('error', undefined);
		assert.strictEqual(enabled(), true);
	});

	test('modal row actions match cloud, event and end-date applicability', () => {
		const { automations, openContextMenu } = setup();
		automations.automations.set([tableAutomation('alpha', 'Alpha', {
			ownership: 'user', externalResource: URI.parse('https://github.com/owner/repo'),
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: '2099-01-01T00:00:00Z' }],
			cloudTrigger: { triggers: { issue_labeled: { types: ['labeled'] } } },
		})], undefined);
		const actions = () => openContextMenu(0).getActions().filter(action => action.id !== 'vs.actions.separator').map(action => action.id);
		const cloudEvent = actions();
		automations.automations.set([tableAutomation('alpha', 'Alpha')], undefined);
		assert.deepStrictEqual({ cloudEvent, local: actions() }, {
			cloudEvent: [AutomationCommands.openOnGitHub.id, AutomationsModalCommands.run.id, AutomationCommands.disable.id, AutomationCommands.removeEndDate.id, AutomationCommands.edit.id, AutomationCommands.delete.id],
			local: [AutomationsModalCommands.run.id, AutomationCommands.disable.id, AutomationCommands.duplicate.id, AutomationCommands.export.id, AutomationCommands.edit.id, AutomationCommands.delete.id],
		});
	});

	test('narrow layouts stack categories, catalogue and details without clipping controls', () => {
		const { container, widget } = setup();
		container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		container.style.width = '400px';
		widget.layout();
		const root = container.querySelector<HTMLElement>('.automations-modal-widget')!;
		const bounds = (selector: string) => container.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
		const categories = bounds('.automations-modal-categories');
		const catalogue = bounds('.automations-modal-content');
		const details = bounds('.automations-modal-detail');
		const narrow = {
			stacked: categories.bottom <= catalogue.top && catalogue.bottom <= details.top,
			noHorizontalClipping: root.scrollWidth <= root.clientWidth,
			tableVisible: bounds('.automations-modal-table').height >= 100,
		};
		container.style.width = '1100px';
		widget.layout();
		assert.deepStrictEqual({ narrow, restored: !root.classList.contains('narrow') }, {
			narrow: { stacked: true, noHorizontalClipping: true, tableVisible: true }, restored: true,
		});
	});
	test('history updates when its session hydrates and is disposed when details close', () => {
		const { container, automations, historyServices, click } = setup();
		const session = createTestSession('Hydrated run', { status: SessionStatus.Completed }).session;
		automations.runs.set([{ id: 'new', automationId: 'alpha', sessionResource: session.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' }], undefined);
		container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		const before = container.querySelector('.automations-modal-history-message')?.textContent;
		historyServices.sessions.sessions = [session];
		historyServices.sessionsChanged.fire({ added: [session], removed: [], changed: [] });
		const hydrated = container.querySelector('.automations-modal-history .session-title')?.textContent;
		click('Close Details');
		automations.runs.set([], undefined);
		historyServices.sessionsChanged.fire({ added: [], removed: [session], changed: [] });
		assert.deepStrictEqual({ before, hydrated, historyAfterClose: container.querySelector('.automations-modal-history') }, {
			before: 'These sessions aren\'t available yet.', hydrated: 'Hydrated run', historyAfterClose: null,
		});
	});

	test('unavailable history is not described as an empty history', () => {
		const { container, automations } = setup();
		automations.runs.set([], undefined);
		automations.catalogueState.set('unavailable', undefined);
		container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		assert.deepStrictEqual(container.querySelector('.automations-modal-history-message')?.textContent, 'Some sessions may be unavailable.');
	});

	test('Edit opens the latest clicked definition and cancellation makes no update', async () => {
		const { automations, openContextMenu, editDialogs, updates, container } = setup();
		const edit = openContextMenu(1).getActions().find(action => action.id === AutomationCommands.edit.id);
		assert.ok(edit);
		automations.automations.set(automations.automations.get().map(automation => automation.id === 'bravo' ? { ...automation, name: 'Latest Bravo' } : automation), undefined);
		await edit.run();
		assert.deepStrictEqual({
			existing: editDialogs[0].existing,
			updates,
			detailsHidden: container.querySelector<HTMLElement>('.automations-modal-detail')?.hidden,
		}, { existing: automations.getAutomation('bravo'), updates: [], detailsHidden: true });
	});

	test('Edit uses guarded updates and surfaces conflicts and feature-disable during save', async () => {
		const { automations, openContextMenu, editDialogs, updates, configurationService } = setup();
		const edit = openContextMenu(1).getActions().find(action => action.id === AutomationCommands.edit.id);
		assert.ok(edit);
		await edit.run();
		const options = editDialogs[0];
		assert.ok(options.commit);
		const result = { kind: 'update' as const, id: 'bravo', value: { name: 'Renamed' } };
		await options.commit(result);
		assert.deepStrictEqual(updates, [{ id: 'bravo', patch: { name: 'Renamed' }, expected: automations.getAutomation('bravo') }]);
		automations.conflict = true;
		await assert.rejects(options.commit(result), /changed while the dialog was open/);
		await configurationService.setUserConfiguration(CHAT_AUTOMATIONS_ENABLED_SETTING, false);
		await assert.rejects(options.commit(result), /disabled before the change could be saved/);
	});

	test('Run uses the shared runner and latest definition while status follows provider publications', async () => {
		const { automations, openContextMenu, runs, container } = setup();
		const menu = openContextMenu(1);
		const run = menu.getActions().find(action => action.id === AutomationsModalCommands.run.id);
		assert.ok(run);
		automations.automations.set(automations.automations.get().map(automation => automation.id === 'bravo' ? { ...automation, prompt: 'Latest prompt' } : automation), undefined);
		await run.run(menu.getActionsContext!());
		const running = { id: 'new-run', automationId: 'bravo', status: 'running' as const, trigger: 'manual' as const, startedAt: '2026-02-02T09:00:00Z' };
		automations.runs.set([running], undefined);
		const runningShown = container.querySelectorAll('.monaco-list-row')[1].textContent?.includes('Starting run...');
		automations.runs.set([{ ...running, status: 'completed' }], undefined);
		assert.deepStrictEqual({
			requests: runs.map(automation => ({ id: automation.id, prompt: automation.prompt })),
			runningShown,
			completedShown: container.querySelectorAll('.monaco-list-row')[1].getAttribute('aria-label')?.includes('Succeeded'),
		}, { requests: [{ id: 'bravo', prompt: 'Latest prompt' }], runningShown: true, completedShown: true });
	});

	test('last-run text preserves provider status and newer local progress for every surface', () => {
		const { container, automations, widget, historyServices } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		const session = createTestSession('Alpha run', { status: SessionStatus.Completed }).session;
		historyServices.sessions.sessions = [session];
		const run = {
			id: 'run', automationId: 'alpha', sessionResource: session.resource,
			externalResource: URI.parse('https://github.com/owner/repo/tasks/run'),
			status: 'failed' as const, trigger: 'manual' as const, startedAt: '2026-02-01T10:00:00Z',
		};
		const snapshots: boolean[][] = [];
		const capture = (label: string) => {
			const row = container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!;
			row.click();
			// The table and panel show a colored status icon; the words are in their labels and the Accessible View.
			snapshots.push([
				row.getAttribute('aria-label')!.includes(label),
				container.querySelector('.automations-modal-detail-content .automations-modal-status-row')!.getAttribute('aria-label')!.includes(label),
				widget.getAccessibilityContent().includes(`Last run: ${label}`),
			]);
		};
		automations.runs.set([{ ...run, statusDescription: 'Cancelled' }], undefined);
		capture('Cancelled');
		automations.runs.set([{ ...run, status: 'running', needsInput: true, statusDescription: 'Needs input on GitHub' }], undefined);
		capture('Needs input on GitHub');
		automations.runs.set([{ ...run, status: 'completed' }], undefined);
		const needsInput = observableValue<{ title: string } | undefined>('needsInput', { title: 'Approval' });
		historyServices.chatModels.set([upcastPartial<IChatModel>({
			sessionResource: session.resource, requestInProgress: constObservable(false), requestNeedsInput: needsInput,
			lastRequestObs: constObservable(upcastPartial<IChatRequestModel>({ timestamp: Date.now() })),
			onDidChange: BaseEvent.None, getRequests: () => [],
		})], undefined);
		capture('Needs input');
		needsInput.set(undefined, undefined);
		capture('Succeeded');
		assert.deepStrictEqual(snapshots, Array.from({ length: 4 }, () => [true, true, true]));
	});

	test('a running run whose session is waiting for input shows Needs input', () => {
		const { container, automations, historyServices } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		const session = createTestSession('Alpha run', { status: SessionStatus.NeedsInput }).session;
		historyServices.sessions.sessions = [session];
		automations.runs.set([{ id: 'run', automationId: 'alpha', sessionResource: session.resource, status: 'running', trigger: 'manual', startedAt: new Date().toISOString() }], undefined);
		const row = container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!;
		row.click();
		assert.deepStrictEqual({
			row: row.getAttribute('aria-label')!.includes('Last run: Needs input'),
			status: container.querySelector('.automations-modal-status-text')?.textContent,
			detail: container.querySelector('.automations-modal-status-detail')?.textContent,
		}, { row: true, status: 'Started just now', detail: 'Waiting for your answer. Open the session to reply.' });
	});

	test('the details keep focus on the same control when they re-render', () => {
		const { container, automations } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		const edit = () => container.querySelector<HTMLElement>('.automations-modal-detail-actions [data-focus-key="edit"]')!;
		const before = edit();
		before.focus();
		automations.runs.set([{ id: 'run', automationId: 'alpha', status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z', completedAt: '2026-02-01T10:00:05Z' }], undefined);
		assert.deepStrictEqual({ replaced: edit() !== before, focused: dom.getActiveElement() === edit() }, { replaced: true, focused: true });
	});

	test('the details panel menu leaves out its Run now and Edit buttons and uses On and Off wording', () => {
		const { container, menuService, contextMenus } = setup();
		container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-list-row')[1].click();
		[...container.querySelectorAll<HTMLElement>('.automations-modal-detail-actions .monaco-button')].at(-1)!.click();
		const menu = contextMenus.at(-1)!;
		const actions = getFlatActionBarActions(menuService.getMenuActions(menu.menuId!, menu.contextKeyService!, menu.menuActionOptions)).filter(action => action.id !== 'vs.actions.separator');
		assert.deepStrictEqual(actions.map(action => action.label), ['Turn Off', 'Duplicate...', 'Export...', 'Delete...']);
	});

	test('missing last-run history is unknown until settled without disabling mutations', () => {
		const { container, automations, widget } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		automations.runs.set([], undefined);
		const snapshots = (['loading', 'error', 'unavailable', 'ready'] as const).map(state => {
			automations.historyState.set(state, undefined);
			const row = container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!;
			row.click();
			return {
				lastRun: row.querySelectorAll('.automations-modal-cell')[3].textContent,
				never: widget.getAccessibilityContent().includes('Last run: Never'),
				canChange: !row.querySelector('[role="switch"]')!.hasAttribute('disabled'),
			};
		});
		assert.deepStrictEqual(snapshots, [
			{ lastRun: 'Unknown', never: false, canChange: true },
			{ lastRun: 'Unknown', never: false, canChange: true },
			{ lastRun: 'Unknown', never: false, canChange: true },
			{ lastRun: 'Never', never: true, canChange: true },
		]);
		const incompleteCatalogue = (['error', 'loading', 'unavailable'] as const).map(state => {
			automations.catalogueState.set(state, undefined);
			return container.querySelectorAll('.automations-modal-table .automations-modal-cell')[3].textContent;
		});
		assert.deepStrictEqual(incompleteCatalogue, ['Unknown', 'Unknown', 'Unknown']);
	});

	test('enabled ordering uses state rather than translated labels', () => {
		const { widget, names, filter, sortBy } = setup();
		filter('all');
		widget.localizeEnabledLabels();
		sortBy('On');
		const enabledFirst = names();
		sortBy('On');
		// Within each group the most recently run automation comes first, in both directions.
		assert.deepStrictEqual({ enabledFirst, disabledFirst: names() }, {
			enabledFirst: ['Bravo daily', 'Alpha manual', 'Charlie shared'],
			disabledFirst: ['Charlie shared', 'Bravo daily', 'Alpha manual'],
		});
	});

	test('stale Edit and Run menus recheck provider capabilities before acting', async () => {
		const { automations, openContextMenu, editDialogs, runs, errors } = setup();
		const menu = openContextMenu(1);
		const actions = menu.getActions();
		automations.mutable = false;
		automations.runnable = false;
		await actions.find(action => action.id === AutomationCommands.edit.id)!.run();
		await actions.find(action => action.id === AutomationsModalCommands.run.id)!.run(menu.getActionsContext!());
		assert.deepStrictEqual({ editDialogs, runs, errors: errors.length }, { editDialogs: [], runs: [], errors: 2 });
	});

	test('modal menu contributions do not enter the cards menu', async () => {
		const extra = store.add(MenuRegistry.appendMenuItem(AgentsWindowMenus.AutomationsModalRowContext, {
			command: { id: 'test.modalAction', title: 'Modal Action' }, group: '3_copy', order: 1,
		}));
		store.add(MenuRegistry.appendMenuItem(AgentsWindowMenus.AutomationsModalToolbar, {
			command: { id: 'test.modalButton', title: 'Modal Button' }, group: 'navigation', order: 4,
		}));
		const { openContextMenu, click, commands } = setup();
		click('Modal Button');
		const ids = openContextMenu(0).getActions().map(action => action.id);
		assert.deepStrictEqual({
			modalHasAction: ids.includes('test.modalAction'),
			buttonCommand: commands.at(-1)?.id,
			deleteIsLast: ids.at(-1),
			cardsHaveAction: MenuRegistry.getMenuItems(AgentsWindowMenus.AutomationCardContext).some(item => isIMenuItem(item) && item.command.id === 'test.modalAction'),
		}, { modalHasAction: true, buttonCommand: 'test.modalButton', deleteIsLast: 'sessions.automations.delete', cardsHaveAction: false });
		extra.dispose();
	});

	test('history exposes existing session-list visibility actions under the same predicates', () => {
		const { openContextMenu, menuService } = setup();
		const context = openContextMenu(0).contextKeyService!;
		const actions = (listed: boolean, archived: boolean, automation: boolean) => {
			const row = context.createOverlay([
				[SessionItemIsAutomationContext.key, automation],
				[SessionItemIsInSessionsListContext.key, listed],
				[SessionIsArchivedContext.key, archived],
			]);
			return menuService.getMenuActions(AgentsWindowMenus.AutomationsModalHistoryContext, row)
				.flatMap(([, items]) => items).filter(item => [SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID, HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID].includes(item.id)).map(item => item.id);
		};
		assert.deepStrictEqual([actions(false, false, true), actions(true, false, true), actions(false, true, true), actions(false, false, false)], [
			[SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID], [HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID], [], [],
		]);
	});

	test('view-options discovery and row capabilities stay scoped to their modal', () => {
		const first = setup(false, [
			tableAutomation('own', 'Own'),
			tableAutomation('other', 'Other shared', { ownership: 'repository', isCreatedByCurrentUser: false }),
		]);
		const second = setup();
		const firstContext = first.openContextMenu(0).contextKeyService!;
		const secondContext = second.openContextMenu(0).contextKeyService!;
		const firstOptions = getFlatActionBarActions(first.menuService.getMenuActions(AgentsWindowMenus.AutomationsModalViewOptions, firstContext));
		const secondOptions = getFlatActionBarActions(second.menuService.getMenuActions(AgentsWindowMenus.AutomationsModalViewOptions, secondContext));
		assert.deepStrictEqual({
			firstOptions: firstOptions.filter(action => action.id !== 'vs.actions.separator').map(action => action.id),
			secondOptions: secondOptions.map(action => action.id),
			rootIsModal: first.contextKeyService.getContextKeyValue('automationsModal') === true,
			secondCanDelete: secondContext.getContextKeyValue('automationModalRowCanDelete'),
		}, {
			firstOptions: ['sessions.automations.refresh', 'sessions.automations.toggleShowSharedByOthers'],
			secondOptions: ['sessions.automations.refresh'],
			rootIsModal: false,
			secondCanDelete: true,
		});
	});

	test('create/import submenu uses real contributions instead of an embedded action list', () => {
		const { container, commands } = setup(false, []);
		const manual = container.querySelector<HTMLElement>('.monaco-button-dropdown .monaco-text-button');
		assert.ok(manual);
		manual.click();
		assert.deepStrictEqual({ label: manual.textContent, command: commands.at(-1)?.id }, {
			label: 'Create Manually', command: 'sessionsView.newAutomation',
		});
	});

	test('dragging an automation file over the modal offers to import it', () => {
		const { widget } = setup();
		const file = new File(['x'], 'review.automation.md', { type: 'text/markdown' });
		widget.domNode.dispatchEvent(createDragEvent(dom.EventType.DRAG_ENTER, new ProtectedModeDataTransfer(fileDataTransfer(file))));
		const overlay = widget.domNode.querySelector('.automation-import-drop-overlay');
		assert.deepStrictEqual({ className: overlay?.className, label: overlay?.textContent }, {
			className: 'automation-import-drop-overlay visible accept', label: 'Import Automation File',
		});
	});

	test('a local view option remains reachable when cloud automations are disabled', async () => {
		store.add(MenuRegistry.appendMenuItem(AgentsWindowMenus.AutomationsModalViewOptions, {
			command: { id: 'test.localViewOption', title: 'Local View Option' }, group: '2_organize', order: 1,
		}));
		const { configurationService, openContextMenu, menuService } = setup();
		await configurationService.setUserConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, false);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING,
			affectedKeys: new Set([CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING]),
			change: { keys: [CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING], overrides: [] },
			source: ConfigurationTarget.USER,
		});
		const context = openContextMenu(0).contextKeyService!;
		const toolbar = getFlatActionBarActions(menuService.getMenuActions(AgentsWindowMenus.AutomationsModalToolbar, context));
		const options = toolbar.find(action => action instanceof SubmenuItemAction && action.item.submenu === AgentsWindowMenus.AutomationsModalViewOptions);
		assert.ok(options instanceof SubmenuItemAction);
		assert.deepStrictEqual(options.actions.map(action => action.id), ['test.localViewOption']);
	});

	test('three definitions share real metadata, stable sorting and text/category filters', () => {
		const { container, widget, clickCategory, names, filter, sortBy } = setup();
		filter('all');
		const initial = names();
		sortBy('Name');
		const reversed = names();
		clickCategory('repository');
		const repository = names();
		clickCategory('all');
		const input = container.querySelector<HTMLInputElement>('input');
		assert.ok(input);
		input.value = 'manual';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		assert.deepStrictEqual({ initial, reversed, repository, filtered: names(), summary: widget.getAccessibilityContent().includes('Manual'), host: widget.getAccessibilityContent().includes('Runs on This Computer') }, {
			initial: ['Alpha manual', 'Bravo daily', 'Charlie shared'],
			reversed: ['Charlie shared', 'Bravo daily', 'Alpha manual'],
			repository: ['Charlie shared'],
			filtered: ['Alpha manual'],
			summary: true,
			host: true,
		});
	});

	test('enable checkbox delegates to the existing guarded command without optimistic state', async () => {
		const { container, automations, commands } = setup();
		const checkbox = container.querySelector<HTMLElement>('[role="switch"]');
		assert.ok(checkbox);
		checkbox.click();
		await Promise.resolve();
		assert.deepStrictEqual({
			command: commands[0]?.id,
			id: (commands[0]?.args[0] as IAutomationDescriptor).id,
			enabled: automations.getAutomation('alpha')?.enabled,
			checked: checkbox.getAttribute('aria-checked'),
		}, { command: 'sessions.automations.disable', id: 'alpha', enabled: true, checked: 'true' });
	});

	test('provider loss disables mutations but retains readable catalogue and reasons', () => {
		const { container, automations, widget, filter } = setup();
		filter('all');
		automations.mutable = false;
		automations.unavailableProviders.set([{ id: 'local', label: 'This Computer', unavailableReasonCode: 'disconnected' }], undefined);
		automations.catalogueState.set('unavailable', undefined);
		assert.deepStrictEqual({
			disabled: [...container.querySelectorAll('.automations-modal-table [role="switch"]')].every(element => element.hasAttribute('disabled')),
			rows: container.querySelectorAll('.monaco-list-row').length,
			reason: widget.getAccessibilityContent().includes('disconnected'),
		}, { disabled: true, rows: 3, reason: true });
	});

	test('follows main visibility for shared automations created by others', async () => {
		const { automations, names, openContextMenu, menuService, filter } = setup();
		filter('all');
		automations.automations.set([
			...automations.automations.get(),
			tableAutomation('other', 'Other shared', { ownership: 'repository', isCreatedByCurrentUser: false }),
		], undefined);
		const action = () => getFlatActionBarActions(menuService.getMenuActions(AgentsWindowMenus.AutomationsModalViewOptions, openContextMenu(0).contextKeyService!))
			.find(action => action.id === AutomationCommands.showSharedByOthers.id)!;
		const snapshot = () => ({ names: names(), checked: action().checked });
		const hidden = snapshot();
		await action().run();
		const shown = snapshot();
		await action().run();
		assert.deepStrictEqual({ hidden, shown, hiddenAgain: snapshot() }, {
			hidden: { names: ['Alpha manual', 'Bravo daily', 'Charlie shared'], checked: false },
			shown: { names: ['Alpha manual', 'Bravo daily', 'Charlie shared', 'Other shared'], checked: true },
			hiddenAgain: { names: ['Alpha manual', 'Bravo daily', 'Charlie shared'], checked: false },
		});
	});

	test('provider acknowledgement during a pending toggle keeps the row editable', async () => {
		const { container, commands } = setup(true);
		const initial = container.querySelector<HTMLElement>('[role="switch"]');
		assert.ok(initial);
		initial.focus();
		initial.click();
		await Promise.resolve();
		await Promise.resolve();
		const checkbox = container.querySelector<HTMLElement>('[role="switch"]');
		assert.ok(checkbox);
		assert.deepStrictEqual({
			command: commands[0]?.id,
			checked: checkbox.getAttribute('aria-checked'),
			label: checkbox.getAttribute('aria-label'),
			disabled: checkbox.hasAttribute('disabled'),
			focused: checkbox === dom.getActiveElement(),
		}, { command: 'sessions.automations.disable', checked: 'false', label: 'Turn on automation Alpha manual', disabled: false, focused: true });
	});

	test('authoritative updates preserve filtered state and disposal removes the presentation', () => {
		const { container, automations, widget, clickCategory, names, filter } = setup();
		filter('all');
		clickCategory('personal');
		automations.automations.set([tableAutomation('new', 'New definition', { enabled: false })], undefined);
		const updated = names();
		widget.dispose();
		automations.automations.set([], undefined);
		assert.deepStrictEqual({ updated, children: container.childElementCount, refreshes: automations.refreshCalls }, {
			updated: ['New definition'], children: 0, refreshes: 1,
		});
	});

	test('narrow table scrolls headers and cells together and returns to a wide layout', () => {
		const { container, widget } = setup();
		container.style.width = '400px';
		widget.layout();
		const viewport = container.querySelector<HTMLElement>('.automations-modal-table-viewport');
		const header = [...container.querySelectorAll<HTMLElement>('.monaco-table-th')].at(-1);
		const cell = container.querySelector<HTMLElement>('.monaco-list-row .monaco-table-td:last-child');
		assert.ok(viewport && header && cell);
		let bubbled = false;
		const listener = store.add(dom.addDisposableListener(viewport, 'wheel', () => { bubbled = true; }));
		cell.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, bubbles: true, cancelable: true }));
		listener.dispose();
		assert.ok(bubbled);
		viewport.scrollLeft = viewport.scrollWidth;
		const narrow = {
			scrolled: viewport.scrollLeft > 0,
			aligned: Math.abs(header.getBoundingClientRect().left - cell.getBoundingClientRect().left) < 1,
		};
		container.style.width = '1100px';
		widget.layout();
		assert.deepStrictEqual({ narrow, wideScroll: viewport.scrollLeft }, { narrow: { scrolled: true, aligned: true }, wideScroll: 0 });
	});

	const ranOnce = { interval: 'once' as const, runAt: '2026-01-01T09:00:00Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 };
	const remoteTarget = { kind: 'workspace' as const, folderUri: URI.file('C:\\workspaces\\sample'), providerId: 'remote', isolation: { kind: 'default' as const } };

	function setupStates() {
		const fixture = setup(false, [
			tableAutomation('on', 'On daily'),
			tableAutomation('off', 'Off daily', { enabled: false }),
			tableAutomation('once', 'Ran once', { schedule: ranOnce, oneTimeRunId: 'once-run' }),
			tableAutomation('remote', 'Remote daily', { target: remoteTarget }),
		]);
		fixture.automations.locked.add('once').add('remote');
		fixture.automations.unavailableProviders.set([{ id: 'remote', label: 'Dev Box', unavailableReasonCode: 'disconnected' }], undefined);
		const row = (name: string) => [...fixture.container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-list-row')].find(row => row.querySelector('.automations-modal-cell')?.textContent === name);
		return { ...fixture, row };
	}

	test('an automation whose details are open stays listed when its state changes, until the filter changes', async () => {
		const { container, names, openContextMenu, filter } = setup(true);
		container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		await openContextMenu(0).getActions().find(action => action.id === AutomationCommands.disable.id)!.run();
		const detail = container.querySelector<HTMLElement>('.automations-modal-detail')!;
		const turnedOff = { names: names(), open: !detail.hidden, title: detail.querySelector('h3')?.textContent };
		filter('enabled');
		assert.deepStrictEqual({ turnedOff, refiltered: { names: names(), open: !detail.hidden } }, {
			turnedOff: { names: ['Alpha manual', 'Bravo daily'], open: true, title: 'Alpha manual' },
			refiltered: { names: ['Bravo daily'], open: false },
		});
	});

	test('state filter starts on Enabled, counts what can still run and never changes an automation', () => {
		const { container, names, filter, commands, updates } = setupStates();
		const segments = () => [...container.querySelectorAll('.automations-modal-segment')].map(segment => `${segment.textContent} ${segment.getAttribute('aria-checked')}`);
		const initial = { segments: segments(), names: names() };
		filter('disabled');
		const disabled = names();
		filter('all');
		assert.deepStrictEqual({ initial, disabled, all: names(), segments: segments(), mutations: [...commands.map(command => command.id), ...updates.map(update => update.id)] }, {
			initial: { segments: ['Enabled2 true', 'Disabled2 false', 'All4 false'], names: ['On daily', 'Remote daily'] },
			disabled: ['Off daily', 'Ran once'],
			all: ['Off daily', 'On daily', 'Ran once', 'Remote daily'],
			segments: ['Enabled2 false', 'Disabled2 false', 'All4 true'],
			mutations: [],
		});
	});

	test('the On column keeps the real state of locked automations and shows one-time automations that ran as ran', () => {
		const { container, filter, row } = setupStates();
		filter('all');
		const remoteSwitch = row('Remote daily')!.querySelector<HTMLElement>('[role="switch"]')!;
		const once = row('Ran once')!;
		once.click();
		assert.deepStrictEqual({
			remote: { checked: remoteSwitch.getAttribute('aria-checked'), disabled: remoteSwitch.hasAttribute('disabled'), label: remoteSwitch.getAttribute('aria-label') },
			once: {
				switches: once.querySelectorAll('[role="switch"]').length,
				shown: once.querySelector('.automations-modal-cell-none')?.textContent,
				schedule: once.querySelectorAll('.automations-modal-cell')[1]?.textContent?.startsWith('Ran once on '),
				summary: once.getAttribute('aria-label')?.includes('Ran once. This one-time automation already ran on '),
				panelSwitchHidden: container.querySelector<HTMLElement>('.automations-modal-panel-enablement .monaco-switch')?.hidden,
				runNow: container.querySelector<HTMLElement>('.automations-modal-detail-actions .monaco-button')?.classList.contains('disabled'),
			},
		}, {
			remote: { checked: 'true', disabled: true, label: 'Automation Remote daily. On. It is still enabled on Dev Box. Reconnect to see its current state or change it.' },
			once: { switches: 0, shown: '\u2014', schedule: true, summary: true, panelSwitchHidden: true, runNow: true },
		});
	});

	test('an automation past its end date reads Ended and counts as Disabled while saved as on with its host unreachable, and moves there when its end date passes', async () => {
		const clock = useFakeTimers({ now: Date.parse('2026-05-14T12:00:00Z'), toFake: ['Date', 'setInterval', 'clearInterval'] });
		try {
			const ends = (date: string) => [{ kind: AutomationDisableConditionKind.AfterDate, date }] as const;
			const { container, automations, widget, names, filter, commands, updates } = setup(false, [
				tableAutomation('on', 'On daily'),
				tableAutomation('expired', 'Expired remote', { target: remoteTarget, disableConditions: ends('2026-05-12T12:00:00Z') }),
				tableAutomation('expiring', 'Expiring daily', { disableConditions: ends('2026-05-14T12:00:30Z') }),
			]);
			automations.locked.add('expired');
			automations.unavailableProviders.set([{ id: 'remote', label: 'Dev Box', unavailableReasonCode: 'disconnected' }], undefined);
			const view = () => {
				filter('enabled');
				const enabled = names();
				filter('disabled');
				const disabled = names();
				filter('all');
				return { segments: [...container.querySelectorAll('.automations-modal-segment')].map(segment => segment.textContent), enabled, disabled };
			};
			const before = view();
			const expired = [...container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-list-row')].find(row => row.querySelector('.automations-modal-cell')?.textContent === 'Expired remote');
			const expiredSwitch = expired?.querySelector<HTMLElement>('[role="switch"]');
			const saved = { checked: expiredSwitch?.getAttribute('aria-checked'), disabled: expiredSwitch?.hasAttribute('disabled'), label: expiredSwitch?.getAttribute('aria-label') };
			// The other end date passes while the modal stays open; the clock's next tick moves it.
			await clock.tickAsync(60_000);
			const after = view();
			widget.dispose();
			assert.deepStrictEqual({ before, saved, after, definitions: automations.automations.get().map(automation => `${automation.id}:${automation.enabled}`), mutations: [...commands.map(command => command.id), ...updates.map(update => update.id)] }, {
				before: { segments: ['Enabled2', 'Disabled1', 'All3'], enabled: ['Expiring daily', 'On daily'], disabled: ['Expired remote'] },
				saved: { checked: 'true', disabled: true, label: 'Automation Expired remote. Ended. Its end date passed on May 12, 2026, so it no longer runs on its schedule. Reconnect to Dev Box to see its current state or change it.' },
				after: { segments: ['Enabled1', 'Disabled2', 'All3'], enabled: ['On daily'], disabled: ['Expired remote', 'Expiring daily'] },
				definitions: ['on:true', 'expired:true', 'expiring:true'],
				mutations: [],
			});
		} finally {
			clock.restore();
		}
	});

	test('column headers sort with a visible direction, aria-sort and arrow keys', () => {
		const { container, automations, names, filter, sortBy } = setup();
		automations.runs.set([
			{ id: 'bravo-run', automationId: 'bravo', status: 'completed', trigger: 'manual', startedAt: '2026-01-02T09:00:00Z' },
			{ id: 'alpha-run', automationId: 'alpha', status: 'completed', trigger: 'manual', startedAt: '2026-01-01T09:00:00Z' },
		], undefined);
		filter('all');
		const headers = () => [...container.querySelectorAll<HTMLElement>('.automations-modal-table .monaco-table-th')]
			.map(header => `${header.textContent}:${header.getAttribute('aria-sort') ?? '-'}:${header.querySelector('button')!.tabIndex}`);
		const initial = headers();
		sortBy('Last run');
		const newest = { names: names(), headers: headers() };
		sortBy('Last run');
		const oldest = names();
		const lastRun = [...container.querySelectorAll<HTMLElement>('.automations-modal-sort-header')].find(header => header.textContent === 'Last run')!;
		const press = (element: Element, keyCode: number) => {
			const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
			Object.defineProperty(event, 'keyCode', { get: () => keyCode });
			element.dispatchEvent(event);
			return event;
		};
		lastRun.focus();
		press(lastRun, 39);
		const focused = dom.getActiveElement();
		const enter = press(focused!, 13);
		const header = container.querySelector('.automations-modal-table .monaco-table-th')!;
		assert.deepStrictEqual({
			initial, newest, oldest, focused: focused?.textContent,
			enter: { names: names(), sorted: headers().at(-1), handled: enter.defaultPrevented },
			structure: { row: header.parentElement?.closest('[role]')?.getAttribute('role'), table: header.closest('[role="table"]')?.getAttribute('aria-label') },
		}, {
			initial: ['Name:ascending:0', 'Schedule:-:-1', 'Runs on:-:-1', 'Last run:-:-1', 'On:-:-1'],
			newest: { names: ['Bravo daily', 'Alpha manual', 'Charlie shared'], headers: ['Name:-:-1', 'Schedule:-:-1', 'Runs on:-:-1', 'Last run:descending:0', 'On:-:-1'] },
			oldest: ['Alpha manual', 'Bravo daily', 'Charlie shared'],
			focused: 'On',
			enter: { names: ['Bravo daily', 'Alpha manual', 'Charlie shared'], sorted: 'On:descending:0', handled: true },
			structure: { row: 'row', table: 'Automation columns' },
		});
	});

	test('the top bar shows each problem with a way to recover and refreshes one request at a time', async () => {
		const { container, automations, click } = setup();
		const requests: DeferredPromise<void>[] = [];
		automations.foregroundRefresh = () => {
			const request = new DeferredPromise<void>();
			requests.push(request);
			return request.p;
		};
		automations.unavailableProviders.set([{ id: 'local', label: 'This Computer', unavailableReasonCode: 'disconnected' }], undefined);
		const items = () => [...container.querySelectorAll('.automations-modal-topbar-status-item')].map(item => `${item.classList.contains('error') ? 'error' : 'warning'}: ${item.textContent}`);
		const refresh = container.querySelector<HTMLElement>('.automations-modal-refresh')!;
		const disconnected = items();
		click('Refresh Automations');
		click('Refreshing Automations');
		const busy = { requests: requests.length, busy: refresh.getAttribute('aria-busy'), disabled: refresh.classList.contains('disabled') };
		await requests[0].error(new Error('Network unreachable'));
		await timeout(0);
		const failed = items();
		click('Refresh Automations');
		await requests[1].complete();
		await timeout(0);
		assert.deepStrictEqual({ disconnected, busy, failed, recovered: items(), oldWarnings: container.querySelector('.automations-modal-warnings') }, {
			disconnected: ['warning: This Computer is disconnected'],
			busy: { requests: 1, busy: 'true', disabled: true },
			failed: ['error: Couldn\'t refresh automations', 'warning: This Computer is disconnected'],
			recovered: ['warning: This Computer is disconnected'],
			oldWarnings: null,
		});
	});

	test('when sessions can\'t all be shown, the Sessions page offers the top bar\'s guarded Refresh and Manage Remotes', async () => {
		const devBox: IRemoteAgentHostEntry = { name: 'Dev Box', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'dev-box', clusterId: 'test' } };
		const { container, automations, configurationService, commands } = setup(false, undefined, [devBox]);
		await enableRemoteManagement(configurationService);
		const requests: DeferredPromise<void>[] = [];
		automations.foregroundRefresh = () => {
			const request = new DeferredPromise<void>();
			requests.push(request);
			return request.p;
		};
		const shown = (root: Element, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)]
			.filter(element => element.getClientRects().length > 0)
			.map(element => element.getAttribute('aria-busy') === 'true' ? `${element.textContent} (busy)` : element.textContent);
		const topbar = shown(container, '.automations-modal-topbar-status-link');
		container.querySelector<HTMLElement>('.automations-modal-nav-item[data-page="runs"]')!.click();
		const page = container.querySelector<HTMLElement>('.automations-modal-runs-page')!;
		const sessions = () => ({ message: page.querySelector('.automations-modal-history-message')?.textContent, actions: shown(page, '.automations-modal-history-recovery-link') });
		const link = (index: number): HTMLElement | undefined => page.querySelectorAll<HTMLElement>('.automations-modal-history-recovery-link')[index];
		const settled = sessions();
		automations.historyState.set('error', undefined);
		const failed = sessions();
		link(0)?.click();
		link(0)?.click();
		const refreshing = { ...sessions(), requests: requests.length, topbarHidden: shown(container, '.automations-modal-refresh').length === 0 };
		await requests.at(0)?.complete();
		await timeout(0);
		const stillFailing = sessions();
		automations.historyState.set('ready', undefined);
		const recovered = sessions();
		automations.catalogueState.set('unavailable', undefined);
		const incomplete = sessions();
		link(1)?.click();
		await timeout(0);
		const failure = 'Sessions couldn\'t be refreshed. Showing the sessions available.';
		assert.deepStrictEqual({ topbar, settled, failed, refreshing, stillFailing, recovered, incomplete, commands: commands.map(command => command.id) }, {
			topbar: ['Manage Remotes'],
			settled: { message: 'These sessions aren\'t available yet.', actions: [] },
			failed: { message: failure, actions: ['Refresh', 'Manage Remotes'] },
			refreshing: { message: failure, actions: ['Refreshing... (busy)', 'Manage Remotes'], requests: 1, topbarHidden: true },
			stillFailing: { message: failure, actions: ['Refresh', 'Manage Remotes'] },
			recovered: { message: 'These sessions aren\'t available yet.', actions: [] },
			incomplete: { message: 'Some sessions may be unavailable.', actions: ['Refresh', 'Manage Remotes'] },
			commands: ['workbench.action.closeModalEditor', OPEN_REMOTES_EDITOR_COMMAND_ID],
		});
	});

	test('Manage Remotes is offered for remotes that Remote Environments reconnects, not for a host added by address, and its recovery fits one or several hosts', async () => {
		const byAddress: IRemoteAgentHostEntry = { name: 'Lab Host', connection: { type: RemoteAgentHostEntryType.WebSocket, address: 'ws://127.0.0.1:47571' } };
		const fromExtension: IRemoteAgentHostEntry = { name: 'Sim Box', connection: { type: RemoteAgentHostEntryType.Extension, address: 'ws://127.0.0.1:47581', extensionId: 'test.sim', extensionDisplayName: 'Sim' } };
		const fixture = setup(false, undefined, [byAddress, fromExtension]);
		await enableRemoteManagement(fixture.configurationService);
		const host = (entry: IRemoteAgentHostEntry) => ({ name: entry.name, address: getEntryAddress(entry) });
		assert.deepStrictEqual({ byAddress: disconnectHosts(fixture, host(byAddress)), fromExtension: disconnectHosts(fixture, host(fromExtension)), both: disconnectHosts(fixture, host(byAddress), host(fromExtension)) }, {
			byAddress: { items: ['Lab Host is disconnected'], manageRemotes: 0, recovery: 'Select Refresh to check again.' },
			fromExtension: { items: ['Sim Box is disconnected'], manageRemotes: 1, recovery: 'Reconnect it in Manage Remotes, or select Refresh to check again.' },
			both: { items: ['2 hosts are unavailable'], manageRemotes: 1, recovery: 'Reconnect remotes in Manage Remotes, or select Refresh to check again.' },
		});
	});

	test('Manage Remotes is offered for an SSH host, WSL distribution or extension host the user disconnected in Remote Environments', async () => {
		const fixture = setup();
		await enableRemoteManagement(fixture.configurationService);
		// None of them has a configured entry: Remote Environments lists them from saved SSH hosts, cached distributions and extension registrations.
		const ssh: IRemoteAgentHostEntry = { name: 'Build Server', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:build-server', sshConfigHost: 'build-server', hostName: 'build-server' } };
		storeSSHRemoteAgentHostEntries(fixture.storageService, [ssh]);
		fixture.wslDistros.push({ distro: 'Ubuntu', name: 'Ubuntu' });
		const extension: IExtensionRemoteAgentHost = { name: 'Simulated Dev Box', address: 'ws://127.0.0.1:47571', extensionId: 'test.sim', extensionDisplayName: 'Sim' };
		fixture.extensionHosts.set([extension], undefined);
		const reconnect = 'Reconnect it in Manage Remotes, or select Refresh to check again.';
		assert.deepStrictEqual({
			ssh: disconnectHosts(fixture, { name: ssh.name, address: getEntryAddress(ssh) }),
			wsl: disconnectHosts(fixture, { name: 'Ubuntu', address: `${WSL_ADDRESS_PREFIX}Ubuntu` }),
			extension: disconnectHosts(fixture, extension),
		}, {
			ssh: { items: ['Build Server is disconnected'], manageRemotes: 1, recovery: reconnect },
			wsl: { items: ['Ubuntu is disconnected'], manageRemotes: 1, recovery: reconnect },
			extension: { items: ['Simulated Dev Box is disconnected'], manageRemotes: 1, recovery: reconnect },
		});
	});

	test('a failed session offers Run Again once, and one-time automations say why they cannot run again', async () => {
		const { container, automations, historyServices, runs, dispatch, filter, row, widget } = setupStates();
		const failed = createTestSession('On failed', { resourceId: 'local/on-failed', status: SessionStatus.Error }).session;
		const onceFailed = createTestSession('Once failed', { resourceId: 'local/once-failed', status: SessionStatus.Error }).session;
		historyServices.sessions.sessions = [failed, onceFailed];
		automations.runs.set([
			{ id: 'on-failed', automationId: 'on', sessionResource: failed.resource, status: 'failed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' },
			{ id: 'once-run', automationId: 'once', sessionResource: onceFailed.resource, status: 'failed', trigger: 'manual', startedAt: '2026-01-01T09:00:00Z' },
		], undefined);
		const pending = new DeferredPromise<IAutomationRunDispatch>();
		dispatch.result = pending.p;
		filter('all');
		const runAgain = () => container.querySelector<HTMLElement>('.automations-modal-history .action-label.codicon-refresh');
		row('On daily')!.click();
		await timeout(100);
		runAgain()!.click();
		await Promise.resolve();
		runAgain()!.click();
		await timeout(100);
		const whileStarting = { dispatched: runs.map(run => run.id), disabled: runAgain()!.classList.contains('disabled') };
		row('Ran once')!.click();
		await timeout(100);
		const oneTime = { disabled: runAgain()?.classList.contains('disabled'), reason: widget.getAccessibilityContent().includes('One-time automations run only once, so this one can\'t run again.') };
		runAgain()?.click();
		await pending.complete({ kind: 'accepted' });
		assert.deepStrictEqual({ whileStarting, oneTime, dispatched: runs.map(run => run.id) }, {
			whileStarting: { dispatched: ['on'], disabled: true },
			oneTime: { disabled: true, reason: true },
			dispatched: ['on'],
		});
	});

	test('Show more sits at the end of a clamped prompt and Show less follows the full text', () => {
		const prompt = Array.from({ length: 12 }, (_, index) => `Step ${index + 1}: check the release notes, open issues and failing builds, then summarize what changed.`).join(' ');
		const { container } = setup(false, [tableAutomation('long', 'Long prompt', { prompt })]);
		container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		const paragraph = () => container.querySelector<HTMLElement>('.automations-modal-detail-prompt p')!;
		const toggle = () => paragraph().querySelector<HTMLElement>('.automations-modal-prompt-toggle')!;
		const state = () => ({ clamped: paragraph().classList.contains('clamped'), text: toggle().textContent, expanded: toggle().getAttribute('aria-expanded'), first: paragraph().firstChild === toggle(), last: paragraph().lastChild === toggle() });
		const collapsed = state();
		toggle().focus();
		toggle().click();
		assert.deepStrictEqual({ collapsed, expanded: state(), focused: dom.getActiveElement() === toggle() }, {
			collapsed: { clamped: true, text: 'Show more', expanded: 'false', first: true, last: false },
			expanded: { clamped: false, text: 'Show less', expanded: 'true', first: false, last: true },
			focused: true,
		});
	});

	test('details hide Latest result and the sessions list until there is something to show, but not while loading', () => {
		const { container, automations, historyServices } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		automations.runs.set([], undefined);
		container.querySelector<HTMLElement>('.automations-modal-table .monaco-list-row')!.click();
		const sections = () => {
			const history = container.querySelector<HTMLElement>('.automations-modal-history')!;
			return {
				results: [...container.querySelectorAll<HTMLElement>('.automations-modal-detail-content > section')].filter(section => section.textContent?.startsWith('Latest result')).map(section => section.hidden),
				history: history.hidden,
				message: container.querySelector('.automations-modal-history-message')?.textContent,
			};
		};
		const empty = sections();
		automations.historyState.set('loading', undefined);
		const loading = sections();
		automations.historyState.set('ready', undefined);
		const session = createTestSession('Alpha run', { resourceId: 'local/alpha-run', status: SessionStatus.Completed }).session;
		historyServices.sessions.sessions = [session];
		automations.runs.set([{ id: 'run', automationId: 'alpha', sessionResource: session.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' }], undefined);
		assert.deepStrictEqual({ empty, loading, ran: sections() }, {
			empty: { results: [true], history: true, message: 'No sessions yet.' },
			loading: { results: [true], history: false, message: 'Loading sessions...' },
			ran: { results: [true], history: false, message: '' },
		});
	});
});
