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
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IChatModel, IChatRequestModel } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { ContributionEnablementState } from '../../../../../workbench/contrib/chat/common/enablement.js';
import { IAgentPlugin, IAgentPluginService } from '../../../../../workbench/contrib/chat/common/plugins/agentPluginService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMissionControlEnvironmentService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IExtensionRemoteAgentHostsService } from '../../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { getEntryAddress, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IWSLRemoteAgentHostService } from '../../../../../platform/agentHost/common/wslRemoteAgentHost.js';
import { agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING, CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationDescriptor } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationCatalogueState, AutomationMutationGuard, IAutomationProviderDescriptor, IAutomationService, IGuardedAutomationUpdateResult, IUpdateAutomationOptions } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { IAutomationDialogService, IShowAutomationDialogOptions } from '../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { IAutomationRunner, IAutomationRunDispatch, IAutomationRunOperation } from '../../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { AgentsWindowMenus } from '../../../../browser/agentsWindowMenus.js';
import { AutomationsModalCommands } from '../../browser/automationsModalActions.js';
import { AutomationCommands, handOffAutomationCatalogueRefresh, registerAutomationCatalogueRefresh } from '../../browser/automationCommands.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { AutomationsModalWidget } from '../../browser/automationsModalWidget.js';
import { TableAutomationService, TableEnvironmentService, TableExtensionRemoteHostsService, TableRemoteService, TableWslService, tableAutomation, setupModalHistoryServices } from './automationsTableTestUtils.js';
import { createDragEvent, fileDataTransfer, ProtectedModeDataTransfer } from './automationDragTestUtils.js';
import { createTestSession } from '../../../sessions/test/browser/sessionsListTestUtils.js';
import { SessionArtifactKind, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { AutomationDisableConditionKind } from '../../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { SessionItemIsAutomationContext, SessionItemIsInSessionsListContext } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListCommon.js';
import { SessionIsArchivedContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID, SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { TestContextViewService } from '../../../../test/browser/testContextViewService.js';

suite('Automations modal table', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** The modal as it opens, on Session history. */
	function openModal(applyCommand = false, initialAutomations?: readonly IAutomationDescriptor[], remoteAgentHostService: IRemoteAgentHostService = new TableRemoteService(), plugins: readonly IAgentPlugin[] = []) {
		const container = dom.append(dom.getActiveDocument().body, dom.$('div'));
		container.style.width = '1100px';
		container.style.height = '560px';
		store.add(toDisposable(() => container.remove()));
		const services = workbenchInstantiationService(undefined, store);
		const historyServices = setupModalHistoryServices(services, store);
		services.stub(IAgentPluginService, upcastPartial<IAgentPluginService>({ plugins: constObservable(plugins) }));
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
		const connect: { result: Promise<boolean> } = { result: Promise.resolve(false) };
		const contextView = new TestContextViewService();
		services.stub(IContextViewService, contextView);
		store.add(toDisposable(() => contextView.hideContextView()));
		const contextMenus: IContextMenuMenuDelegate[] = [];
		services.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuMenuDelegate): void { contextMenus.push(delegate); }
		}());
		services.stub(IAutomationService, automations);
		const editDialogs: IShowAutomationDialogOptions[] = [];
		const failures = { edit: false };
		/** The automation form stays open until this settles. */
		const form: { closed: Promise<void> } = { closed: Promise.resolve() };
		services.stub(IAutomationDialogService, new class extends mock<IAutomationDialogService>() {
			override async showAutomationDialog(options: IShowAutomationDialogOptions): Promise<undefined> {
				editDialogs.push(options);
				if (failures.edit) {
					await Promise.resolve();
					throw new Error('Edit failed asynchronously');
				}
				await form.closed;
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
		services.stub(IRemoteAgentHostService, remoteAgentHostService);
		services.stub(IMissionControlEnvironmentService, new TableEnvironmentService());
		services.stub(IExtensionRemoteAgentHostsService, new TableExtensionRemoteHostsService());
		services.stub(IWSLRemoteAgentHostService, new TableWslService());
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
				if (id === 'sessions.connectRemote') {
					return await connect.result as T;
				}
				if ([AutomationsModalCommands.createWithAgent.id, AutomationsModalCommands.run.id, AutomationCommands.createManually.id, AutomationCommands.edit.id, AutomationCommands.run.id, AutomationCommands.showSharedByOthers.id].includes(id)) {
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
		const runOpened = new DeferredPromise<void>();
		const widget = store.add(services.createInstance(AutomationsModalWidget, container, async () => { agentDrafts++; }, async resource => {
			openedRuns.push(resource.toString());
			await runOpened.complete();
		}));
		widget.layout();
		const click = (label: string) => {
			const button = [...container.querySelectorAll<HTMLElement>('.monaco-button')].find(button => button.textContent === label || button.getAttribute('aria-label') === label);
			assert.ok(button, label);
			button.click();
		};
		const clickCategory = (category: string) => {
			const item = container.querySelector<HTMLElement>(`.management-modal-nav-item[data-id="${category}"]`);
			assert.ok(item, category);
			item.click();
		};
		const names = () => [...container.querySelectorAll('.management-modal-collection .monaco-list-row')].map(row => row.querySelector('.management-modal-cell')?.textContent);
		const filter = (state: 'enabled' | 'disabled' | 'all') => {
			const segment = container.querySelector<HTMLElement>(`.management-modal-segment[data-segment="${state}"]`);
			assert.ok(segment, state);
			segment.click();
		};
		const sortBy = (label: string) => {
			const header = [...container.querySelectorAll<HTMLElement>('.management-modal-sort-header')].find(header => header.textContent === label);
			assert.ok(header, label);
			header.click();
		};
		const openContextMenu = (index: number) => {
			const row = container.querySelectorAll<HTMLElement>('.management-modal-collection .monaco-list-row')[index];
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
		return { container, widget, automations, commands, configurationService, contextKeyService, contextView, connect, menuService, contextMenus, editDialogs, form, updates, errors, runs, click, clickCategory, names, filter, sortBy, openContextMenu, historyServices, openedRuns, runOpened: runOpened.p, failures, dispatch, agentDrafts: () => agentDrafts };
	}

	/** The modal with its table open, the way a person gets there: All automations in the sidebar. */
	function setup(applyCommand = false, initialAutomations?: readonly IAutomationDescriptor[], remoteAgentHostService: IRemoteAgentHostService = new TableRemoteService()) {
		const fixture = openModal(applyCommand, initialAutomations, remoteAgentHostService);
		fixture.clickCategory('all');
		return fixture;
	}

	/** Refresh and catalogue errors reach the top bar only when there are cloud automations. */
	const cloudDaily = tableAutomation('cloud', 'Cloud daily', { target: { kind: 'workspace', folderUri: URI.file('C:\\workspaces\\sample'), providerId: 'cloud', isolation: { kind: 'default' } } });

	/** The top bar's status items, each as its severity and text. */
	function statusItems(container: HTMLElement): string[] {
		return [...container.querySelectorAll('.management-modal-notice')].map(item => `${['progress', 'info', 'warning', 'error'].find(severity => item.classList.contains(severity))}: ${item.textContent}`);
	}

	/** The environments button's label, such as the connected remote count, or undefined while it is hidden. */
	function environments(container: HTMLElement): string | undefined {
		const button = container.querySelector<HTMLElement>('.automations-modal-remotes');
		return button && !button.hidden ? button.textContent?.trim() : undefined;
	}

	/** The actions the page header's toolbar shows. */
	function pageActions(container: HTMLElement): (string | null | undefined)[] {
		return [...container.querySelectorAll<HTMLElement>('.management-modal-header .action-item')]
			.filter(item => item.getClientRects().length > 0)
			.map(item => item.textContent || item.querySelector('[aria-label]')?.getAttribute('aria-label'));
	}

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
		const create = container.querySelector<HTMLAnchorElement>('.management-modal-actions .chat-pill-button');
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
		const detail = first.container.querySelector<HTMLElement>('.management-modal-detail')!;
		const shown = { visible: !detail.hidden, name: detail.querySelector('h3')?.textContent, otherHidden: second.container.querySelector<HTMLElement>('.management-modal-detail')!.hidden };
		first.automations.automations.set(first.automations.automations.get().filter(automation => automation.id !== 'bravo'), undefined);
		assert.deepStrictEqual({ shown, hiddenAfterRemoval: detail.hidden }, { shown: { visible: true, name: 'Bravo daily', otherHidden: true }, hiddenAfterRemoval: true });
	});

	test('details history filters exact automation identity, switches scope and opens the exact run session', async () => {
		const { container, automations, historyServices, openedRuns, runOpened, widget } = setup();
		const first = createTestSession('Alpha run', { resourceId: 'local/run', status: SessionStatus.Completed }).session;
		const other = createTestSession('Bravo run', { resourceId: 'remote/run', status: SessionStatus.Completed }).session;
		historyServices.sessions.sessions = [first, other];
		automations.runs.set([
			{ id: 'one', automationId: 'alpha', sessionResource: first.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' },
			{ id: 'one-continued', automationId: 'alpha', sessionResource: first.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T12:00:00Z' },
			{ id: 'two', automationId: 'bravo', sessionResource: other.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T11:00:00Z' },
		], undefined);
		const rows = () => container.querySelectorAll<HTMLElement>('.management-modal-collection .monaco-list-row');
		rows()[0].click();
		const history = () => [...container.querySelectorAll('.automations-modal-history .session-title')].map(element => element.textContent);
		const firstScope = history();
		const accessible = widget.getAccessibilityContent();
		rows()[1].click();
		const secondScope = history();
		container.querySelector<HTMLElement>('.automations-modal-history .monaco-list-row')!.click();
		await runOpened;
		const globalMarkAllRead = container.querySelector('.automations-modal-history .automations-mark-all-read');
		container.querySelector<HTMLElement>('.automations-modal-history .monaco-list')!.focus();
		automations.automations.set(automations.automations.get().filter(automation => automation.id !== 'bravo'), undefined);
		assert.deepStrictEqual({
			firstScope, secondScope, openedRuns,
			accessibleSelected: accessible.split('\n').some(line => line.startsWith('Alpha manual. Completed. ')),
			accessibleOther: accessible.split('\n').some(line => line.startsWith('Bravo daily. Completed. ')),
			globalMarkAllRead,
			historyRemoved: container.querySelector('.automations-modal-history') === null,
			focusRestored: dom.getActiveElement() === container.querySelector('input'),
		}, { firstScope: ['Alpha manual'], secondScope: ['Bravo daily'], openedRuns: [other.resource.toString()], accessibleSelected: true, accessibleOther: false, globalMarkAllRead: null, historyRemoved: true, focusRestored: true });
	});

	test('session history names a run of a removed automation the same way in rows and Accessible View', async () => {
		const { container, automations, historyServices, widget } = setup();
		const session = createTestSession('Chat renamed by the agent', { resourceId: 'local/removed', status: SessionStatus.Completed }).session;
		historyServices.sessions.sessions = [session];
		automations.runs.set([{ id: 'removed-run', automationId: 'removed', sessionResource: session.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' }], undefined);
		container.querySelector<HTMLElement>('.management-modal-nav-item[data-id="runs"]')!.click();
		await timeout(0);
		const accessible = widget.getAccessibilityContent().split('\n');
		assert.deepStrictEqual({
			rows: [...container.querySelectorAll('.automations-modal-runs-page .session-title')].map(element => element.textContent),
			accessibleRun: accessible.filter(line => line.includes('Completed.')).map(line => line.split('. ')[0]),
		}, { rows: ['Unknown'], accessibleRun: ['Unknown'] });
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
		const open = () => container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
		const rows = () => container.querySelectorAll('.automations-modal-history .session-title').length;
		open();
		const initial = rows();
		const accessibleHistory = widget.getAccessibilityContent().split('\n').filter(line => line.startsWith('Alpha manual. Completed. ')).length;
		const more = container.querySelector<HTMLElement>('.automations-modal-history .automations-history-show-more')!;
		const moreLabel = more.getAttribute('aria-label');
		more.click();
		const secondPage = rows();
		container.querySelectorAll<HTMLElement>('.management-modal-collection .monaco-list-row')[1].click();
		open();
		const afterSwitch = rows();
		container.querySelector<HTMLElement>('.automations-modal-history .automations-history-show-more')!.click();
		const currentMore = container.querySelector<HTMLElement>('.automations-modal-history .automations-history-show-more')!;
		currentMore.click();
		const lastPage = { count: rows(), moreHidden: currentMore.style.display === 'none' };
		click('Close Details');
		open();
		assert.deepStrictEqual({ initial, moreLabel, secondPage, afterSwitch, lastPage, reopened: rows(), accessibleHistory }, {
			initial: 10, moreLabel: 'Show more sessions, 21 remaining', secondPage: 30, afterSwitch: 10, lastPage: { count: 31, moreHidden: true }, reopened: 10, accessibleHistory: 31,
		});
	});

	test('selected details expose the prompt and read-only reason in Accessible View', () => {
		const { container, widget, click } = setup(false, [tableAutomation('alpha', 'Alpha', { prompt: 'Selected instructions', readOnlyReason: 'Provider disconnected' })]);
		container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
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

	test('Switch to Previous View turns the modal off for the user and hands the catalogue to the cards view, and does neither when the write fails', async () => {
		const switchBack = async (writeFails: boolean) => {
			const services = store.add(new TestInstantiationService());
			const calls: string[] = [];
			const automations = new TableAutomationService();
			services.stub(IAutomationService, automations);
			services.stub(IConfigurationService, new class extends TestConfigurationService {
				override async updateValue(key: string, value: unknown, target?: unknown): Promise<void> {
					calls.push(`write ${key} ${value} ${target === ConfigurationTarget.USER ? 'user' : target}`);
					if (writeFails) {
						throw new Error('Unable to write into user settings');
					}
				}
			}());
			services.stub(ICommandService, new class extends mock<ICommandService>() {
				override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T> {
					calls.push(args.length ? `${id} ${JSON.stringify(args[0])}` : id);
					registerAutomationCatalogueRefresh(store.add(new DisposableStore()), automations, new NullLogService(), undefined, 'cards');
					return undefined as T;
				}
			}());
			services.stub(ITelemetryService, new class extends mock<ITelemetryService>() {
				override publicLog2(eventName: string): void { calls.push(eventName); }
			}());
			await Promise.resolve(services.invokeFunction(CommandsRegistry.getCommand(AutomationsModalCommands.switchToPreviousView.id)!.handler)).catch(() => calls.push('failed'));
			const cardsViewRefreshes = automations.refreshCalls;
			registerAutomationCatalogueRefresh(store.add(new DisposableStore()), automations, new NullLogService(), undefined, 'cards');
			return { calls, cardsViewRefreshes, laterRefreshes: automations.refreshCalls };
		};
		assert.deepStrictEqual({ switched: await switchBack(false), writeFailed: await switchBack(true) }, {
			switched: { calls: ['write chat.automations.modal false user', 'automation.switchedToPreviousView', 'sessionsView.manageAutomations {"switchingLayout":true}'], cardsViewRefreshes: 0, laterRefreshes: 1 },
			writeFailed: { calls: ['write chat.automations.modal false user', 'failed'], cardsViewRefreshes: 0, laterRefreshes: 1 },
		});
	});

	test('a hand-off belongs to the destination and lasts until the switch settles', async () => {
		const automations = new TableAutomationService();
		const other = new TableAutomationService();
		const clock = useFakeTimers({ toFake: ['Date'] });
		try {
			await handOffAutomationCatalogueRefresh(automations, 'modal', async () => {
				clock.tick(10_000);
				registerAutomationCatalogueRefresh(store.add(new DisposableStore()), other, new NullLogService(), undefined, 'modal');
				registerAutomationCatalogueRefresh(store.add(new DisposableStore()), automations, new NullLogService());
				registerAutomationCatalogueRefresh(store.add(new DisposableStore()), automations, new NullLogService(), undefined, 'modal');
			});
			const during = automations.refreshCalls;
			registerAutomationCatalogueRefresh(store.add(new DisposableStore()), automations, new NullLogService(), undefined, 'modal');
			await assert.rejects(handOffAutomationCatalogueRefresh(automations, 'modal', async () => { throw new Error('failed'); }));
			registerAutomationCatalogueRefresh(store.add(new DisposableStore()), automations, new NullLogService(), undefined, 'modal');
			assert.deepStrictEqual({ during, after: automations.refreshCalls, other: other.refreshCalls }, { during: 1, after: 3, other: 1 });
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
	test('history updates when its session hydrates and is disposed when details close', () => {
		const { container, automations, historyServices, click } = setup();
		const session = createTestSession('Hydrated run', { status: SessionStatus.Completed }).session;
		automations.runs.set([{ id: 'new', automationId: 'alpha', sessionResource: session.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' }], undefined);
		container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
		const before = container.querySelector('.automations-modal-history-message')?.textContent;
		historyServices.sessions.sessions = [session];
		historyServices.sessionsChanged.fire({ added: [session], removed: [], changed: [] });
		const hydrated = container.querySelector('.automations-modal-history .session-title')?.textContent;
		click('Close Details');
		automations.runs.set([], undefined);
		historyServices.sessionsChanged.fire({ added: [], removed: [session], changed: [] });
		assert.deepStrictEqual({ before, hydrated, historyAfterClose: container.querySelector('.automations-modal-history') }, {
			before: 'These sessions aren\'t available yet.', hydrated: 'Alpha manual', historyAfterClose: null,
		});
	});

	test('unavailable history is not described as an empty history', () => {
		const { container, automations } = setup();
		automations.runs.set([], undefined);
		automations.catalogueState.set('unavailable', undefined);
		container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
		const history = () => ({ hidden: container.querySelector<HTMLElement>('.automations-modal-history')!.hidden, message: container.querySelector('.automations-modal-history-message')?.textContent });
		const unavailable = history();
		automations.catalogueState.set('ready', undefined);
		// A list that may be missing sessions says nothing rather than "No sessions yet."; an empty one hides.
		assert.deepStrictEqual({ unavailable, empty: history() }, {
			unavailable: { hidden: false, message: '' },
			empty: { hidden: true, message: 'No sessions yet.' },
		});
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
			detailsHidden: container.querySelector<HTMLElement>('.management-modal-detail')?.hidden,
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
			const row = container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!;
			row.click();
			// The table and panel show a colored status icon; the words are in their labels and the Accessible View.
			snapshots.push([
				row.getAttribute('aria-label')!.includes(label),
				container.querySelector('.management-modal-detail-content .automations-modal-status-row')!.getAttribute('aria-label')!.includes(label),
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

	test('the details panel menu leaves out its Run now and Edit buttons and uses On and Off wording', () => {
		const { container, menuService, contextMenus } = setup();
		container.querySelectorAll<HTMLElement>('.management-modal-collection .monaco-list-row')[1].click();
		[...container.querySelectorAll<HTMLElement>('.automations-modal-detail-actions .monaco-button')].at(-1)!.click();
		const menu = contextMenus.at(-1)!;
		const actions = getFlatActionBarActions(menuService.getMenuActions(menu.menuId!, menu.contextKeyService!, menu.menuActionOptions)).filter(action => action.id !== 'vs.actions.separator');
		assert.deepStrictEqual(actions.map(action => action.label), ['Turn Off', 'Duplicate...', 'Export...', 'Delete...']);
	});

	test('details keep the control that has focus when the same automation renders again', () => {
		const { container, automations } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
		const runNow = container.querySelector<HTMLElement>('.automations-modal-detail-actions .monaco-button')!;
		runNow.focus();
		automations.automations.set([tableAutomation('alpha', 'Alpha renamed')], undefined);
		assert.deepStrictEqual({ focused: dom.getActiveElement() === runNow, label: runNow.getAttribute('aria-label') }, { focused: true, label: 'Run Alpha renamed now' });
	});

	test('a pull request result opens beside the run\'s session the way session results do', async () => {
		const { container, automations, historyServices, openedRuns } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		const link = URI.parse('https://github.com/owner/repo/pull/1');
		const session = { ...createTestSession('Alpha run').session, artifacts: constObservable([{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'Fix the build', isArtifact: true, link }]) };
		historyServices.sessions.sessions = [session];
		automations.runs.set([{ id: 'run', automationId: 'alpha', sessionResource: session.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' }], undefined);
		container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
		container.querySelector<HTMLElement>('.automations-modal-result')!.click();
		await timeout(0);
		assert.deepStrictEqual({ openedRuns, opened: historyServices.opened }, {
			openedRuns: [session.resource.toString()],
			opened: [{ resource: link.toString(), options: { openExternal: true, allowContributedOpeners: true, fromUserGesture: true } }],
		});
	});

	test('results follow the latest run resource as sessions resolve', async () => {
		const { container, automations, historyServices, openedRuns } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		const first = URI.parse('test:/first');
		const second = URI.parse('test:/second');
		const session = { ...createTestSession('Run').session, artifacts: constObservable([{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'Result', isArtifact: true, link: URI.parse('https://github.com/owner/repo/pull/1') }]) };
		let resolved = false;
		historyServices.sessions.getSession = () => resolved ? session : undefined;
		const run = (resource: URI) => ({ id: 'run', automationId: 'alpha', sessionResource: resource, status: 'completed' as const, trigger: 'manual' as const, startedAt: '2026-02-01T10:00:00Z' });
		automations.runs.set([run(first)], undefined);
		container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
		automations.runs.set([run(second)], undefined);
		resolved = true;
		historyServices.sessionChanged.fire([{ session, kind: 'added' }]);
		const result = container.querySelector<HTMLElement>('.automations-modal-result')!;
		result.focus();
		historyServices.sessionChanged.fire([{ session: createTestSession('Other').session, kind: 'changed' }]);
		assert.strictEqual(container.querySelector('.automations-modal-result'), result);
		assert.strictEqual(document.activeElement, result);
		result.click();
		await timeout(0);
		automations.runs.set([run(first)], undefined);
		container.querySelector<HTMLElement>('.automations-modal-result')!.click();
		await timeout(0);
		resolved = false;
		historyServices.sessionChanged.fire([{ session, kind: 'removed' }]);
		assert.deepStrictEqual({ openedRuns, result: container.querySelector('.automations-modal-result') }, { openedRuns: [second.toString(), first.toString()], result: null });
	});

	test('missing last-run history is unknown until settled without disabling mutations', () => {
		const { container, automations, widget } = setup(false, [tableAutomation('alpha', 'Alpha')]);
		automations.runs.set([], undefined);
		const snapshots = (['loading', 'error', 'unavailable', 'ready'] as const).map(state => {
			automations.historyState.set(state, undefined);
			const row = container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!;
			row.click();
			return {
				lastRun: row.querySelectorAll('.management-modal-cell')[3].textContent,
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
			return container.querySelectorAll('.management-modal-collection .management-modal-cell')[3].textContent;
		});
		assert.deepStrictEqual(incompleteCatalogue, ['Unknown', 'Unknown', 'Unknown']);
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
			firstOptions: ['sessions.automations.refresh', 'sessions.automations.toggleShowSharedByOthers', 'sessions.automations.modal.switchToPreviousView'],
			secondOptions: ['sessions.automations.refresh', 'vs.actions.separator', 'sessions.automations.modal.switchToPreviousView'],
			rootIsModal: false,
			secondCanDelete: true,
		});
	});

	test('create/import submenu uses real contributions instead of an embedded action list', async () => {
		const { container, commands } = setup(false, []);
		const manual = container.querySelector<HTMLElement>('.monaco-button-dropdown .monaco-text-button');
		assert.ok(manual);
		manual.click();
		await timeout(0);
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
		assert.deepStrictEqual(options.actions.map(action => action.id), ['test.localViewOption', 'vs.actions.separator', 'sessions.automations.modal.switchToPreviousView']);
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

	test('provider disconnection disables mutations without showing a warning', () => {
		const { container, automations, widget, filter } = setup();
		filter('all');
		automations.mutable = false;
		automations.unavailableProviders.set([{ id: 'local', label: 'This Computer', unavailableReasonCode: 'disconnected' }], undefined);
		automations.catalogueState.set('unavailable', undefined);
		assert.deepStrictEqual({
			disabled: [...container.querySelectorAll('.management-modal-collection [role="switch"]')].every(element => element.hasAttribute('disabled')),
			rows: container.querySelectorAll('.monaco-list-row').length,
			reason: widget.getAccessibilityContent().includes('disconnected'),
			message: container.querySelector('.management-modal-collection-status')?.textContent,
			warnings: statusItems(container),
		}, { disabled: true, rows: 3, reason: false, message: '3 automations found', warnings: [] });
	});

	test('preserves catalogue failures while suppressing disconnected-only status', () => {
		const { container, automations } = setup();
		// Catalogue errors only show when there are cloud automations.
		automations.catalogueState.set('error', undefined);
		const localError = statusItems(container);
		automations.automations.set([...automations.automations.get(), cloudDaily], undefined);
		const cloudError = statusItems(container);
		const disconnected: IAutomationProviderDescriptor = { id: 'wsl', label: 'WSL', unavailableReasonCode: 'disconnected' };
		const states: { items: string[]; message: string | null | undefined }[] = [];
		// The top bar shows the problems; the message only counts what is listed.
		const capture = () => states.push({ items: statusItems(container), message: container.querySelector('.management-modal-collection-status')?.textContent });
		automations.catalogueState.set('unavailable', undefined);
		automations.unavailableProviders.set([disconnected], undefined);
		capture();
		automations.unavailableProviders.set([disconnected, { id: 'old', label: 'Old host', unavailableReasonCode: 'incompatible' }], undefined);
		capture();
		automations.unavailableProviders.set([], undefined);
		capture();
		automations.unavailableProviders.set([disconnected], undefined);
		automations.catalogueState.set('loading', undefined);
		capture();
		automations.catalogueState.set('error', undefined);
		capture();
		automations.catalogueState.set('unavailable', undefined);
		capture();
		automations.automations.set([], undefined);
		capture();
		automations.catalogueState.set('ready', undefined);
		capture();

		assert.deepStrictEqual({ localError, cloudError, states }, {
			localError: [],
			cloudError: ['error: Some automations couldn\'t be loaded'],
			states: [
				{ items: [], message: '3 automations found' },
				{ items: ['warning: Old host needs an update'], message: '3 automations found' },
				{ items: [], message: '3 automations found' },
				{ items: ['progress: Loading automations...'], message: '' },
				{ items: ['error: Some automations couldn\'t be loaded'], message: '3 automations found' },
				{ items: [], message: '3 automations found' },
				{ items: [], message: '0 automations found' },
				{ items: [], message: '0 automations found' },
			],
		});
	});

	test('a disconnected remote count is informational, not a warning', async () => {
		const entry: IRemoteAgentHostEntry = { name: 'Remote', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'remote', clusterId: 'use' } };
		const remote = new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConfiguredEntries = BaseEvent.None;
			override readonly onDidChangeConnections = BaseEvent.None;
			override readonly configuredEntries: readonly IRemoteAgentHostEntry[] = [entry];
			override readonly connections = [];
		}();
		const { container, configurationService, automations } = setup(false, undefined, remote);
		for (const setting of [RemoteAgentHostsEnabledSettingId, ENVIRONMENT_PICKER_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]) {
			await configurationService.setUserConfiguration(setting, true);
		}
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]),
			change: { keys: [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING], overrides: [] },
			affectsConfiguration: key => key === ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING,
		});
		// The remote that isn't connected is still listed, as unavailable.
		const tunnel: IAutomationProviderDescriptor = { id: `agenthost-${agentHostAuthority(getEntryAddress(entry))}`, label: entry.name, unavailableReasonCode: 'disconnected' };
		automations.unavailableProviders.set([tunnel], undefined);

		const snapshot = () => ({ environments: environments(container), items: statusItems(container) });
		const informational = snapshot();
		const disconnected: IAutomationProviderDescriptor = { id: 'wsl', label: 'WSL', unavailableReasonCode: 'disconnected' };
		automations.unavailableProviders.set([tunnel, disconnected, { id: 'old', label: 'Old host', unavailableReasonCode: 'incompatible' }], undefined);
		const mixed = snapshot();
		automations.unavailableProviders.set([tunnel, disconnected], undefined);

		assert.deepStrictEqual({ informational, mixed, disconnectedAgain: snapshot() }, {
			informational: { environments: '0/1', items: [] },
			mixed: { environments: '0/1', items: ['warning: Old host needs an update'] },
			disconnectedAgain: { environments: '0/1', items: [] },
		});
	});

	test('environment connect shows progress, falls back when missing, and restores retry after failure', async () => {
		store.add(CommandsRegistry.registerCommand('sessions.connectRemote', () => true));
		const entry: IRemoteAgentHostEntry = { name: 'Remote', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'remote', clusterId: 'use' } };
		const { container, configurationService, automations, contextView, commands, connect } = setup(false, undefined, new TableRemoteService([entry]));
		await enableRemoteManagement(configurationService);
		const providerId = `agenthost-${agentHostAuthority(getEntryAddress(entry))}`;
		automations.unavailableProviders.set([{ id: providerId, label: entry.name, unavailableReasonCode: 'disconnected' }], undefined);
		const show = () => container.querySelector<HTMLElement>('.automations-modal-remotes')!.click();
		const button = () => contextView.container?.querySelector<HTMLElement>('.automations-modal-environment-connect');
		const first = new DeferredPromise<boolean>();
		connect.result = first.p;
		show();
		button()!.click();
		const pending = { text: contextView.container?.textContent?.includes('Connecting...'), button: !!button() };
		await first.complete(false);
		await timeout(0);
		const fallback = { closed: !contextView.container, commands: commands.map(command => command.id).slice(-3) };
		show();
		const retry = !!button();
		const second = new DeferredPromise<boolean>();
		connect.result = second.p;
		button()!.click();
		await second.complete(true);
		await timeout(0);
		assert.deepStrictEqual({ pending, fallback, retry, success: { open: !!contextView.container, retry: !!button(), lastCommand: commands.at(-1)?.id } }, {
			pending: { text: true, button: false },
			fallback: { closed: true, commands: ['sessions.connectRemote', 'workbench.action.closeModalEditor', 'sessions.openRemotes'] },
			retry: true,
			success: { open: true, retry: true, lastCommand: 'sessions.connectRemote' },
		});
	});

	test('follows main visibility for shared automations created by others', async () => {
		const { automations, names, openContextMenu, menuService, filter, historyServices, clickCategory, container } = setup();
		filter('all');
		automations.automations.set([
			...automations.automations.get(),
			tableAutomation('other', 'Other shared', { ownership: 'repository', isCreatedByCurrentUser: false }),
		], undefined);
		// Session history follows the same visibility.
		const otherSession = createTestSession('Other run', { resourceId: 'local/other-run', status: SessionStatus.Completed }).session;
		historyServices.sessions.sessions = [otherSession];
		automations.runs.set([{ id: 'other-run', automationId: 'other', sessionResource: otherSession.resource, status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' }], undefined);
		const sessions = () => {
			clickCategory('runs');
			const listed = [...container.querySelectorAll('.automations-modal-runs-page .session-title')].map(title => title.textContent);
			clickCategory('all');
			return listed;
		};
		const action = () => getFlatActionBarActions(menuService.getMenuActions(AgentsWindowMenus.AutomationsModalViewOptions, openContextMenu(0).contextKeyService!))
			.find(action => action.id === AutomationCommands.showSharedByOthers.id)!;
		const snapshot = () => ({ names: names(), sessions: sessions(), checked: action().checked });
		const hidden = snapshot();
		await action().run();
		const shown = snapshot();
		await action().run();
		assert.deepStrictEqual({ hidden, shown, hiddenAgain: snapshot() }, {
			hidden: { names: ['Alpha manual', 'Bravo daily', 'Charlie shared'], sessions: [], checked: false },
			shown: { names: ['Alpha manual', 'Bravo daily', 'Charlie shared', 'Other shared'], sessions: ['Other shared'], checked: true },
			hiddenAgain: { names: ['Alpha manual', 'Bravo daily', 'Charlie shared'], sessions: [], checked: false },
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
		const row = (name: string) => [...fixture.container.querySelectorAll<HTMLElement>('.management-modal-collection .monaco-list-row')].find(row => row.querySelector('.management-modal-cell')?.textContent === name);
		return { ...fixture, row };
	}

	test('an automation whose details are open stays listed when its state changes, until the filter changes', async () => {
		const { container, names, openContextMenu, filter } = setup(true);
		container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
		await openContextMenu(0).getActions().find(action => action.id === AutomationCommands.disable.id)!.run();
		const detail = container.querySelector<HTMLElement>('.management-modal-detail')!;
		const turnedOff = { names: names(), open: !detail.hidden, title: detail.querySelector('h3')?.textContent };
		filter('enabled');
		assert.deepStrictEqual({ turnedOff, refiltered: { names: names(), open: !detail.hidden } }, {
			turnedOff: { names: ['Alpha manual', 'Bravo daily'], open: true, title: 'Alpha manual' },
			refiltered: { names: ['Bravo daily'], open: false },
		});
	});

	test('state filter starts on Enabled, counts what can still run and never changes an automation', () => {
		const { container, names, filter, commands, updates } = setupStates();
		const segments = () => [...container.querySelectorAll('.management-modal-segment')].map(segment => `${segment.textContent} ${segment.getAttribute('aria-checked')}`);
		const initial = { segments: segments(), names: names() };
		filter('disabled');
		const disabled = names();
		filter('all');
		// The one-time automation is a scheduled message, so the list leaves it out.
		assert.deepStrictEqual({ initial, disabled, all: names(), segments: segments(), mutations: [...commands.map(command => command.id), ...updates.map(update => update.id)] }, {
			initial: { segments: ['All3 false', 'Enabled2 true', 'Disabled1 false'], names: ['On daily', 'Remote daily'] },
			disabled: ['Off daily'],
			all: ['Off daily', 'On daily', 'Remote daily'],
			segments: ['All3 true', 'Enabled2 false', 'Disabled1 false'],
			mutations: [],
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
		const refresh = container.querySelector<HTMLElement>('.automations-modal-refresh')!;
		const disconnected = statusItems(container);
		click('Refresh Automations');
		click('Refreshing Automations');
		const busy = { requests: requests.length, busy: refresh.getAttribute('aria-busy'), disabled: refresh.classList.contains('disabled') };
		await requests[0].error(new Error('Network unreachable'));
		await timeout(0);
		// Refresh reaches GitHub for cloud automations, so its failure only shows once there are some.
		const failedLocal = statusItems(container);
		automations.automations.set([...automations.automations.get(), cloudDaily], undefined);
		const failedCloud = statusItems(container);
		click('Refresh Automations');
		await requests[1].complete();
		await timeout(0);
		// A disconnected host isn't a problem: it keeps its automations and reconnects from the environments button.
		assert.deepStrictEqual({ disconnected, busy, failed: { local: failedLocal, cloud: failedCloud }, recovered: statusItems(container) }, {
			disconnected: [], busy: { requests: 1, busy: 'true', disabled: true }, failed: { local: [], cloud: ['error: Couldn\'t refresh automations'] }, recovered: [],
		});
	});

	test('Session history says when sessions may be missing or couldn\'t be refreshed, and offers Refresh and Manage Remotes there', async () => {
		const devBox: IRemoteAgentHostEntry = { name: 'Dev Box', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'dev-box', clusterId: 'test' } };
		const { container, automations, configurationService, commands } = setup(false, undefined, new TableRemoteService([devBox]));
		const requests: DeferredPromise<void>[] = [];
		automations.foregroundRefresh = () => {
			const request = new DeferredPromise<void>();
			requests.push(request);
			return request.p;
		};
		container.querySelector<HTMLElement>('.management-modal-nav-item[data-id="runs"]')!.click();
		const page = container.querySelector<HTMLElement>('.automations-modal-runs-page')!;
		const actions = () => [...page.querySelectorAll<HTMLElement>('.automations-modal-history-recovery:not([hidden]) .monaco-button:not([hidden])')];
		// The page hides the top bar, so the list's notice carries the way to recover.
		const sessions = () => ({
			message: page.querySelector('.automations-modal-history-message')?.textContent,
			actions: actions().map(button => `${button.textContent}${button.classList.contains('disabled') ? ' (disabled)' : ''}`),
		});
		const settled = sessions();
		automations.catalogueState.set('unavailable', undefined);
		const partial = sessions();
		await enableRemoteManagement(configurationService);
		const reconnectable = sessions();
		automations.historyState.set('error', undefined);
		const failed = sessions();
		actions()[0].click();
		const refreshing = sessions();
		await requests[0].complete();
		await timeout(0);
		actions()[1].click();
		await timeout(0);
		assert.deepStrictEqual({ settled, partial, reconnectable, failed, refreshing, refreshed: sessions().actions, opened: commands.map(command => command.id).slice(-2), topbarHidden: container.querySelector<HTMLElement>('.management-modal-filters')!.hidden }, {
			settled: { message: 'These sessions aren\'t available yet.', actions: [] },
			partial: { message: 'Some sessions may be unavailable.', actions: ['Refresh'] },
			reconnectable: { message: 'Some sessions may be unavailable.', actions: ['Refresh', 'Manage Remotes'] },
			failed: { message: 'Sessions couldn\'t be refreshed. Showing the sessions available.', actions: ['Refresh', 'Manage Remotes'] },
			refreshing: { message: 'Sessions couldn\'t be refreshed. Showing the sessions available.', actions: ['Refreshing... (disabled)', 'Manage Remotes'] },
			refreshed: ['Refresh', 'Manage Remotes'],
			opened: ['workbench.action.closeModalEditor', 'sessions.openRemotes'],
			topbarHidden: true,
		});
	});

	test('a failed session offers Run Again once, and one-time automations say why they cannot run again', async () => {
		const { container, automations, historyServices, runs, dispatch, filter, row, widget } = setupStates();
		const failed = createTestSession('On failed', { resourceId: 'local/on-failed', status: SessionStatus.Error }).session;
		const onceFailed = createTestSession('Once failed', { resourceId: 'local/once-failed', status: SessionStatus.Error }).session;
		historyServices.sessions.sessions = [failed, onceFailed];
		automations.runs.set([
			{ id: 'on-failed', automationId: 'on', sessionResource: failed.resource, status: 'failed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z' },
			// Only GitHub has this run, so its row has no session but still offers Run Again.
			{ id: 'on-cloud-failed', automationId: 'on', status: 'failed', trigger: 'manual', startedAt: '2026-02-01T09:00:00Z', externalResource: URI.parse('https://github.com/owner/repo/tasks/1') },
			{ id: 'once-run', automationId: 'once', sessionResource: onceFailed.resource, status: 'failed', trigger: 'manual', startedAt: '2026-01-01T09:00:00Z' },
		], undefined);
		const pending = new DeferredPromise<IAutomationRunDispatch>();
		dispatch.result = pending.p;
		filter('all');
		const runAgain = () => container.querySelector<HTMLElement>('.automations-modal-history .action-label.codicon-refresh');
		row('On daily')!.click();
		await timeout(100);
		const offered = container.querySelectorAll('.automations-modal-history .action-label.codicon-refresh').length;
		runAgain()!.click();
		await Promise.resolve();
		runAgain()!.click();
		await timeout(100);
		const whileStarting = { dispatched: runs.map(run => run.id), disabled: runAgain()!.classList.contains('disabled') };
		// One-time automations leave the table, so their sessions are reached from Session history.
		container.querySelector<HTMLElement>('.management-modal-nav-item[data-id="runs"]')!.click();
		await timeout(100);
		const onceRunAgain = () => [...container.querySelectorAll<HTMLElement>('.automations-modal-runs-page .monaco-list-row')]
			.find(row => row.querySelector('.session-title')?.textContent === 'Ran once')?.querySelector<HTMLElement>('.action-label.codicon-refresh');
		const oneTime = { disabled: onceRunAgain()?.classList.contains('disabled'), reason: widget.getAccessibilityContent().includes('One-time automations run only once, so this one can\'t run again.') };
		onceRunAgain()?.click();
		await pending.complete({ kind: 'accepted' });
		assert.deepStrictEqual({ offered, whileStarting, oneTime, dispatched: runs.map(run => run.id) }, {
			offered: 2,
			whileStarting: { dispatched: ['on'], disabled: true },
			oneTime: { disabled: true, reason: true },
			dispatched: ['on'],
		});
	});

	test('the modal opens on Session history, which leads the sidebar with Templates, and reopens where it was with focus in search', () => {
		const landing = ({ container, widget }: ReturnType<typeof openModal>) => {
			widget.focus();
			const focused = dom.getActiveElement();
			const detail = container.querySelector<HTMLElement>('.management-modal-detail')!;
			return {
				sidebar: [...container.querySelectorAll<HTMLElement>('.management-modal-nav-item')].map(item => `${item.querySelector('.management-modal-nav-label')?.textContent}${item.getAttribute('aria-current') === 'page' ? ' (current)' : ''}`),
				heading: container.querySelector('.management-modal-titles h2')?.textContent,
				sessions: container.querySelector('.automations-modal-runs-page .automations-modal-history')?.getAttribute('aria-label'),
				details: detail.hidden ? undefined : detail.querySelector('h3')?.textContent,
				focused: focused?.getAttribute('aria-label') ?? focused?.textContent,
			};
		};
		const first = openModal();
		const opened = landing(first);
		first.clickCategory('personal');
		first.container.querySelector<HTMLElement>('.management-modal-collection .monaco-list-row')!.click();
		const second = openModal();
		second.widget.restoreViewState(first.widget.getViewState());
		// Session history and Templates have no search, so their item in the sidebar takes focus.
		assert.deepStrictEqual({ opened, reopened: landing(second) }, {
			opened: { sidebar: ['Session history (current)', 'Templates', 'All automations', 'Personal', 'Cloud', 'Repository'], heading: 'Session history', sessions: 'Sessions started by automations', details: undefined, focused: 'Session history' },
			reopened: { sidebar: ['Session history', 'Templates', 'All automations', 'Personal (current)', 'Cloud', 'Repository'], heading: 'Personal', sessions: undefined, details: 'Alpha manual', focused: 'Search automations' },
		});
	});

	test('choosing a template opens the form with its values', async () => {
		const { container, editDialogs, clickCategory } = openModal();
		clickCategory('templates');
		const template = container.querySelector<HTMLElement>('.automations-modal-template')!;
		template.click();
		await timeout(0);
		assert.deepStrictEqual({ name: editDialogs[0]?.initialValues?.name, existing: editDialogs[0]?.existing, prompt: !!editDialogs[0]?.initialValues?.prompt }, {
			name: template.querySelector('.automations-modal-template-name')?.textContent, existing: undefined, prompt: true,
		});
	});

	test('template accessible names include their source', () => {
		const plugins = ['First', 'Second'].map(label => upcastPartial<IAgentPlugin>({
			uri: URI.file(`/plugins/${label}`),
			label,
			enablement: constObservable(ContributionEnablementState.EnabledProfile),
			automations: constObservable([{
				uri: URI.file(`/plugins/${label}/review`),
				blueprint: { version: 2, id: 'review', name: 'Review', description: 'Review changes', prompt: 'Review', schedule: { interval: 'manual', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0 } },
			}]),
		}));
		const { container, clickCategory, widget } = openModal(false, undefined, undefined, plugins);
		clickCategory('templates');
		const labels = [...container.querySelectorAll<HTMLElement>('.automations-modal-template')].filter(row => row.textContent?.includes('Review changes')).map(row => row.getAttribute('aria-label'));
		assert.deepStrictEqual({ labels, accessibleView: labels.every(label => label && widget.getAccessibilityContent().includes(label)) }, {
			labels: ['Review. Review changes. Manual. From First.', 'Review. Review changes. Manual. From Second.'],
			accessibleView: true,
		});
	});

	test('Session history offers Create with Agent and Create Manually in its page header, and stays on Session history while the form is open or after it is cancelled', async () => {
		const { container, widget, commands, editDialogs, form, agentDrafts, click, clickCategory } = openModal();
		const onSessionHistory = pageActions(container);
		click('Create with Agent');
		await timeout(0);
		const open = new DeferredPromise<void>();
		form.closed = open.p;
		click('Create Manually');
		await timeout(0);
		const whileOpen = { page: widget.domNode.dataset.page, forms: editDialogs.map(options => options.existing?.id ?? 'new') };
		await open.complete();
		await timeout(0);
		const afterClose = widget.domNode.dataset.page;
		clickCategory('all');
		assert.deepStrictEqual({ onSessionHistory, agentDrafts: agentDrafts(), commands: commands.map(command => command.id), whileOpen, afterClose, onAutomations: pageActions(container) }, {
			onSessionHistory: ['Create with Agent', 'Create Manually', 'View options'],
			agentDrafts: 1,
			commands: [AutomationsModalCommands.createWithAgent.id, AutomationCommands.createManually.id],
			whileOpen: { page: 'runs', forms: ['new'] },
			afterClose: 'runs',
			onAutomations: ['Create with Agent', 'Create Manually', 'View options'],
		});
	});
});
