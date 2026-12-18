/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { AutomationDisableConditionKind } from '../../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { stub, useFakeTimers } from 'sinon';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Menu, unthemedMenuStyles } from '../../../../../base/browser/ui/menu/menu.js';
import { Action } from '../../../../../base/common/actions.js';
import '../../../../../base/browser/ui/codicons/codicon/codicon-modifiers.css';
import '../../../../browser/media/style.css';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { DataTransfers } from '../../../../../base/browser/dnd.js';
import { $, EventType, getWindow, ModifierKeyEmitter } from '../../../../../base/browser/dom.js';
import { GestureEvent, EventType as TouchEventType } from '../../../../../base/browser/touch.js';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import type { IDelayedHoverOptions } from '../../../../../base/browser/ui/hover/hover.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ResolvedKeybinding } from '../../../../../base/common/keybindings.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { Schemas } from '../../../../../base/common/network.js';
import { constObservable, IObservable, ISettableObservable, ITransaction, observableValue, transaction } from '../../../../../base/common/observable.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { ExtUri } from '../../../../../base/common/resources.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { getEntryAddress, IRemoteAgentHostConnectionInfo, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IMissionControlEnvironmentService, IMissionControlHost } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { ConfigurationTarget, IConfigurationService, IConfigurationValue } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IConfirmation, IConfirmationResult, IDialogService, IFileDialogService, IPrompt, ISaveDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileContent, IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IAutomationDescriptor, IAutomationRun, IAutomationSchedule, AutomationTarget } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { IAutomationDialogResult, IAutomationDialogService, IShowAutomationDialogOptions } from '../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { automationScheduleToLocal, DAYS_OF_WEEK } from '../../../../../workbench/contrib/chat/common/automations/schedule.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING, CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationRunDispatch, IAutomationRunner, IAutomationRunOperation } from '../../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { AutomationCatalogueState, AutomationMutationGuard, IAutomationProviderConfiguration, IAutomationProviderDescriptor, IAutomationRefreshOptions, IAutomationService, ICreateAutomationOptions, IDeleteAutomationOptions, IGuardedAutomationUpdateResult, IUpdateAutomationOptions } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { ContributionEnablementState } from '../../../../../workbench/contrib/chat/common/enablement.js';
import { IAgentPlugin, IAgentPluginService } from '../../../../../workbench/contrib/chat/common/plugins/agentPluginService.js';
import { resolveOnboardingTarget } from '../../../../../workbench/contrib/onboarding/browser/spotlight/onboardingTarget.js';
import { onboardingScenarioRegistry } from '../../../../../workbench/contrib/onboarding/common/onboardingRegistry.js';
import { OnboardingOutcome } from '../../../../../workbench/contrib/onboarding/common/onboardingScenario.js';
import { IOnboardingScenarioService } from '../../../../../workbench/contrib/onboarding/common/onboardingScenarioService.js';
import { ICustomViewDescriptor, ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { AUTOMATIONS_CUSTOM_VIEW_ID } from '../../../../../workbench/contrib/sessions/browser/automationsConstants.js';
import { registerAutomationCatalogueRefresh } from '../../../automations/browser/automationCommands.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IChat, ISession, SessionStatus, SessionTypeAuthRequirement } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IActionViewItemFactory, IActionViewItemService, NullActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { IHostService } from '../../../../../workbench/services/host/browser/host.js';
import { AutomationsHasItemsContext, CustomViewAllowsPanelContext } from '../../../../common/agentsWindowContextKeys.js';
import { getSessionApplication } from '../../../../../workbench/services/sessions/common/sessionApplication.js';
import { ExternalSessionApplicationBadgeMode, SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING, SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { getShowDisabledAutomations, getShowSharedAutomationsByOthers, setShowDisabledAutomations, setShowSharedAutomationsByOthers } from '../../../../../workbench/contrib/chat/common/automations/automationViewState.js';
import { buildAutomationsAccessibleContent } from '../../browser/views/automationsAccessibility.js';
import { automationRunWithLocalProgress } from '../../browser/views/automationRunProgress.js';
import { AutomationHistoryActionsContribution } from '../../../automations/browser/automationRunHistory.js';
import { createDragEvent, ProtectedModeDataTransfer } from '../../../automations/test/browser/automationDragTestUtils.js';
import { AUTOMATION_TEMPLATES } from '../../browser/views/automationTemplates.js';
import { AutomationsCardsWidget, AutomationsCustomViewContribution, SEEN_PLUGIN_AUTOMATION_TEMPLATES_STORAGE_KEY } from '../../browser/views/automationsView.js';
import { MobileAutomationsView } from '../../../mobile/browser/mobileAutomationsView.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { AUTOMATIONS_TOUR_ID, createAutomationsTour } from '../../../onboardingTours/browser/tours/automationsTour.js';
import { AUTOMATIONS_MODAL_SETTING, AutomationsEditorInput } from '../../../automations/browser/automationsEditorInput.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { EditorInputCapabilities } from '../../../../../workbench/common/editor.js';
import { workbenchInstantiationService, TestPathService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { IPathService } from '../../../../../workbench/services/path/common/pathService.js';
import { ISessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IVoicePlaybackService } from '../../../../../workbench/contrib/chat/common/voicePlaybackService.js';
import { IChatSessionAttentionService } from '../../../../../workbench/contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel, IChatResponseModel } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { toPasteVariableEntry } from '../../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { INewSessionComposerService, NewSessionComposerService } from '../../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { ISessionDraftsService } from '../../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { readNewChatDraftState, writeNewChatDraftState } from '../../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ChatEntitlementContextKeys } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { IMenuService, MenuId, registerAction2, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { AgentsWindowMenus } from '../../../../browser/agentsWindowMenus.js';
import { ArchiveSessionAction } from '../../../../../workbench/contrib/sessions/browser/views/sessionsListActions.js';
import { HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID, MARK_SESSION_READ_COMMAND_ID, MARK_SESSION_UNREAD_COMMAND_ID, OPEN_REMOTES_EDITOR_COMMAND_ID, SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID, UNARCHIVE_SESSION_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { TestCommandService } from './sessionsListTestUtils.js';
import { TestDataTelemetryService } from '../../../../../platform/telemetry/test/common/testTelemetryService.js';
import { stubSessionsHostLayout } from '../../../../test/browser/sessionsHostLayoutTestUtils.js';
import { ITestSessionWithChat, testGridPanes, stubSessionsService } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import '../../browser/views/sessionsViewActions.js';
import '../../../automations/browser/automations.desktop.contribution.js';


const AUTOMATION_ID = 'automation-1';
const RUN_ID = 'run-1';
const SESSION_RESOURCE = URI.parse('vscode-chat-session://test/session-1');
const SECOND_SESSION_RESOURCE = URI.parse('vscode-chat-session://test/session-2');
const FOLDER = URI.parse('file:///workspace');
const ITestAgentSessionsService = createDecorator<object>('agentSessions');

function hourly(): IAutomationSchedule {
	return { interval: 'hourly', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 };
}

function workspaceTarget(): AutomationTarget {
	return { kind: 'workspace', folderUri: FOLDER, isolation: { kind: 'default' } };
}

function getCreateInitialValues(options: IShowAutomationDialogOptions | undefined) {
	return options?.existing ? undefined : options?.initialValues;
}

function automation(overrides: Partial<IAutomationDescriptor> = {}): IAutomationDescriptor {
	return {
		id: AUTOMATION_ID,
		name: 'Daily review',
		prompt: 'Review the workspace',
		schedule: hourly(),
		target: workspaceTarget(),
		enabled: true,
		isCreatedByCurrentUser: true,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...overrides,
	};
}

function run(overrides: Partial<IAutomationRun> = {}): IAutomationRun {
	return {
		id: RUN_ID,
		automationId: AUTOMATION_ID,
		status: 'completed',
		trigger: 'manual',
		startedAt: new Date().toISOString(),
		sessionResource: SESSION_RESOURCE,
		...overrides,
	};
}

function dispatchKeydown(element: HTMLElement, init: KeyboardEventInit & { keyCode: number }): void {
	const event = new KeyboardEvent('keydown', { ...init, bubbles: true });
	Object.defineProperty(event, 'keyCode', { get: () => init.keyCode });
	element.dispatchEvent(event);
}

function moveFocus(from: HTMLElement, to: HTMLElement): void {
	to.focus();
	// The hidden Electron runner updates activeElement without emitting native focus events.
	if (!to.ownerDocument.hasFocus()) {
		from.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: to }));
	}
}

async function waitForSessionActions(): Promise<void> {
	await timeout(100);
}

class FakeAutomationService extends mock<IAutomationService>() {
	override readonly isRefreshing = observableValue(this, false);
	override readonly historyState = observableValue<AutomationCatalogueState>(this, 'ready');
	canStop = true;
	readonly stoppedRuns: string[] = [];
	override canStopRun(run: IAutomationRun): boolean {
		return this.canStop && (run.status === 'running' || run.status === 'pending');
	}
	override async stopRun(run: IAutomationRun): Promise<void> {
		this.stoppedRuns.push(run.id);
	}
	refreshCalls = 0;
	readonly refreshOptions: (IAutomationRefreshOptions | undefined)[] = [];
	refreshFailure: Error | undefined;
	pendingRefresh: Promise<void> | undefined;
	override async refresh(options?: IAutomationRefreshOptions): Promise<void> {
		this.refreshCalls++;
		this.refreshOptions.push(options);
		await this.pendingRefresh;
		if (this.refreshFailure) {
			throw this.refreshFailure;
		}
	}

	private readonly automationValue = observableValue<readonly IAutomationDescriptor[]>(this, []);
	private readonly runValue = observableValue<readonly IAutomationRun[]>(this, []);
	private readonly catalogueStateValue = observableValue<AutomationCatalogueState>(this, 'loading');
	private readonly unavailableProvidersValue = observableValue<readonly IAutomationProviderDescriptor[]>(this, []);
	override readonly automations: IObservable<readonly IAutomationDescriptor[]> = this.automationValue;
	override readonly runs: IObservable<readonly IAutomationRun[]> = this.runValue;
	override readonly catalogueState: IObservable<AutomationCatalogueState> = this.catalogueStateValue;
	override readonly unavailableProviders: IObservable<readonly IAutomationProviderDescriptor[]> = this.unavailableProvidersValue;
	override readonly availableProviders = observableValue<readonly IAutomationProviderDescriptor[]>(this, []);
	updateResult: IGuardedAutomationUpdateResult | undefined;
	updateCalls = 0;
	createError: Error | undefined;
	deleteError: Error | undefined;
	canDelete = true;
	historyChoice = false;
	readonly deleteOptions: (IDeleteAutomationOptions | undefined)[] = [];
	readonly historyStates = new Map<string, 'retained' | 'deleting' | 'interrupted'>();
	readonly deleteHistoryCalls: string[] = [];
	canDeleteHistory = true;

	override supportsDeleteHistoryChoice(): boolean { return this.historyChoice; }
	canUpdate = true;
	publishCreates = true;
	createdAutomation: IAutomationDescriptor | undefined;
	beforeCreate: (() => Promise<void>) | undefined;
	readonly createCalls: ICreateAutomationOptions[] = [];
	readonly deleteCalls: string[] = [];
	readonly guardedUpdateCalls: { id: string; patch: IUpdateAutomationOptions; expected: IAutomationDescriptor }[] = [];

	setAutomations(value: readonly IAutomationDescriptor[]): void {
		this.automationValue.set(value, undefined);
	}

	setRuns(value: readonly IAutomationRun[]): void {
		this.runValue.set(value, undefined);
	}

	setCatalogueState(value: AutomationCatalogueState, tx?: ITransaction): void {
		this.catalogueStateValue.set(value, tx);
	}

	setUnavailableProviders(value: readonly IAutomationProviderDescriptor[]): void {
		this.unavailableProvidersValue.set(value, undefined);
	}

	override getAutomation(id: string): IAutomationDescriptor | undefined {
		return this.automationValue.get().find(item => item.id === id);
	}

	override runsFor(automationId: string): IObservable<readonly IAutomationRun[]> {
		return constObservable(this.runValue.get().filter(item => item.automationId === automationId));
	}

	override async createAutomation(options: ICreateAutomationOptions, mutationGuard?: AutomationMutationGuard): Promise<IAutomationDescriptor> {
		mutationGuard?.();
		this.createCalls.push(options);
		await this.beforeCreate?.();
		if (this.createError) {
			throw this.createError;
		}
		const created = automation({
			id: `created-automation-${this.createCalls.length}`,
			name: options.name,
			prompt: options.prompt,
			schedule: options.schedule,
			target: options.target,
			sessionTemplate: options.sessionTemplate,
			modelId: options.modelId ?? undefined,
			mode: options.mode ?? undefined,
			permissionLevel: options.permissionLevel ?? undefined,
			enabled: options.enabled ?? true,
		});
		this.createdAutomation = created;
		if (this.publishCreates) {
			this.setAutomations([created, ...this.automationValue.get()]);
		}
		return created;
	}

	override async updateAutomation(id: string, patch: IUpdateAutomationOptions): Promise<IAutomationDescriptor> {
		const current = this.getAutomation(id);
		if (!current) {
			throw new Error('missing automation');
		}
		const updated: IAutomationDescriptor = {
			...current,
			name: patch.name ?? current.name,
			prompt: patch.prompt ?? current.prompt,
			schedule: patch.schedule ?? current.schedule,
			target: patch.target ?? current.target,
			modelId: patch.modelId === undefined ? current.modelId : patch.modelId ?? undefined,
			mode: patch.mode === undefined ? current.mode : patch.mode ?? undefined,
			permissionLevel: patch.permissionLevel === undefined ? current.permissionLevel : patch.permissionLevel ?? undefined,
			enabled: patch.enabled ?? current.enabled,
			disableConditions: patch.disableConditions ?? current.disableConditions,
			updatedAt: new Date().toISOString(),
		};
		this.setAutomations(this.automationValue.get().map(item => item.id === id ? updated : item));
		return updated;
	}

	override async updateAutomationIfUnchanged(id: string, patch: IUpdateAutomationOptions, expected: IAutomationDescriptor, mutationGuard?: AutomationMutationGuard): Promise<IGuardedAutomationUpdateResult> {
		this.updateCalls++;
		this.guardedUpdateCalls.push({ id, patch, expected });
		mutationGuard?.();
		return this.updateResult ?? { kind: 'updated', automation: await this.updateAutomation(id, patch) };
	}

	override async deleteAutomation(id: string, mutationGuard?: AutomationMutationGuard, options?: IDeleteAutomationOptions): Promise<void> {
		mutationGuard?.();
		this.deleteOptions.push(options);
		this.deleteCalls.push(id);
		if (this.deleteError) {
			throw this.deleteError;
		}
		this.setAutomations(this.automationValue.get().filter(item => item.id !== id));
		if (options?.deleteHistory !== false) {
			this.setRuns(this.runValue.get().filter(run => run.automationId !== id));
		}
	}

	override canDeleteAutomation(): boolean {
		return this.canDelete;
	}

	override getAutomationHistoryName(id: string): string | undefined {
		return this.historyStates.has(id) ? 'Daily review' : undefined;
	}

	override getAutomationHistoryState(id: string) {
		return this.historyStates.get(id);
	}

	override canDeleteAutomationHistory(id: string): boolean {
		return this.canDeleteHistory && this.historyStates.has(id);
	}

	override async deleteAutomationHistory(id: string): Promise<void> {
		this.deleteHistoryCalls.push(id);
		if (this.deleteError) {
			throw this.deleteError;
		}
		this.historyStates.delete(id);
		this.setRuns(this.runValue.get().filter(run => run.automationId !== id));
	}

	override canUpdateAutomation(): boolean {
		return this.canUpdate;
	}

	override canRunAutomation(): boolean { return true; }
}

class TestContextMenuService extends mock<IContextMenuService>() {
	override readonly onDidShowContextMenu = Event.None;
	override readonly onDidHideContextMenu = Event.None;
	delegate: IContextMenuDelegate | undefined;
	menuDelegate: IContextMenuMenuDelegate | undefined;
	readonly menuDelegates: IContextMenuMenuDelegate[] = [];

	override showContextMenu(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): void {
		if (this.isMenuDelegate(delegate)) {
			this.menuDelegate = delegate;
			this.menuDelegates.push(delegate);
		} else {
			this.delegate = delegate;
		}
	}

	private isMenuDelegate(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): delegate is IContextMenuMenuDelegate {
		return (<IContextMenuMenuDelegate>delegate).menuId instanceof MenuId;
	}
}

class FakeAutomationDialogService extends mock<IAutomationDialogService>() {
	result: IAutomationDialogResult | undefined;
	error: Error | undefined;
	beforeReturn: (() => void) | undefined;
	showCalls = 0;
	lastOptions: IShowAutomationDialogOptions | undefined;
	readonly commitErrors: string[] = [];
	readonly commitFailed = new DeferredPromise<void>();

	override async showAutomationDialog(options: IShowAutomationDialogOptions): Promise<IAutomationDialogResult | undefined> {
		this.showCalls++;
		this.lastOptions = options;
		if (this.error) {
			throw this.error;
		}
		this.beforeReturn?.();
		if (this.result && options.commit) {
			try {
				await options.commit(this.result);
			} catch (error) {
				this.commitErrors.push(getErrorMessage(error));
				void this.commitFailed.complete();
				return undefined;
			}
		}
		return this.result;
	}
}

class FakeAgentPluginService extends mock<IAgentPluginService>() {
	override readonly plugins = observableValue<readonly IAgentPlugin[]>(this, []);

	setPlugins(plugins: readonly IAgentPlugin[]): void {
		this.plugins.set(plugins, undefined);
	}
}

class TestLogService extends NullLogService {
	readonly errors: { message: string | Error; args: readonly unknown[] }[] = [];

	override error(message: string | Error, ...args: unknown[]): void {
		this.errors.push({ message, args });
	}
}

class FakeDialogService extends mock<IDialogService>() {
	readonly errors: { message: string; detail: string }[] = [];
	readonly infos: string[] = [];
	readonly confirmations: IConfirmation[] = [];
	readonly prompts: IPrompt<unknown>[] = [];
	readonly errorCalled = new DeferredPromise<void>();
	readonly infoCalled = new DeferredPromise<void>();
	confirmResult: IConfirmationResult = { confirmed: false };
	promptButtonIndex = -1;

	override async prompt<T>(prompt: IPrompt<T>) {
		this.prompts.push(prompt);
		return { result: await prompt.buttons?.[this.promptButtonIndex]?.run({}) };
	}

	override async confirm(confirmation: IConfirmation): Promise<IConfirmationResult> {
		this.confirmations.push(confirmation);
		return this.confirmResult;
	}

	override async error(message: string, detail?: string): Promise<void> {
		this.errors.push({ message, detail: detail ?? '' });
		this.errorCalled.complete();
	}

	override async info(message: string): Promise<void> {
		this.infos.push(message);
		this.infoCalled.complete();
	}
}

class TestKeybindingService extends MockKeybindingService {
	readonly lookupCalls: { commandId: string; context: IContextKeyService | undefined; enforceContextCheck: boolean | undefined }[] = [];

	override lookupKeybinding(commandId: string, context?: IContextKeyService, enforceContextCheck?: boolean) {
		this.lookupCalls.push({ commandId, context, enforceContextCheck });
		return undefined;
	}
}

class FakeRunner extends mock<IAutomationRunner>() {
	whenDispatched: Promise<IAutomationRunDispatch> = Promise.resolve({ kind: 'notStarted', reason: 'targetUnavailable' });
	runCalls = 0;

	override runOnce(_automation: IAutomationDescriptor, _token?: CancellationToken): IAutomationRunOperation {
		this.runCalls++;
		return { whenDispatched: this.whenDispatched, whenCompleted: Promise.resolve() };
	}
}

class FakeSessionsService extends mock<ISessionsService>() {
	readonly gridShown = constObservable<readonly (ITestSessionWithChat | undefined)[]>([]);
	override readonly slotPanes = testGridPanes(this.gridShown);
	readonly activeSession = constObservable<ITestSessionWithChat | undefined>(undefined);
	readonly openGate = new DeferredPromise<void>();
	readonly openStarted = new DeferredPromise<void>();
	openCalls = 0;
	openNewSessionCalls = 0;
	error: Error | undefined;

	constructor(private readonly onOpen: () => Promise<void>) {
		super();
	}

	override async openSession(): Promise<void> {
		this.openCalls++;
		void this.openStarted.complete();
		await this.openGate.p;
		if (this.error) {
			throw this.error;
		}
		await this.onOpen();
	}

	override async openNewSession() {
		this.openNewSessionCalls++;
		return { session: undefined, trustDeclined: false };
	}
}

class FakeSessionsManagementService extends mock<ISessionsManagementService>() implements IDisposable {
	readonly resolved: URI[] = [];
	override async resolveSessionResource(resource: URI): Promise<URI> {
		this.resolved.push(resource);
		return resource;
	}
	private readonly sessionDeletedEmitter = new Emitter<ISession>();
	private readonly sessionsChangedEmitter = new Emitter<ISessionsChangeEvent>();
	private readonly deletedSessionResources = new Set<string>();
	private readonly additionalSessions = new Map<string, ISession>();
	override readonly onDidDeleteSession = this.sessionDeletedEmitter.event;
	override readonly onDidChangeSessions = this.sessionsChangedEmitter.event;
	providerSessionTypes: ReturnType<ISessionsManagementService['getAllProviderSessionTypes']> = [];
	override getAllProviderSessionTypes() {
		return this.providerSessionTypes;
	}
	sessionExists = true;
	private firstSessionCataloged = true;
	onGetSessions: (() => void) | undefined;
	readonly isRead = observableValue<boolean>(this, false);
	readonly secondIsRead = observableValue<boolean>(this, false);
	readonly isArchived = observableValue<boolean>(this, false);
	readonly isAutomation = observableValue<boolean>(this, false);
	readonly sessionStatus = observableValue<SessionStatus>(this, SessionStatus.Completed);
	readonly capabilities = observableValue(this, { supportsMultipleChats: false, supportsDelete: true, supportsRename: true });
	readonly application = observableValue('application', getSessionApplication('vscode'));
	readonly session = upcastPartial<ISession>({
		resource: SESSION_RESOURCE,
		sessionId: 'test/session-1',
		providerId: 'test',
		sessionType: 'test',
		application: this.application,
		icon: Codicon.account,
		createdAt: new Date(),
		workspace: constObservable({
			uri: FOLDER,
			label: 'workspace',
			icon: Codicon.folder,
			folders: [],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
		}),
		isQuickChat: constObservable(false),
		isAutomation: this.isAutomation,
		title: constObservable('Daily review'),
		updatedAt: constObservable(new Date()),
		isRead: this.isRead,
		capabilities: this.capabilities,
		status: this.sessionStatus,
		modelId: constObservable(undefined),
		mode: constObservable(undefined),
		loading: constObservable(false),
		isArchived: this.isArchived,
		description: constObservable(undefined),
		lastTurnEnd: constObservable(undefined),
		chats: constObservable<readonly IChat[]>([]),
		mainChat: constObservable(upcastPartial<IChat>({
			updatedAt: constObservable(new Date()),
			status: this.sessionStatus,
			isRead: this.isRead,
			changes: constObservable([]),
			changesets: constObservable([]),
		})),
	});
	readonly secondSession = upcastPartial<ISession>({
		resource: SECOND_SESSION_RESOURCE,
		sessionId: 'test/session-2',
		providerId: 'test',
		sessionType: 'test',
		icon: Codicon.account,
		createdAt: new Date(),
		workspace: constObservable({
			uri: FOLDER,
			label: 'workspace',
			icon: Codicon.folder,
			folders: [],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
		}),
		isQuickChat: constObservable(false),
		title: constObservable('Second daily review'),
		updatedAt: constObservable(new Date()),
		isRead: this.secondIsRead,
		capabilities: this.capabilities,
		status: this.sessionStatus,
		modelId: constObservable(undefined),
		mode: constObservable(undefined),
		loading: constObservable(false),
		isArchived: constObservable(false),
		description: constObservable(undefined),
		lastTurnEnd: constObservable(undefined),
		chats: constObservable<readonly IChat[]>([]),
		mainChat: constObservable(upcastPartial<IChat>({
			updatedAt: constObservable(new Date()),
			status: this.sessionStatus,
			isRead: this.secondIsRead,
			changes: constObservable([]),
			changesets: constObservable([]),
		})),
	});
	markAllReadCalls = 0;
	markAllReadSessionCount = 0;
	getSessionCalls = 0;
	deleteSessionCalls = 0;
	readonly archived: ISession[] = [];
	cancelCurrentRequestCalls = 0;
	deleteError: Error | undefined;
	cancelError: Error | undefined;
	readonly markAllReadCompleted = new DeferredPromise<void>();

	override getSessions(): ISession[] {
		this.onGetSessions?.();
		if (!this.sessionExists) {
			return [];
		}
		return [...(this.firstSessionCataloged ? [this.session] : []), this.secondSession, ...this.additionalSessions.values()]
			.filter(session => !this.deletedSessionResources.has(session.resource.toString()));
	}

	override getSession(resource: URI): ISession | undefined {
		this.getSessionCalls++;
		if (!this.sessionExists) {
			return undefined;
		}
		if (this.deletedSessionResources.has(resource.toString())) {
			return undefined;
		}
		if (resource.toString() === SESSION_RESOURCE.toString()) {
			return this.session;
		}
		if (resource.toString() === SECOND_SESSION_RESOURCE.toString()) {
			return this.secondSession;
		}
		return this.additionalSessions.get(resource.toString());
	}

	override async markRead(session: ISession): Promise<void> {
		if (session === this.session) {
			this.isRead.set(true, undefined);
		} else if (session === this.secondSession) {
			this.secondIsRead.set(true, undefined);
		}
	}

	override async deleteSession(session: ISession): Promise<void> {
		this.deleteSessionCalls++;
		if (this.deleteError) {
			throw this.deleteError;
		}
		this.deletedSessionResources.add(session.resource.toString());
		this.sessionDeletedEmitter.fire(session);
	}

	override async archiveSession(session: ISession): Promise<void> {
		this.archived.push(session);
		if (session.sessionId === this.session.sessionId) {
			this.isArchived.set(true, undefined);
		}
	}

	override async cancelCurrentRequest(): Promise<void> {
		this.cancelCurrentRequestCalls++;
		if (this.cancelError) {
			throw this.cancelError;
		}
	}

	override async markAllRead(sessions: readonly ISession[]): Promise<void> {
		this.markAllReadCalls++;
		this.markAllReadSessionCount = sessions.length;
		for (const session of sessions) {
			await this.markRead(session);
		}
		this.markAllReadCompleted.complete();
	}

	setRead(isRead: boolean): void {
		this.isRead.set(isRead, undefined);
	}

	setSupportsDelete(supportsDelete: boolean): void {
		this.capabilities.set({ supportsMultipleChats: false, supportsDelete, supportsRename: true }, undefined);
	}

	setCapabilities(supportsDelete: boolean, supportsRename: boolean): void {
		this.capabilities.set({ supportsMultipleChats: false, supportsDelete, supportsRename }, undefined);
	}

	setApplication(id: string, label?: string): void {
		this.application.set(getSessionApplication(id, label), undefined);
	}

	addSession(resource: URI, title: string, sessionStatus: IObservable<SessionStatus> = this.sessionStatus): void {
		this.additionalSessions.set(resource.toString(), upcastPartial<ISession>({
			...this.session,
			resource,
			sessionId: resource.path,
			title: constObservable(title),
			isRead: constObservable(true),
			status: sessionStatus,
		}));
	}

	setFirstSessionCataloged(cataloged: boolean): void {
		this.firstSessionCataloged = cataloged;
		this.sessionsChangedEmitter.fire({
			added: cataloged ? [this.session] : [],
			removed: cataloged ? [] : [this.session],
			changed: [],
		});
	}

	dispose(): void {
		this.sessionDeletedEmitter.dispose();
		this.sessionsChangedEmitter.dispose();
	}
}

class FakeRemoteAgentHostService extends mock<IRemoteAgentHostService>() implements IDisposable {
	private readonly connectionsEmitter = new Emitter<void>();
	private readonly configuredEntriesEmitter = new Emitter<void>();
	private _connections: readonly IRemoteAgentHostConnectionInfo[] = [];
	private _configuredEntries: readonly IRemoteAgentHostEntry[] = [];

	override readonly onDidChangeConnections = this.connectionsEmitter.event;
	override readonly onDidChangeConfiguredEntries = this.configuredEntriesEmitter.event;

	override get connections(): readonly IRemoteAgentHostConnectionInfo[] {
		return this._connections;
	}

	override get configuredEntries(): readonly IRemoteAgentHostEntry[] {
		return this._configuredEntries;
	}

	setConnections(connections: readonly IRemoteAgentHostConnectionInfo[]): void {
		this._connections = connections;
		this.connectionsEmitter.fire();
	}

	setConfiguredEntries(configuredEntries: readonly IRemoteAgentHostEntry[]): void {
		this._configuredEntries = configuredEntries;
		this.configuredEntriesEmitter.fire();
	}

	dispose(): void {
		this.connectionsEmitter.dispose();
		this.configuredEntriesEmitter.dispose();
	}
}

class FakeMissionControlEnvironmentService extends mock<IMissionControlEnvironmentService>() {
	override readonly hosts = observableValue<readonly IMissionControlHost[]>(this, []);

	setHosts(hosts: readonly IMissionControlHost[]): void {
		this.hosts.set(hosts, undefined);
	}
}

function tunnelEntry(name: string, tunnelId: string): IRemoteAgentHostEntry {
	return {
		name,
		connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId, clusterId: 'test' },
	};
}

function githubEnvironmentEntry(name: string, environmentId: string): IRemoteAgentHostEntry {
	return {
		name,
		connection: {
			type: RemoteAgentHostEntryType.CloudSandbox,
			address: `cloudsandbox:${environmentId}`,
			environmentId,
			environmentKind: 'user-local',
		},
	};
}

function providerId(entry: IRemoteAgentHostEntry): string {
	return `agenthost-${agentHostAuthority(getEntryAddress(entry))}`;
}

suite('AutomationsCardsWidget', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let archiveActionRegistration: IDisposable;

	suiteSetup(() => archiveActionRegistration = registerAction2(ArchiveSessionAction));
	suiteTeardown(() => archiveActionRegistration.dispose());

	// Animation frames stay real: a frame requested from a faked clock and dropped by restore()
	// leaves the window's shared animation frame runner blocked for every later test.
	function useFakeTimersWithRealAnimationFrames() {
		const clock = useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		disposables.add(toDisposable(() => clock.restore()));
		return clock;
	}

	function getSessionAction(widget: AutomationsCardsWidget, label: string): HTMLElement | undefined {
		return [...widget.element.querySelectorAll<HTMLElement>('.automations-run-session-list .action-label')]
			.find(element => element.getAttribute('aria-label') === label || element.title === label);
	}

	function isMarkAllReadVisible(widget: AutomationsCardsWidget): boolean {
		const button = widget.element.querySelector<HTMLElement>('.automations-mark-all-read');
		return !!button && button.style.display !== 'none';
	}

	/** Creates runs of distinct automations named `History <index>`, since a history row shows its automation's name. */
	function createHistoryRuns(automationService: FakeAutomationService, sessionsManagementService: FakeSessionsManagementService, count: number): IAutomationRun[] {
		automationService.setAutomations([automation(), ...Array.from({ length: count }, (_, index) => automation({ id: `history-automation-${index}`, name: `History ${index}` }))]);
		return Array.from({ length: count }, (_, index) => {
			const resource = URI.parse(`vscode-chat-session://test/history-${index}`);
			sessionsManagementService.addSession(resource, `History ${index}`);
			return run({ id: `history-${index}`, automationId: `history-automation-${index}`, sessionResource: resource, startedAt: new Date(Date.now() - index * 86_400_000).toISOString() });
		});
	}

	function setupServices(
		archiveWording: 'archive' | 'done' = 'archive',
		hoverService: IHoverService = NullHoverService,
		fileService?: IFileService,
		storageService?: IStorageService,
		initialState?: {
			readonly catalogueState: AutomationCatalogueState;
			readonly unavailableProviders: readonly IAutomationProviderDescriptor[];
			readonly configuredEntries: readonly IRemoteAgentHostEntry[];
			readonly githubEnvironments?: readonly IMissionControlHost[];
		},
	) {
		const automationService = new FakeAutomationService();
		const automationDialogService = new FakeAutomationDialogService();
		const agentPluginService = new FakeAgentPluginService();
		const contextMenuService = new TestContextMenuService();
		const dialogService = new FakeDialogService();
		const runner = new FakeRunner();
		const sessionsManagementService = disposables.add(new FakeSessionsManagementService());
		const sessionsService = new FakeSessionsService(() => sessionsManagementService.markRead(sessionsManagementService.session));
		const configurationService = new TestConfigurationService({
			chat: { automations: { enabled: true }, experimental: { sessionArchiveActionWording: archiveWording } },
			[RemoteAgentHostsEnabledSettingId]: initialState !== undefined,
			[ENVIRONMENT_PICKER_SETTING]: initialState !== undefined,
			[ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: initialState !== undefined,
		});
		const logService = new TestLogService();
		const commandService = new TestCommandService();
		const keybindingService = new TestKeybindingService();
		const telemetryService = new TestDataTelemetryService();
		const remoteAgentHostService = disposables.add(new FakeRemoteAgentHostService());
		const missionControlEnvironmentService = new FakeMissionControlEnvironmentService();
		if (initialState) {
			automationService.setUnavailableProviders(initialState.unavailableProviders);
			automationService.setCatalogueState(initialState.catalogueState);
			remoteAgentHostService.setConfiguredEntries(initialState.configuredEntries);
			missionControlEnvironmentService.setHosts(initialState.githubEnvironments ?? []);
		}
		const store = disposables.add(new DisposableStore());
		store.add(toDisposable(() => ModifierKeyEmitter.disposeInstance()));
		const instantiationService = workbenchInstantiationService(undefined, store);
		const windowFocus = store.add(new Emitter<boolean>());
		instantiationService.stub(IHostService, { onDidChangeFocus: windowFocus.event });
		const actionFactories = new Map<string, IActionViewItemFactory>();
		instantiationService.stub(IActionViewItemService, new class extends NullActionViewItemService {
			override register(_menu: MenuId, id: string | MenuId, factory: IActionViewItemFactory) {
				const key = typeof id === 'string' ? id : id.id;
				actionFactories.set(key, factory);
				return toDisposable(() => actionFactories.delete(key));
			}
		}());
		instantiationService.stub(ICommandService, commandService);
		instantiationService.stub(IAccessibilityService, new class extends TestAccessibilityService {
			override isMotionReduced(): boolean { return false; }
		}());
		instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(MenuService)));
		instantiationService.stub(IAutomationService, automationService);
		instantiationService.stub(IAutomationDialogService, automationDialogService);
		instantiationService.stub(IAgentPluginService, agentPluginService);
		instantiationService.stub(IContextMenuService, contextMenuService);
		instantiationService.stub(IDialogService, dialogService);
		instantiationService.stub(IAutomationRunner, runner);
		stubSessionsService(instantiationService, sessionsService);
		instantiationService.stub(INewSessionComposerService, disposables.add(new NewSessionComposerService()));
		instantiationService.stub(IOnboardingScenarioService, { shouldShowNudge: () => false });
		instantiationService.stub(ISessionDraftsService, { enabled: constObservable(false) });
		instantiationService.stub(ISessionsManagementService, sessionsManagementService);
		instantiationService.stub(IRemoteAgentHostService, remoteAgentHostService);
		instantiationService.stub(IMissionControlEnvironmentService, missionControlEnvironmentService);
		instantiationService.stub(IConfigurationService, configurationService);
		if (fileService) {
			instantiationService.stub(IFileService, fileService);
		}
		if (storageService) {
			instantiationService.stub(IStorageService, storageService);
		}
		const contextKeyService = store.add(new ContextKeyService(configurationService));
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(true);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IKeybindingService, keybindingService);
		instantiationService.stub(IHoverService, hoverService);
		instantiationService.stub(ILogService, logService);
		const opened: string[] = [];
		instantiationService.stub(IOpenerService, { open: async resource => { opened.push(resource.toString()); return true; } });
		const refreshErrors: string[] = [];
		instantiationService.stub(INotificationService, { error: message => refreshErrors.push(String(message)) });
		instantiationService.stub(ITelemetryService, telemetryService);
		const shownAutomationSessionIds = new Set<string>();
		instantiationService.stub(ISessionsListModelService, new class extends mock<ISessionsListModelService>() {
			override readonly onDidChange = Event.None;
			override isSessionPinned(): boolean { return false; }
			override isSessionListed(session: ISession): boolean { return !session.isAutomation?.get() || shownAutomationSessionIds.has(session.sessionId); }
			override getStatusIcon() { return Codicon.circleSmallFilled; }
		});
		instantiationService.stub(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
			override readonly onDidChangeProviders = Event.None;
			override getProviders() { return []; }
		});
		instantiationService.stub(IChatSessionAttentionService, new class extends mock<IChatSessionAttentionService>() { override readonly onDidChangeAttention = Event.None; override getAttention() { return undefined; } }());
		instantiationService.stub(IVoicePlaybackService, new class extends mock<IVoicePlaybackService>() {
			override readonly pendingResponseVersion = constObservable(0);
			override hasPendingResponse() { return false; }
		});
		instantiationService.stub(ITestAgentSessionsService, {
			model: {
				observeSession: () => constObservable(undefined),
			},
		});
		const chatModels = observableValue<Iterable<IChatModel>>('models', []);
		instantiationService.stub(IChatService, new class extends mock<IChatService>() {
			override readonly chatModels = chatModels;
		});
		instantiationService.stub(ICustomViewService, new class extends mock<ICustomViewService>() {
			override readonly activeCustomView = constObservable(undefined);
			override registerCustomView() { return { dispose() { } }; }
			override hideCustomView() { }
		}());
		disposables.add(instantiationService.createInstance(AutomationsCustomViewContribution));
		disposables.add(instantiationService.createInstance(AutomationHistoryActionsContribution));
		const disabledFilter = () => instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.AutomationsMoreActions, contextKeyService)
			.flatMap(([, actions]) => actions).find(action => action.id === 'sessions.automations.toggleShowDisabled')!;
		const toggleDisabled = () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.automations.toggleShowDisabled')!.handler(accessor));
		return { agentPluginService, automationService, automationDialogService, commandService, configurationService, contextKeyService, contextMenuService, dialogService, instantiationService, keybindingService, logService, missionControlEnvironmentService, remoteAgentHostService, runner, sessionsManagementService, sessionsService, shownAutomationSessionIds, telemetryService, refreshErrors, opened, chatModels, windowFocus, actionFactories, disabledFilter, toggleDisabled };
	}

	function setup(...args: Parameters<typeof setupServices>) {
		const services = setupServices(...args);
		const widget = disposables.add(services.instantiationService.createInstance(AutomationsCardsWidget));
		document.body.append(widget.element);
		disposables.add(toDisposable(() => widget.element.remove()));
		return { ...services, widget };
	}

	function setupPhone() {
		const services = setupServices();
		const view = disposables.add(services.instantiationService.createInstance(MobileAutomationsView));
		const container = document.body.appendChild(document.createElement('div'));
		disposables.add(toDisposable(() => container.remove()));
		view.render(container);
		return { ...services, container };
	}

	test('phone keeps cached automations on failure and Retry requests a foreground refresh', () => {
		const { container, automationService } = setupPhone();
		automationService.setAutomations([automation(), automation({ id: 'not-mine', ownership: 'repository', isCreatedByCurrentUser: false })]);
		const row = container.querySelector<HTMLButtonElement>('.mobile-automation-row')!;
		row.focus();
		automationService.setCatalogueState('error');
		const retry = container.querySelector<HTMLElement>('.mobile-automations-notice [role="button"]')!;
		retry.click();
		assert.deepStrictEqual({
			rows: Array.from(container.querySelectorAll('.mobile-automation-name'), el => el.textContent),
			focusRetained: document.activeElement === row,
			message: container.querySelector('.mobile-automations-notice [role="status"]')?.textContent,
			available: !retry.hidden,
			refreshes: automationService.refreshOptions,
		}, { rows: ['Daily review'], focusRetained: true, message: 'Some automations couldn\'t be loaded.', available: true, refreshes: [{ background: true }, undefined] });
	});

	test('phone only offers available actions and opens templates on request', async () => {
		const { container, automationService, instantiationService, commandService } = setupPhone();
		automationService.canUpdate = false;
		automationService.availableProviders.set([{ id: 'host', label: 'Host' }], undefined);
		automationService.setAutomations([automation()]);
		const picker = stub(instantiationService.get(IQuickInputService), 'pick').resolves(undefined);
		disposables.add(toDisposable(() => picker.restore()));
		const initial = container.textContent ?? '';
		container.querySelector<HTMLButtonElement>('.mobile-automation-row')!.click();
		const actions = await picker.firstCall.args[0];
		container.querySelector<HTMLElement>('.mobile-automations-create')!.click();
		const creation = await picker.secondCall.args[0];
		const templateChoice = creation.find(choice => choice.label === 'Choose a Template');
		assert.ok(templateChoice && templateChoice.type !== 'separator');
		picker.onThirdCall().resolves(templateChoice);
		container.querySelector<HTMLElement>('.mobile-automations-create')!.click();
		await timeout(0);
		const templates = await picker.getCall(3).args[0];
		assert.deepStrictEqual({
			templatesOnLandingPage: initial.includes('Catch up on main'),
			canEdit: actions.some(action => action.label === 'Edit...'),
			canRead: actions.some(action => action.label === 'View Details'),
			canImport: creation.some(action => action.label === 'Import Automation...'),
			inCreation: creation.some(action => action.label === 'Catch up on main'),
			inTemplates: templates.some(action => action.label === 'Catch up on main'),
			commands: commandService.calls,
		}, { templatesOnLandingPage: false, canEdit: false, canRead: true, canImport: false, inCreation: false, inTemplates: true, commands: [] });
	});

	test('phone read-only details describe the same events as the schedule row', () => {
		const { container, instantiationService, automationService } = setupPhone();
		automationService.canUpdate = false;
		automationService.canDelete = false;
		const item = automation({
			schedule: { ...hourly(), interval: 'custom' },
			cloudTrigger: { triggers: { pull_request_opened: { types: ['opened'] }, pull_request_comment: { types: ['review_comment'] } } },
		});
		automationService.setAutomations([item]);
		const info = stub(instantiationService.get(IDialogService), 'info').resolves();
		disposables.add(toDisposable(() => info.restore()));
		container.querySelector<HTMLButtonElement>('.mobile-automation-row')!.click();
		const triggers = 'Pull request opened, Review comment';
		assert.deepStrictEqual([container.querySelector('.mobile-automation-detail')?.textContent, info.firstCall.args], [triggers, [item.name, `${triggers}\n\n${item.prompt}`]]);
	});

	test('phone distinguishes shared schedules hidden by Filter from an empty catalogue', async () => {
		const { container, configurationService, automationService } = setupPhone();
		await configurationService.setUserConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, true);
		automationService.setAutomations([automation({ ownership: 'repository', isCreatedByCurrentUser: false })]);
		automationService.setCatalogueState('ready');
		assert.deepStrictEqual({
			status: container.querySelector('.mobile-automations-notice [role="status"]')?.textContent,
			filter: container.querySelector('.mobile-automations-heading')?.checkVisibility(),
			hint: container.querySelector('.mobile-automations-hint')?.checkVisibility(),
		}, { status: 'No schedules match your filters.', filter: true, hint: false });
	});

	test('phone shows only the provider status when unavailable, then offers creation when a host becomes available', () => {
		const { container, automationService } = setupPhone();
		automationService.setUnavailableProviders([{ id: 'cloud', label: 'Cloud', unavailableMessage: 'Cloud is offline.' }]);
		automationService.setCatalogueState('unavailable');
		const snapshot = () => ({
			status: container.querySelector('.mobile-automations-notice [role="status"]')?.textContent,
			canCreate: container.querySelector('.mobile-automations-create')?.checkVisibility(),
			hasFilters: container.querySelector('.mobile-automations-heading')?.checkVisibility(),
			showsHistory: container.querySelector('.mobile-automations-recent')?.checkVisibility(),
		});
		const unavailable = snapshot();
		automationService.availableProviders.set([{ id: 'host', label: 'Host' }], undefined);
		automationService.setCatalogueState('ready');
		assert.deepStrictEqual([unavailable, snapshot()], [
			{ status: 'Cloud is offline.', canCreate: false, hasFilters: false, showsHistory: false },
			{ status: 'No saved automations yet.', canCreate: true, hasFilters: false, showsHistory: false },
		]);
	});

	test('phone does not report disconnected hosts as unavailable', () => {
		const { container, automationService } = setupPhone();
		automationService.setUnavailableProviders([{ id: 'remote', label: 'Remote', unavailableReasonCode: 'disconnected' }]);
		automationService.setCatalogueState('unavailable');
		const status = () => container.querySelector('.mobile-automations-notice [role="status"]')?.textContent;
		const empty = status();
		automationService.setAutomations([automation()]);
		assert.deepStrictEqual([empty, status()], ['No available automations.', '']);
	});

	test('phone shows a pending run but omits an empty history section', () => {
		const { container, automationService } = setupPhone();
		const message = container.querySelector('.mobile-automations-history-message')!;
		automationService.setCatalogueState('ready');
		automationService.setRuns([run({ status: 'pending', sessionResource: undefined })]);
		const pending = message.textContent;
		automationService.setRuns([]);
		assert.deepStrictEqual([pending, message.closest('section')?.hidden], ['Starting run…', true]);
	});

	test('scheduled chats and their run history stay out of Automations while Send Later is enabled', async () => {
		const { widget, automationService, configurationService, instantiationService } = setup();
		const schedule: IAutomationSchedule = { interval: 'once', runAt: '2027-01-01T10:00:00.000Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 };
		automationService.setAutomations([
			automation({ id: 'scheduled', purpose: 'scheduledChat', schedule }),
			automation({ id: 'dispatched', name: 'Dispatched scheduled chat', purpose: 'scheduledChat', schedule, oneTimeDispatchedAt: schedule.runAt }),
			automation({ id: 'ordinary-once', schedule }),
			automation({ id: 'recurring' }),
		]);
		automationService.setRuns([run({ automationId: 'dispatched' })]);
		stubSessionsHostLayout(instantiationService);
		const view = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view')!;
		const provider = disposables.add(instantiationService.invokeFunction(accessor => view.getProvider(accessor))!);
		const cardCount = () => widget.element.querySelectorAll('.automations-card-wrapper').length;
		const snapshot = () => ({
			cards: cardCount(),
			history: widget.element.querySelectorAll('.automations-history .session-item').length,
			accessible: provider.provideContent().includes('Dispatched scheduled chat'),
		});
		const before = snapshot();
		const setEnabled = async (value: boolean) => {
			await configurationService.setUserConfiguration(SESSIONS_SEND_LATER_ENABLED_SETTING, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: key => key === SESSIONS_SEND_LATER_ENABLED_SETTING,
				affectedKeys: new Set([SESSIONS_SEND_LATER_ENABLED_SETTING]),
				change: { keys: [SESSIONS_SEND_LATER_ENABLED_SETTING], overrides: [] },
				source: ConfigurationTarget.USER,
			});
		};
		await setEnabled(true);
		const whileEnabled = snapshot();
		await setEnabled(false);
		assert.deepStrictEqual({ before, whileEnabled, after: snapshot(), storedDefinitions: automationService.automations.get().length }, {
			before: { cards: 4, history: 1, accessible: true },
			whileEnabled: { cards: 2, history: 0, accessible: false },
			after: { cards: 4, history: 1, accessible: true }, storedDefinitions: 4,
		});
	});

	for (const sendLaterEnabled of [false, true]) {
		test(`retained scheduled history respects Send Later without hiding ordinary history (enabled: ${sendLaterEnabled})`, async () => {
			const { widget, automationService, configurationService, instantiationService } = setup();
			await configurationService.setUserConfiguration(SESSIONS_SEND_LATER_ENABLED_SETTING, sendLaterEnabled);
			automationService.historyStates.set(AUTOMATION_ID, 'retained');
			automationService.historyStates.set('scheduled', 'retained');
			automationService.setRuns([
				run(),
				run({ id: 'scheduled-run', automationId: 'scheduled', purpose: 'scheduledChat', status: 'failed', sessionResource: SECOND_SESSION_RESOURCE }),
			]);
			stubSessionsHostLayout(instantiationService);
			const view = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view')!;
			const provider = disposables.add(instantiationService.invokeFunction(accessor => view.getProvider(accessor))!);
			const content = provider.provideContent();
			assert.deepStrictEqual({
				history: widget.element.querySelectorAll('.automations-history .session-item').length,
				ordinaryAccessible: content.includes('Daily review, Completed, started'),
				scheduledAccessible: content.includes('Daily review, Failed, started'),
			}, { history: sendLaterEnabled ? 2 : 4, ordinaryAccessible: true, scheduledAccessible: !sendLaterEnabled });
		});
	}

	function hiddenDisabledStorage(): InMemoryStorageService {
		const storage = disposables.add(new InMemoryStorageService());
		setShowDisabledAutomations(storage, false);
		return storage;
	}

	test('disabled cards are shown by default, sort last, and are filtered in both ownership sections', () => {
		const { widget, automationService, disabledFilter, toggleDisabled } = setup('archive', NullHoverService, undefined, disposables.add(new InMemoryStorageService()));
		const items = [
			automation({ id: 'local-disabled', name: 'Local disabled', enabled: false }),
			automation({ id: 'shared-disabled', name: 'Shared disabled', ownership: 'repository', isCreatedByCurrentUser: true, enabled: false }),
			automation({ id: 'cloud-disabled', name: 'Cloud disabled', ownership: 'user', target: { ...workspaceTarget(), providerId: 'cloud' }, enabled: false }),
			automation({ id: 'local', name: 'Local enabled' }),
			automation({ id: 'shared', name: 'Shared enabled', ownership: 'repository' }),
			automation({ id: 'cloud', name: 'Cloud enabled', ownership: 'user', target: { ...workspaceTarget(), providerId: 'cloud' } }),
		];
		automationService.setAutomations(items);
		automationService.setRuns([run({ status: 'running' })]);
		const history = widget.element.querySelector('.automations-history');
		const sections = [...widget.element.querySelectorAll<HTMLDetailsElement>('.automations-ownership-section')];
		const cards = () => sections.map(section => [...section.querySelectorAll<HTMLElement>('.automations-card-wrapper')]
			.filter(card => card.style.display !== 'none').map(card => card.querySelector('.automations-card-name-text')?.textContent));
		const initially = cards();
		toggleDisabled();
		for (const state of ['ready', 'loading', 'error', 'unavailable'] as const) {
			automationService.setCatalogueState(state);
			assert.deepStrictEqual({
				initially, hidden: cards(), checked: disabledFilter().checked,
				open: sections[0].open, history: widget.element.querySelector('.automations-history'),
				checkbox: widget.element.querySelector('[role="checkbox"]'),
			}, {
				initially: [['Local enabled', 'Cloud enabled', 'Local disabled', 'Cloud disabled'], ['Shared enabled', 'Shared disabled']],
				hidden: [['Local enabled', 'Cloud enabled'], ['Shared enabled']],
				checked: false, open: true, history, checkbox: null,
			});
		}
		toggleDisabled();
		assert.deepStrictEqual({ cards: cards(), checked: disabledFilter().checked, open: sections[0].open }, {
			cards: initially, checked: true, open: true,
		});
	});

	test('delayed storage echoes do not reverse the current disabled filter or subsequent clicks', () => {
		const storage = hiddenDisabledStorage();
		const { widget, automationService, disabledFilter, toggleDisabled } = setup('archive', NullHoverService, undefined, storage);
		automationService.setAutomations([automation({ enabled: false })]);
		const card = widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!;
		const state = () => ({ checked: disabledFilter().checked, display: card.style.display });
		toggleDisabled();
		setShowDisabledAutomations(storage, false);
		automationService.setCatalogueState('loading');
		const afterStaleEcho = state();
		toggleDisabled();
		const afterNextClick = state();
		toggleDisabled();
		assert.deepStrictEqual({ afterStaleEcho, afterNextClick, afterFinalClick: state(), stored: getShowDisabledAutomations(storage) }, {
			afterStaleEcho: { checked: true, display: '' },
			afterNextClick: { checked: false, display: 'none' },
			afterFinalClick: { checked: true, display: '' },
			stored: true,
		});
	});

	test('disabled filter menu exposes its checked state and supports keyboard activation', async () => {
		const { widget, automationService, commandService, disabledFilter, toggleDisabled } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setAutomations([automation({ enabled: false })]);
		const execute = stub(commandService, 'executeCommand').callsFake(async () => toggleDisabled());
		disposables.add(toDisposable(() => execute.restore()));
		const container = document.createElement('div');
		document.body.append(container);
		disposables.add(toDisposable(() => container.remove()));
		const menu = disposables.add(new Menu(container, [disabledFilter()], {}, unthemedMenuStyles));
		menu.focus();
		const item = container.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
		const before = { label: item.textContent, checked: item.getAttribute('aria-checked') };
		dispatchKeydown(item, { key: 'Enter', keyCode: 13 });
		item.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
		await timeout(0);
		assert.deepStrictEqual({
			before, checked: disabledFilter().checked,
			display: widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!.style.display,
		}, {
			before: { label: 'Show disabled automations', checked: 'false' }, checked: true, display: '',
		});
	});

	test('filtering disabled personal automations exposes the personal empty state alongside shared cards', () => {
		const { widget, automationService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setAutomations([automation({ enabled: false }), automation({ id: 'shared', ownership: 'repository' })]);
		const templates = widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates')!;
		const disabled = widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!;
		const empty = widget.element.querySelector<HTMLElement>('.automations-ownership-empty')!;
		assert.deepStrictEqual({
			templatesVisible: templates.checkVisibility(), disabledDisplay: disabled.style.display,
			onboardingAvailable: !!resolveOnboardingTarget(getWindow(widget.element), 'sessions.automations.templates'),
			emptyVisible: empty.checkVisibility(),
			title: empty.querySelector('h3')?.textContent,
			description: empty.querySelector('p')?.textContent,
			createVisible: empty.querySelector<HTMLElement>('.automations-cards-create-button')!.checkVisibility(),
		}, {
			templatesVisible: true, disabledDisplay: 'none', onboardingAvailable: true, emptyVisible: true,
			title: 'No enabled automations', description: 'Your disabled automations are hidden. Show disabled', createVisible: true,
		});
	});

	test('only hidden disabled automations show the empty state and templates until revealed', () => {
		const { widget, automationService, toggleDisabled } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setCatalogueState('ready');
		automationService.setAutomations([
			automation({ enabled: false }),
			automation({ id: 'cloud-disabled', enabled: false, target: { ...workspaceTarget(), providerId: 'cloud' } }),
		]);
		const state = () => ({
			headingVisible: widget.element.querySelector<HTMLElement>('.automations-ownership-summary')!.checkVisibility(),
			emptyVisible: widget.element.querySelector<HTMLElement>('.automations-cards-scroll-content > .automations-cards-empty')!.checkVisibility(),
			templatesVisible: widget.element.querySelector<HTMLElement>('.automations-built-in-templates')!.checkVisibility(),
			visibleCards: [...widget.element.querySelectorAll<HTMLElement>('.automations-card-wrapper')].filter(card => card.checkVisibility()).length,
		});
		const hidden = state();
		toggleDisabled();
		const shown = state();
		toggleDisabled();
		assert.deepStrictEqual({ hidden, shown, hiddenAgain: state() }, {
			hidden: { headingVisible: false, emptyVisible: true, templatesVisible: true, visibleCards: 0 },
			shown: { headingVisible: true, emptyVisible: false, templatesVisible: false, visibleCards: 2 },
			hiddenAgain: { headingVisible: false, emptyVisible: true, templatesVisible: true, visibleCards: 0 },
		});
	});

	test('hidden disabled automations have accessible guidance until revealed or enabled', () => {
		const { widget, automationService, toggleDisabled } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setAutomations([automation({ enabled: false })]);
		const summary = widget.element.querySelector<HTMLElement>('.automations-ownership-summary')!;
		const descriptions = [summary.getAttribute('aria-description')];
		toggleDisabled();
		descriptions.push(summary.getAttribute('aria-description'));
		toggleDisabled();
		descriptions.push(summary.getAttribute('aria-description'));
		automationService.setAutomations([automation()]);
		descriptions.push(summary.getAttribute('aria-description'));
		assert.deepStrictEqual(descriptions, [
			'Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.',
			null,
			'Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.',
			null,
		]);
	});

	for (const shared of [false, true]) {
		test(`empty state reveals hidden disabled automations by keyboard and remembers the choice (shared=${shared})`, () => {
			const storage = hiddenDisabledStorage();
			const { widget, automationService, disabledFilter, toggleDisabled } = setup('archive', NullHoverService, undefined, storage);
			automationService.setCatalogueState('ready');
			automationService.setAutomations([
				automation({ enabled: false }),
				...(shared ? [automation({ id: 'shared', ownership: 'repository' })] : []),
			]);
			const empty = widget.element.querySelector<HTMLElement>(shared
				? '.automations-ownership-empty'
				: '.automations-cards-scroll-content > .automations-cards-empty')!;
			const reveal = empty.querySelector<HTMLElement>('.monaco-link')!;
			const before = {
				title: empty.querySelector('h3')?.textContent,
				description: empty.querySelector('p')?.textContent,
				visible: reveal.checkVisibility(),
				emphasized: reveal.querySelector('em')?.textContent,
			};
			reveal.focus();
			dispatchKeydown(reveal, { key: 'Enter', keyCode: 13 });
			const shown = {
				checked: disabledFilter().checked,
				stored: getShowDisabledAutomations(storage),
				cardVisible: widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!.checkVisibility(),
				focusedCard: document.activeElement === widget.element.querySelector('.automations-card-main'),
				revealVisible: reveal.checkVisibility(),
			};
			toggleDisabled();
			automationService.setAutomations(shared ? [automation({ id: 'shared', ownership: 'repository' })] : []);
			assert.deepStrictEqual({ before, shown, removed: { title: empty.querySelector('h3')?.textContent, revealVisible: reveal.checkVisibility() } }, {
				before: { title: 'No enabled automations', description: 'Your disabled automations are hidden. Show disabled', visible: true, emphasized: 'Show disabled' },
				shown: { checked: true, stored: true, cardVisible: true, focusedCard: true, revealVisible: false },
				removed: { title: 'No automations yet', revealVisible: false },
			});
		});
	}

	test('hidden disabled shared cards hide their section until revealed from view options', () => {
		const storage = hiddenDisabledStorage();
		const { widget, automationService, disabledFilter, toggleDisabled } = setup('archive', NullHoverService, undefined, storage);
		setShowSharedAutomationsByOthers(storage, true);
		automationService.setCatalogueState('ready');
		automationService.setAutomations([
			automation({ id: 'personal', name: 'Personal enabled' }),
			automation({ id: 'own-shared', ownership: 'repository', isCreatedByCurrentUser: true, enabled: false }),
			automation({ id: 'other-shared', ownership: 'repository', isCreatedByCurrentUser: false, enabled: false }),
		]);
		const sections = [...widget.element.querySelectorAll<HTMLElement>('.automations-ownership-section')];
		const state = () => sections.map(section => ({
			visible: section.checkVisibility(),
			cards: [...section.querySelectorAll<HTMLElement>('.automations-card-wrapper')].filter(card => card.checkVisibility()).length,
			guidance: section.querySelector('summary')!.getAttribute('aria-description'),
		}));
		const before = state();
		toggleDisabled();
		const shown = state();
		toggleDisabled();
		assert.deepStrictEqual({
			before, shown, hiddenAgain: state(), checked: disabledFilter().checked,
			stored: getShowDisabledAutomations(storage),
			sharedEmptyStates: sections[1].querySelectorAll('.automations-ownership-empty').length,
		}, {
			before: [
				{ visible: true, cards: 1, guidance: 'Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.' },
				{ visible: false, cards: 0, guidance: 'These automations are visible to anyone with repository access, and can be edited by anyone with write access. Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.' },
			],
			shown: [
				{ visible: true, cards: 1, guidance: null },
				{ visible: true, cards: 2, guidance: 'These automations are visible to anyone with repository access, and can be edited by anyone with write access.' },
			],
			hiddenAgain: [
				{ visible: true, cards: 1, guidance: 'Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.' },
				{ visible: false, cards: 0, guidance: 'These automations are visible to anyone with repository access, and can be edited by anyone with write access. Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.' },
			],
			checked: false, stored: false, sharedEmptyStates: 0,
		});
	});

	test('template onboarding opens templates alongside disabled shared automations', async () => {
		const { widget, automationService } = setup('archive', NullHoverService, undefined, disposables.add(new InMemoryStorageService()));
		automationService.setAutomations([automation({ ownership: 'repository', enabled: false })]);
		const templates = widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates')!;
		const disabled = widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!;
		templates.open = false;
		const before = [templates.open, disabled.style.display];

		const target = resolveOnboardingTarget(getWindow(widget.element), 'sessions.automations.templates');
		assert.ok(target);
		await target.open?.();

		assert.deepStrictEqual({ before, after: [templates.open, disabled.style.display] }, { before: [false, ''], after: [true, ''] });
	});

	for (const mixed of [false, true]) {
		test(`templates remain visible when all shared and personal cards are hidden (mixed=${mixed})`, () => {
			const { widget, automationService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
			automationService.setCatalogueState('ready');
			automationService.setAutomations([
				automation({ id: 'shared', ownership: 'repository', isCreatedByCurrentUser: true, enabled: false }),
				...(mixed ? [automation({ enabled: false })] : []),
			]);
			const templates = widget.element.querySelector<HTMLElement>('.automations-built-in-templates')!;
			assert.deepStrictEqual({
				visible: templates.checkVisibility(),
				inTemplateContainer: templates.parentElement?.classList.contains('automations-templates'),
			}, { visible: true, inTemplateContainer: true });
		});
	}

	test('shared section retains access guidance while hidden-card guidance changes', () => {
		const { widget, automationService, toggleDisabled } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		const shared = automation({ id: 'shared', ownership: 'repository', isCreatedByCurrentUser: true });
		automationService.setAutomations([shared, { ...shared, id: 'disabled', enabled: false }]);
		const summary = widget.element.querySelectorAll('summary.automations-ownership-summary')[1];
		const hidden = summary.getAttribute('aria-description');
		toggleDisabled();
		assert.deepStrictEqual({ hidden, shown: summary.getAttribute('aria-description') }, {
			hidden: 'These automations are visible to anyone with repository access, and can be edited by anyone with write access. Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.',
			shown: 'These automations are visible to anyone with repository access, and can be edited by anyone with write access.',
		});
	});

	test('refresh enabling the last hidden shared card reveals its section without moving focus', () => {
		const { widget, automationService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		const personal = automation();
		const shared = automation({ id: 'shared', ownership: 'repository', isCreatedByCurrentUser: true, enabled: false });
		automationService.setAutomations([personal, shared]);
		const section = widget.element.querySelectorAll<HTMLElement>('.automations-ownership-section')[1];
		const personalCard = widget.element.querySelector<HTMLElement>('.automations-card-main')!;
		personalCard.focus();
		const personalSummary = widget.element.querySelector('.automations-ownership-summary')!;
		const hiddenGuidance = personalSummary.getAttribute('aria-description');
		automationService.setAutomations([personal, { ...shared, enabled: true }]);
		assert.deepStrictEqual({
			focusedPersonal: document.activeElement === personalCard,
			focusVisible: (document.activeElement as HTMLElement).checkVisibility(),
			sharedVisible: section.checkVisibility(),
			hiddenGuidance,
			shownGuidance: personalSummary.getAttribute('aria-description'),
		}, {
			focusedPersonal: true, focusVisible: true, sharedVisible: true,
			hiddenGuidance: 'Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.',
			shownGuidance: null,
		});
	});

	for (const name of ['sessions-automations-help', 'sessions-automations-view']) {
		for (const sharedEnabled of [false, true]) {
			test(`${name} restores visible focus after a refresh (sharedEnabled=${sharedEnabled})`, () => {
				const { widget, automationService, instantiationService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
				automationService.setCatalogueState('ready');
				const personal = automation();
				const shared = automation({ id: 'shared', ownership: 'repository' });
				automationService.setAutomations([personal, shared]);
				const sections = [...widget.element.querySelectorAll<HTMLElement>('.automations-ownership-section')];
				const personalSummary = sections[0].querySelector<HTMLElement>('summary')!;
				const sharedSummary = sections[1].querySelector<HTMLElement>('summary')!;
				const focusedParts: Parts[] = [];
				instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() {
					override focusPart(part: Parts): void {
						focusedParts.push(part);
						personalSummary.focus();
					}
				}());
				stubSessionsHostLayout(instantiationService);
				sharedSummary.focus();
				const implementation = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === name)!;
				const provider = disposables.add(instantiationService.invokeFunction(accessor => implementation.getProvider(accessor))!);
				const accessibleEditor = $('button');
				document.body.append(accessibleEditor);
				disposables.add(toDisposable(() => accessibleEditor.remove()));
				accessibleEditor.focus();
				automationService.setAutomations([personal, { ...shared, enabled: sharedEnabled }]);
				provider.onClose();
				assert.deepStrictEqual({
					sharedVisible: sections[1].checkVisibility(),
					restoredSummary: document.activeElement === (sharedEnabled ? sharedSummary : personalSummary),
					focusVisible: (document.activeElement as HTMLElement).checkVisibility(),
					focusedParts,
				}, {
					sharedVisible: sharedEnabled, restoredSummary: true, focusVisible: true,
					focusedParts: sharedEnabled ? [] : [Parts.CUSTOM_VIEW_GRID_PART],
				});
			});
		}
	}

	test('filtering the shared section while its collapsed summary is focused restores visible focus', () => {
		const { widget, automationService, toggleDisabled } = setup();
		automationService.setCatalogueState('ready');
		automationService.setAutomations([automation(), automation({ id: 'shared', ownership: 'repository', enabled: false })]);
		const sections = [...widget.element.querySelectorAll<HTMLDetailsElement>('.automations-ownership-section')];
		sections[1].open = false;
		sections[1].querySelector<HTMLElement>('summary')!.focus();
		toggleDisabled();
		const hidden = {
			sharedVisible: sections[1].checkVisibility(),
			focusedPersonal: document.activeElement === sections[0].querySelector('summary'),
			focusVisible: (document.activeElement as HTMLElement).checkVisibility(),
		};
		toggleDisabled();
		assert.deepStrictEqual({ hidden, shown: { visible: sections[1].checkVisibility(), expanded: sections[1].open } }, {
			hidden: { sharedVisible: false, focusedPersonal: true, focusVisible: true },
			shown: { visible: true, expanded: false },
		});
	});

	for (const shared of [false, true]) {
		test(`revealing a read-only automation focuses its section instead of a disabled edit button (shared=${shared})`, () => {
			const { widget, automationService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
			automationService.canUpdate = false;
			automationService.setCatalogueState('ready');
			automationService.setAutomations([automation({ enabled: false, ...(shared ? { ownership: 'repository', isCreatedByCurrentUser: true } : {}) })]);
			const reveal = widget.element.querySelector<HTMLElement>('.automations-cards-scroll-content > .automations-cards-empty .monaco-link')!;
			reveal.focus();
			dispatchKeydown(reveal, { key: 'Enter', keyCode: 13 });
			const section = widget.element.querySelectorAll<HTMLElement>('.automations-ownership-section')[shared ? 1 : 0];
			assert.deepStrictEqual({
				editDisabled: section.querySelector<HTMLButtonElement>('.automations-card-main')?.disabled,
				focusedSummary: document.activeElement === section.querySelector('summary'),
				focusVisible: (document.activeElement as HTMLElement).checkVisibility(),
			}, { editDisabled: true, focusedSummary: true, focusVisible: true });
		});
	}

	test('editing the last shared card out of the filter restores focus to the personal section', async () => {
		const { widget, automationService, automationDialogService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setCatalogueState('ready');
		const shared = automation({ id: 'shared', ownership: 'repository', isCreatedByCurrentUser: true });
		automationService.setAutomations([automation(), shared]);
		automationDialogService.result = { kind: 'update', id: shared.id, value: { enabled: false } };
		automationDialogService.beforeReturn = () => (document.activeElement as HTMLElement).blur();
		const section = widget.element.querySelectorAll<HTMLElement>('.automations-ownership-section')[1];
		const main = section.querySelector<HTMLButtonElement>('.automations-card-main')!;
		main.focus();
		main.click();
		await timeout(0);
		assert.deepStrictEqual({
			focusedPersonal: document.activeElement === widget.element.querySelector('.automations-ownership-summary'),
			sharedVisible: section.checkVisibility(),
			focusVisible: (document.activeElement as HTMLElement).checkVisibility(),
		}, { focusedPersonal: true, sharedVisible: false, focusVisible: true });
	});

	test('creating a disabled shared card restores focus to the shared section', async () => {
		const { widget, automationService, automationDialogService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setCatalogueState('ready');
		const existing = automation({ id: 'existing-shared', ownership: 'repository', isCreatedByCurrentUser: true });
		automationService.setAutomations([existing]);
		const created = automation({ id: 'created-shared', ownership: 'repository', isCreatedByCurrentUser: true, enabled: false });
		const create = stub(automationService, 'createAutomation').callsFake(async () => {
			automationService.setAutomations([existing, created]);
			return created;
		});
		disposables.add(toDisposable(() => create.restore()));
		automationDialogService.result = { kind: 'create', value: created };
		const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card')!;
		template.focus();
		template.click();
		await timeout(0);
		assert.strictEqual(document.activeElement, widget.element.querySelectorAll('.automations-ownership-summary')[1]);
	});

	test('show disabled remembers its choice through recreation and empty/refill', () => {
		const storage = hiddenDisabledStorage();
		const first = setup('archive', NullHoverService, undefined, storage);
		first.automationService.setAutomations([automation({ enabled: false })]);
		first.toggleDisabled();
		assert.strictEqual(getShowDisabledAutomations(storage), true);
		first.widget.dispose();
		const { widget, automationService, disabledFilter, toggleDisabled } = setup('archive', NullHoverService, undefined, storage);
		const state = () => ({
			checked: disabledFilter().checked,
			display: widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!.style.display,
		});
		automationService.setAutomations([automation({ enabled: false })]);
		assert.deepStrictEqual(state(), { checked: true, display: '' });
		for (const checked of [true, false]) {
			automationService.setAutomations([]);
			automationService.setAutomations([automation({ enabled: false })]);
			assert.deepStrictEqual(state(), { checked, display: checked ? '' : 'none' });
			if (checked) {
				toggleDisabled();
			}
		}
	});

	for (const showDisabled of [false, true]) {
		test(`disabled card transitions preserve visible focus (showDisabled=${showDisabled})`, () => {
			const storage = disposables.add(new InMemoryStorageService());
			setShowDisabledAutomations(storage, showDisabled);
			const { widget, automationService, toggleDisabled } = setup('archive', NullHoverService, undefined, storage);
			automationService.setCatalogueState('ready');
			automationService.setAutomations([automation()]);
			const main = widget.element.querySelector<HTMLButtonElement>('.automations-card-main')!;
			main.focus();
			automationService.setAutomations([automation({ enabled: false })]);
			const emptyButton = widget.element.querySelector<HTMLElement>('.automations-cards-scroll-content > .automations-cards-empty .monaco-button')!;
			assert.strictEqual(document.activeElement, showDisabled ? main : emptyButton);
			if (!showDisabled) {
				toggleDisabled();
			}
			main.focus();
			automationService.setAutomations([automation()]);
			assert.strictEqual(document.activeElement, main);
		});
	}

	test('hidden disabled automations preserve incomplete catalogue states and visible focus guidance', () => {
		const { widget, automationService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		const states = (['loading', 'unavailable', 'error'] as const).map(catalogueState => {
			automationService.setCatalogueState(catalogueState);
			automationService.setAutomations([automation()]);
			widget.element.querySelector<HTMLElement>('.automations-card-main')!.focus();
			automationService.setAutomations([automation({ enabled: false })]);
			const button = widget.element.querySelector<HTMLElement>(`.automations-cards-${catalogueState} .monaco-button`)!;
			return {
				state: catalogueState,
				focused: document.activeElement === button,
				visible: button.checkVisibility(),
				description: button.getAttribute('aria-description'),
			};
		});
		assert.deepStrictEqual(states, ['loading', 'unavailable', 'error'].map(state => ({
			state,
			focused: true,
			visible: true,
			description: 'Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.',
		})));
	});

	test('editing a card out of the filter repairs failed dialog focus restoration', async () => {
		const { widget, automationService, automationDialogService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setCatalogueState('ready');
		const item = automation();
		automationService.setAutomations([item]);
		automationDialogService.result = { kind: 'update', id: item.id, value: { enabled: false } };
		automationDialogService.beforeReturn = () => (document.activeElement as HTMLElement).blur();
		const main = widget.element.querySelector<HTMLButtonElement>('.automations-card-main')!;
		main.focus();
		main.click();
		await timeout(0);
		assert.strictEqual(document.activeElement, widget.element.querySelector('.automations-cards-scroll-content > .automations-cards-empty .monaco-button'));
	});
	test('native cloud actions retain GitHub opening and remote Stop while Mark as Done is local', async () => {
		const { widget, automationService, sessionsManagementService, opened, contextMenuService } = setup('done');
		const external = run({ status: 'running', externalResource: URI.parse('https://github.com/owner/private/tasks/exact') });
		automationService.setAutomations([automation()]);
		automationService.setRuns([external]);
		await waitForSessionActions();
		getSessionAction(widget, 'Open on GitHub')!.click();
		getSessionAction(widget, 'Stop')!.click();
		await timeout(0);
		automationService.setRuns([{ ...external, status: 'completed' }]);
		await waitForSessionActions();
		dispatchContextMenu(widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item')!);
		const delegate = contextMenuService.delegate!;
		const archive = delegate.getActions().find(action => action.label === 'Mark as Done')!;
		await delegate.actionRunner!.run(archive, delegate.getActionsContext?.());
		delegate.onHide?.(false);
		await timeout(0);
		assert.deepStrictEqual({
			opened, stopped: automationService.stoppedRuns,
			localCancels: sessionsManagementService.cancelCurrentRequestCalls,
			archived: sessionsManagementService.archived.map(session => session.sessionId),
		}, { opened: [external.externalResource!.toString()], stopped: [external.id], localCancels: 0, archived: [sessionsManagementService.session.sessionId] });
	});

	test('cancelled cloud runs show Cancelled before the time in native and fallback rows', async () => {
		const { widget, automationService } = setup();
		automationService.setAutomations([automation()]);
		const externalResource = URI.parse('https://github.com/owner/private/tasks/exact');
		const cancelled = run({ status: 'completed', statusDescription: 'Cancelled', externalResource });
		const fallback = run({ id: 'fallback', status: 'completed', statusDescription: 'Cancelled', sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/fallback') });
		const describe = (row: Element | null) => ({
			details: [...row?.querySelectorAll('.session-details-row > span') ?? []].map(element => element.textContent).filter(Boolean),
			cancelledInLabel: !!row?.getAttribute('aria-label')?.includes('Cancelled'),
		});
		const nativeRow = () => widget.element.querySelector('.automations-run-session-list .monaco-list-row');
		automationService.setRuns([cancelled, fallback]);
		await waitForSessionActions();
		const cancelledRows = { native: describe(nativeRow()), fallback: describe(widget.element.querySelector('.automations-temporary-run')) };
		automationService.setRuns([{ ...cancelled, statusDescription: undefined }]);
		await waitForSessionActions();
		assert.deepStrictEqual({ ...cancelledRows, completedNative: describe(nativeRow()) }, {
			native: { details: ['workspace', 'Cancelled', 'now'], cancelledInLabel: true },
			fallback: { details: ['owner/private', 'Cancelled', 'now'], cancelledInLabel: true },
			completedNative: { details: ['workspace', 'now'], cancelledInLabel: false },
		});
	});

	test('loaded automation history keeps metadata separators through status changes', async () => {
		const { widget, automationService } = setup();
		automationService.setAutomations([automation()]);
		const loadedRun = run({ externalResource: URI.parse('https://github.com/owner/private/tasks/exact') });
		const fallback = run({ id: 'fallback', sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/fallback') });
		const snapshots = [];
		for (const status of ['completed', 'running', 'completed'] as const) {
			automationService.setRuns([{ ...loadedRun, status }, { ...fallback, status }]);
			await waitForSessionActions();
			snapshots.push(['.automations-run-session-list .session-item', '.automations-temporary-run'].map(selector => {
				const row = widget.element.querySelector(selector)!;
				return [...row.querySelectorAll<HTMLElement>('.session-separator')]
					.filter(separator => getWindow(separator).getComputedStyle(separator).display !== 'none')
					.map(separator => ({
						content: getWindow(separator).getComputedStyle(separator, '::before').content,
						hidden: separator.getAttribute('aria-hidden'),
						next: separator.nextElementSibling?.classList.item(0),
					}));
			}));
		}
		const timeSeparator = { content: '"·"', hidden: 'true', next: 'session-time' };
		const statusSeparator = { content: '"·"', hidden: 'true', next: 'session-description' };
		assert.deepStrictEqual(snapshots, [
			[[timeSeparator], [timeSeparator]],
			[[statusSeparator, timeSeparator], [statusSeparator, timeSeparator]],
			[[timeSeparator], [timeSeparator]],
		]);
	});

	test('native cloud rows announce the status shown before the time', async () => {
		const { widget, automationService, sessionsManagementService } = setup();
		automationService.setAutomations([automation()]);
		const external = run({ externalResource: URI.parse('https://github.com/owner/private/tasks/exact') });
		const labels: (string | undefined)[] = [];
		for (const [status, sessionStatus] of [['running', SessionStatus.InProgress], ['failed', SessionStatus.Error]] as const) {
			sessionsManagementService.sessionStatus.set(sessionStatus, undefined);
			automationService.setRuns([{ ...external, status }]);
			await waitForSessionActions();
			const row = widget.element.querySelector('.automations-run-session-list .monaco-list-row');
			const normalize = (text: string | null | undefined) => text?.replace(/\s/g, ' ').trim();
			const visual = normalize(row?.querySelector('.session-description')?.textContent);
			labels.push(visual && normalize(row?.getAttribute('aria-label'))?.includes(visual) ? visual : undefined);
		}
		assert.deepStrictEqual(labels, ['Running on GitHub', 'Failed']);
	});

	test('cloud Done actions stay disabled until both projected and backing conversation states are terminal', async () => {
		const { widget, automationService, sessionsManagementService, contextMenuService } = setup('done');
		automationService.setAutomations([automation()]);
		const external = run({ status: 'running', externalResource: URI.parse('https://github.com/owner/private/tasks/exact') });
		const states: boolean[] = [];
		const toolbarDisabled: boolean[] = [];
		for (const [runStatus, chatStatus] of [
			['running', SessionStatus.InProgress],
			['running', SessionStatus.NeedsInput],
			['completed', SessionStatus.InProgress],
			['completed', SessionStatus.Completed],
		] as const) {
			sessionsManagementService.sessionStatus.set(chatStatus, undefined);
			automationService.setRuns([{ ...external, status: runStatus }]);
			await waitForSessionActions();
			toolbarDisabled.push(getSessionAction(widget, 'Mark as Done')?.getAttribute('aria-disabled') === 'true');
			dispatchContextMenu(widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item')!);
			const delegate = contextMenuService.delegate!;
			const archive = delegate.getActions().find(action => action.label === 'Mark as Done')!;
			states.push(archive.enabled);
			if (!archive.enabled) {
				await delegate.actionRunner!.run(archive, delegate.getActionsContext?.());
			}
			delegate.onHide?.(false);
		}
		assert.deepStrictEqual({ states, toolbarDisabled, archived: sessionsManagementService.archived.length, cancelled: sessionsManagementService.cancelCurrentRequestCalls },
			{ states: [false, false, false, true], toolbarDisabled: [true, true, true, false], archived: 0, cancelled: 0 });
	});

	test('local follow-up progress overrides stale history but completion waits for authoritative history', async () => {
		const { widget, automationService, sessionsManagementService, chatModels, instantiationService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const accessibleView = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view');
		assert.ok(accessibleView);
		const accessibleProvider = instantiationService.invokeFunction(accessor => accessibleView.getProvider(accessor));
		assert.ok(accessibleProvider);
		disposables.add(accessibleProvider);
		const running = observableValue('running', false);
		const requestedAt = Date.now() - 3_600_000;
		const completedAt = Date.now() - 60_000;
		const lastRequest = observableValue<IChatRequestModel | undefined>('lastRequest', upcastPartial<IChatRequestModel>({ timestamp: requestedAt }));
		chatModels.set([upcastPartial<IChatModel>({
			sessionResource: SESSION_RESOURCE, requestInProgress: running, requestNeedsInput: constObservable(undefined), lastRequestObs: lastRequest,
			onDidChange: Event.None, getRequests: () => [],
		})], undefined);
		automationService.setAutomations([automation()]);
		const external = run({ status: 'completed', updatedAt: '2026-01-01T00:00:00Z', externalResource: URI.parse('https://github.com/owner/private/tasks/exact') });
		automationService.setRuns([external]);
		running.set(true, undefined);
		const inProgress = !!widget.element.querySelector('.session-item.in-progress');
		const unreadDuringFollowUp = isMarkAllReadVisible(widget);
		const accessibleWhileRunning = accessibleProvider.provideContent().includes('Daily review, Running, started');
		const activeRow = widget.element.querySelector('.automations-run-session-list .monaco-list-row')!;
		const runningTime = activeRow.querySelector('.session-time')?.textContent;
		const runningTimeMatchesAria = activeRow.getAttribute('aria-label')?.includes(`updated ${runningTime}`);
		automationService.setRuns([{ ...external, status: 'running' }]);
		lastRequest.set(upcastPartial<IChatRequestModel>({ timestamp: requestedAt, response: upcastPartial<IChatResponseModel>({ isComplete: true, isCanceled: false, completionTimestamp: completedAt }) }), undefined);
		running.set(false, undefined);
		const waitingForHistory = accessibleProvider.provideContent().includes('Daily review, Running, started');
		automationService.setRuns([{ ...external, status: 'completed', updatedAt: new Date(completedAt).toISOString(), completedAt: new Date(completedAt).toISOString() }]);
		assert.deepStrictEqual({
			waitingForHistory,
			inProgress, unreadDuringFollowUp,
			accessibleWhileRunning,
			runningTime, runningTimeMatchesAria,
			completedTime: activeRow.querySelector('.session-time')?.textContent,
			completedTimeMatchesAria: activeRow.getAttribute('aria-label')?.includes(`updated ${activeRow.querySelector('.session-time')?.textContent}`),
			accessibleAfterCompletion: accessibleProvider.provideContent().includes('Daily review, Completed, started'),
			completed: !widget.element.querySelector('.session-item.in-progress'),
			unreadAfter: isMarkAllReadVisible(widget), read: sessionsManagementService.isRead.get(),
		}, { waitingForHistory: true, inProgress: true, unreadDuringFollowUp: false, accessibleWhileRunning: true, runningTime: '1 hr ago', runningTimeMatchesAria: true, completedTime: '1 min ago', completedTimeMatchesAria: true, accessibleAfterCompletion: true, completed: true, unreadAfter: true, read: false });
	});

	test('pending confirmation projects needs input while requestInProgress is false', () => {
		const { widget, automationService, chatModels } = setup();
		const timestamp = Date.now() - 60_000;
		const needsInput = observableValue<{ title: string } | undefined>('needsInput', { title: 'Approval needed' });
		const model = upcastPartial<IChatModel>({
			sessionResource: SESSION_RESOURCE, requestInProgress: constObservable(false), requestNeedsInput: needsInput,
			lastRequestObs: constObservable(upcastPartial<IChatRequestModel>({ timestamp })),
			onDidChange: Event.None, getRequests: () => [],
		});
		chatModels.set([model], undefined);
		automationService.setAutomations([automation()]);
		const results = (['completed', 'running'] as const).map(status => {
			const remote = run({ status, updatedAt: '2026-01-01T00:00:00Z', externalResource: URI.parse('https://github.com/owner/private/tasks/exact') });
			automationService.setRuns([remote]);
			const projected = automationRunWithLocalProgress(remote, [model]);
			return {
				status: projected.status, needsInput: projected.needsInput, updatedAt: projected.updatedAt,
				unreadCompletion: isMarkAllReadVisible(widget),
				accessible: buildAutomationsAccessibleContent([automation()], [remote], 'ready', [], [], 'ready', [model]).includes('Daily review, Needs input, started'),
			};
		});
		assert.deepStrictEqual(results, Array.from({ length: 2 }, () => ({
			status: 'running', needsInput: true, updatedAt: new Date(timestamp).toISOString(), unreadCompletion: false, accessible: true,
		})));
	});

	test('unresolved cloud history opens only its exact task and reports unavailable native sessions', async () => {
		const { widget, automationService, sessionsManagementService, dialogService, sessionsService } = setup();
		const resource = URI.parse('copilot-cloud-agent:/task/not-listed');
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ sessionResource: resource, externalResource: URI.parse('https://github.com/owner/private/tasks/not-listed') })]);
		widget.element.querySelector<HTMLElement>('.automations-temporary-run')!.click();
		await dialogService.errorCalled.p;
		assert.deepStrictEqual({ resolved: sessionsManagementService.resolved.map(uri => uri.toString()), opens: sessionsService.openCalls, errors: dialogService.errors.length }, { resolved: [resource.toString()], opens: 0, errors: 1 });
	});

	for (const key of ['Enter', ' ']) {
		test(`unresolved cloud history opens its exact session with ${key === ' ' ? 'Space' : key}`, async () => {
			const { widget, automationService, sessionsManagementService, dialogService } = setup();
			const resource = URI.parse('copilot-cloud-agent:/task/not-listed');
			automationService.setAutomations([automation()]);
			automationService.setRuns([run({ sessionResource: resource, externalResource: URI.parse('https://github.com/owner/private/tasks/not-listed') })]);
			const row = widget.element.querySelector<HTMLElement>('.automations-temporary-run')!;
			const main = row.querySelector<HTMLElement>('.session-main')!;
			main.focus();
			dispatchKeydown(main, { key, keyCode: key === 'Enter' ? 13 : 32 });
			await dialogService.errorCalled.p;
			assert.deepStrictEqual({
				resolved: sessionsManagementService.resolved.map(uri => uri.toString()),
				role: main.getAttribute('role'), tabIndex: main.tabIndex,
				label: main.getAttribute('aria-label')?.startsWith('Open session: Daily review,'),
				highlightable: row.classList.contains('can-open'),
				openButton: !!row.querySelector('[aria-label="Open Session"]'),
			}, { resolved: [resource.toString()], role: 'button', tabIndex: 0, label: true, highlightable: true, openButton: false });
		});
	}

	test('fallback row activation is limited to cloud runs with a session and follows resource updates', async () => {
		const { widget, automationService, sessionsManagementService } = setup();
		automationService.setAutomations([automation()]);
		const local = run({ status: 'running', sessionResource: undefined });
		const cloud = run({ id: 'cloud', sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/not-listed') });
		automationService.setRuns([local, cloud]);
		const rows = [...widget.element.querySelectorAll<HTMLElement>('.automations-temporary-run')];
		for (const row of rows) {
			row.click();
			dispatchKeydown(row.querySelector<HTMLElement>('.session-main')!, { key: 'Enter', keyCode: 13 });
		}
		await timeout(0);
		const initial = rows.map(row => ({
			highlightable: row.classList.contains('can-open'),
			role: row.querySelector('.session-main')!.getAttribute('role'),
		}));
		const resource = URI.parse('copilot-cloud-agent:/task/not-listed');
		automationService.setRuns([local, { ...cloud, sessionResource: resource }]);
		const cloudRow = widget.element.querySelector<HTMLElement>('.automations-temporary-run.can-open')!;
		const becameOpenable = !!cloudRow;
		automationService.setRuns([local, cloud]);
		assert.deepStrictEqual({
			initial, resolved: sessionsManagementService.resolved, becameOpenable,
			removed: !cloudRow.classList.contains('can-open') && !cloudRow.querySelector('.session-main')!.hasAttribute('tabindex'),
		}, { initial: [{ highlightable: false, role: null }], resolved: [], becameOpenable: true, removed: true });
	});

	test('cloud fallback toolbar actions do not also open the session', async () => {
		const { widget, automationService, sessionsManagementService, opened } = setup();
		const externalResource = URI.parse('https://github.com/owner/private/tasks/not-listed');
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ status: 'running', sessionResource: URI.parse('copilot-cloud-agent:/task/not-listed'), externalResource })]);
		const row = widget.element.querySelector<HTMLElement>('.automations-temporary-run')!;
		row.querySelector<HTMLElement>('[aria-label="Open on GitHub"]')!.click();
		const stop = row.querySelector<HTMLElement>('[aria-label="Stop"]')!;
		stop.focus();
		stop.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
		dispatchKeydown(stop, { key: 'Enter', keyCode: 13 });
		stop.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
		await timeout(0);
		assert.deepStrictEqual({ resolved: sessionsManagementService.resolved, opened, stopped: automationService.stoppedRuns }, {
			resolved: [], opened: [externalResource.toString()], stopped: [RUN_ID],
		});
	});

	test('entry and manual refresh reload catalogues, but restoring focus does not', async () => {
		const { widget, automationService, refreshErrors, instantiationService, contextKeyService, configurationService } = setup();
		await configurationService.setUserConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, true);
		widget.focus();
		await timeout(0);
		automationService.refreshFailure = new Error('Offline');
		widget.focus();
		const command = CommandsRegistry.getCommand('sessions.automations.refresh')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		const menuActions = instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.AutomationsMoreActions, contextKeyService)
			.flatMap(([, actions]) => actions).map(action => action.id);
		assert.deepStrictEqual({
			calls: automationService.refreshCalls, errors: refreshErrors,
			menuRefresh: menuActions.includes('sessions.automations.refresh'),
			inlineRefresh: !!widget.element.querySelector('.automations-refresh-toolbar'),
		}, { calls: 2, errors: ['Could not refresh automations: Offline'], menuRefresh: true, inlineRefresh: false });
	});

	test('refresh action is only visible and enabled while automations are enabled', async () => {
		const { instantiationService, contextKeyService, configurationService } = setup();
		await configurationService.setUserConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, true);
		const enabled = ChatAutomationsEnabledContext.bindTo(contextKeyService);
		enabled.set(true);
		const hasRefresh = () => instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.AutomationsMoreActions, contextKeyService)
			.flatMap(([, actions]) => actions).some(action => action.id === 'sessions.automations.refresh' && action.enabled);
		const initiallyVisible = hasRefresh();
		enabled.set(false);
		const hidden = !hasRefresh();
		enabled.set(true);
		assert.deepStrictEqual({ initiallyVisible, hidden, restored: hasRefresh() }, { initiallyVisible: true, hidden: true, restored: true });
	});

	test('header Create with Agent follows visible cards rather than hidden disabled definitions', () => {
		const { automationService, contextKeyService, instantiationService, widget, toggleDisabled } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setCatalogueState('ready');
		const state = () => ({
			header: instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.CustomViewAutomations, contextKeyService)
				.flatMap(([, actions]) => actions).some(action => action.id === 'sessions.automations.createWithAgent'),
			emptyCreate: [...widget.element.querySelectorAll<HTMLElement>('.automations-cards-empty .automations-cards-create-button')].some(button => button.checkVisibility()),
		});
		const states = [state()];
		automationService.setAutomations([automation({ enabled: false })]);
		states.push(state());
		toggleDisabled();
		states.push(state());
		toggleDisabled();
		states.push(state());
		automationService.setAutomations([automation({ enabled: false }), automation({ id: 'shared', ownership: 'repository' })]);
		states.push(state());
		automationService.setAutomations([automation({ enabled: false }), automation({ id: 'shared', ownership: 'repository', isCreatedByCurrentUser: true, enabled: false })]);
		states.push(state());
		assert.deepStrictEqual(states, [
			{ header: false, emptyCreate: true },
			{ header: false, emptyCreate: true },
			{ header: true, emptyCreate: false },
			{ header: false, emptyCreate: true },
			{ header: true, emptyCreate: true },
			{ header: false, emptyCreate: true },
		]);
	});

	test('header offers Create with Agent followed by Create Manually with Import Automation in its dropdown', async () => {
		const { actionFactories, automationService, commandService, contextKeyService, contextMenuService, instantiationService, widget } = setup();
		const loadingTarget = widget.element.querySelector('.automations-cards-loading [data-onboarding-id="sessions.automations.create"]')!;
		automationService.setCatalogueState('ready');
		const emptyTarget = widget.element.querySelector('.automations-cards-empty [data-onboarding-id="sessions.automations.create"]')!;
		const headerActions = () => instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.CustomViewAutomations, contextKeyService)
			.flatMap(([, actions]) => actions);
		const empty = headerActions().map(action => action.id);
		automationService.setAutomations([automation()]);
		const populated = headerActions().map(action => action.id);
		const executed: unknown[][] = [];
		const execute = stub(commandService, 'executeCommand').callsFake(async (commandId: string, ...args: unknown[]) => {
			executed.push([commandId, ...args]);
			if (commandId === 'sessions.automations.createWithAgent') {
				await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(commandId)!.handler(accessor));
			}
			return undefined;
		});
		disposables.add(toDisposable(() => execute.restore()));
		const actions = headerActions();
		const createWithAgent = actions.find(action => action.id === 'sessions.automations.createWithAgent')!;
		const createManually = actions.find(action => action.id === 'sessionsView.newAutomation')!;
		const container = document.createElement('div');
		document.body.append(container);
		disposables.add(toDisposable(() => container.remove()));
		disposables.add(actionFactories.get(createWithAgent.id)!(createWithAgent, {}, instantiationService, 1)!).render(container);
		disposables.add(actionFactories.get(createManually.id)!(createManually, {}, instantiationService, 1)!).render(container);

		const [agentButton, manualButton, chevron] = container.querySelectorAll<HTMLElement>('.monaco-button');
		const headerTarget = resolveOnboardingTarget(getWindow(container), 'sessions.automations.create')!;
		let activations = 0;
		disposables.add(headerTarget.onDidActivate!(() => activations++));
		agentButton.click();
		await timeout(0);
		manualButton.click();
		await timeout(0);
		chevron.click();
		const dropdown = contextMenuService.delegate!.getActions();
		await dropdown[0].run();
		const onboardingButtonLabels = (target: Element) => (target.matches('.monaco-button') ? [target] : Array.from(target.querySelectorAll('.monaco-button')))
			.map(button => button.getAttribute('aria-label'));

		assert.deepStrictEqual({
			empty, populated,
			spotlightButtons: [loadingTarget, emptyTarget, headerTarget.element].map(onboardingButtonLabels),
			activations, labels: [agentButton.textContent, manualButton.textContent], dropdown: dropdown.map(action => action.label), executed,
		}, {
			empty: ['sessionsView.newAutomation', `submenuitem.${AgentsWindowMenus.AutomationsMoreActions.id}`],
			populated: ['sessions.automations.createWithAgent', 'sessionsView.newAutomation', `submenuitem.${AgentsWindowMenus.AutomationsMoreActions.id}`],
			spotlightButtons: [
				['Create with Agent'],
				['Create with Agent'],
				['Create with Agent'],
			],
			activations: 1,
			labels: ['Create with Agent', 'Create Manually'],
			dropdown: ['Import Automation...'],
			executed: [
				['sessions.automations.createWithAgent'],
				['workbench.action.sessions.newChat', { prompt: '/automate ', prefillPrompt: true }],
				['sessionsView.newAutomation'],
				['sessions.automations.import'],
			],
		});
	});

	for (const outcome of [OnboardingOutcome.Completed, OnboardingOutcome.Skipped, OnboardingOutcome.Dismissed, OnboardingOutcome.Aborted]) {
		test(`Create with Agent explains before touching the draft and handles ${outcome}`, async () => {
			const { commandService, dialogService, instantiationService } = setup();
			disposables.add(onboardingScenarioRegistry.register(createAutomationsTour()));
			instantiationService.stub(INewSessionComposerService, { hasDraftInput: true });
			dialogService.promptButtonIndex = 0;
			const execute = stub(commandService, 'executeCommand').resolves();
			disposables.add(toDisposable(() => execute.restore()));
			const introduction = new DeferredPromise<OnboardingOutcome>();
			const tours: string[] = [];
			const resets: string[] = [];
			let eligible = true;
			instantiationService.stub(IOnboardingScenarioService, {
				shouldShowNudge: () => eligible,
				runScenario: (id: string) => {
					tours.push(id);
					eligible = false;
					return tours.length === 1 ? introduction.p : Promise.resolve(OnboardingOutcome.Completed);
				},
				reset: (id: string) => {
					resets.push(id);
					eligible = true;
				},
			});
			const invoke = () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.automations.createWithAgent')!.handler(accessor));
			const firstClick = invoke();
			await invoke();
			const whileShowing = { prompts: dialogService.prompts.length, commands: execute.callCount };
			await introduction.complete(outcome);
			await firstClick;
			const afterDismissal = { prompts: dialogService.prompts.length, commands: execute.callCount, eligible };
			await invoke();

			const continues = outcome === OnboardingOutcome.Completed;
			const aborted = outcome === OnboardingOutcome.Aborted;
			assert.deepStrictEqual({ tours, resets, whileShowing, afterDismissal, prompts: dialogService.prompts.length, commands: execute.args }, {
				tours: aborted ? [AUTOMATIONS_TOUR_ID, AUTOMATIONS_TOUR_ID] : [AUTOMATIONS_TOUR_ID],
				resets: aborted ? [AUTOMATIONS_TOUR_ID] : [],
				whileShowing: { prompts: 0, commands: 0 },
				afterDismissal: { prompts: continues ? 1 : 0, commands: continues ? 1 : 0, eligible: aborted },
				prompts: continues ? 2 : 1,
				commands: Array.from({ length: continues ? 2 : 1 }, () => ['workbench.action.sessions.newChat', { prompt: '/automate ', prefillPrompt: true }]),
			});
		});
	}

	for (const replace of [false, true]) {
		test(`Create with Agent without introduction preserves draft confirmation (replace: ${replace})`, async () => {
			const { commandService, dialogService, instantiationService } = setup();
			disposables.add(onboardingScenarioRegistry.register(createAutomationsTour()));
			instantiationService.stub(INewSessionComposerService, { hasDraftInput: true });
			dialogService.promptButtonIndex = replace ? 0 : -1;
			const execute = stub(commandService, 'executeCommand').resolves();
			disposables.add(toDisposable(() => execute.restore()));
			let introductions = 0;
			instantiationService.stub(IOnboardingScenarioService, {
				shouldShowNudge: () => true,
				runScenario: async () => { introductions++; return OnboardingOutcome.Completed; },
			});
			await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.automations.createWithAgent')!.handler(accessor, { skipIntroduction: true }));
			assert.deepStrictEqual({ introductions, prompts: dialogService.prompts.length, commands: execute.args }, {
				introductions: 0,
				prompts: 1,
				commands: replace ? [['workbench.action.sessions.newChat', { prompt: '/automate ', prefillPrompt: true }]] : [],
			});
		});
	}

	for (const content of ['empty', 'text', 'attachment', 'mounted'] as const) {
		for (const choice of ['cancel', 'replace', 'view'] as const) {
			test(`Create with Agent handles ${choice} for a ${content} draft`, async () => {
				const storageService = disposables.add(new InMemoryStorageService());
				const { commandService, dialogService, instantiationService, sessionsService } = setup('archive', NullHoverService, undefined, storageService);
				const draft = {
					inputText: content === 'text' ? 'Keep my draft' : '',
					attachments: content === 'attachment' ? [toPasteVariableEntry('Notes', 'Attached notes', { id: 'notes' })] : [],
				};
				writeNewChatDraftState(storageService, draft);
				const savedDraft = readNewChatDraftState(storageService);
				if (content === 'mounted') {
					instantiationService.stub(INewSessionComposerService, { hasDraftInput: true });
				}
				dialogService.promptButtonIndex = choice === 'replace' ? 0 : choice === 'view' ? 1 : -1;
				const execute = stub(commandService, 'executeCommand').resolves();
				disposables.add(toDisposable(() => execute.restore()));

				await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.automations.createWithAgent')!.handler(accessor));

				assert.deepStrictEqual({
					prompts: dialogService.prompts.map(prompt => ({
						type: prompt.type, message: prompt.message, detail: prompt.detail,
						buttons: prompt.buttons?.map(button => button.label), cancelButton: prompt.cancelButton,
					})),
					commands: execute.args,
					draftNavigations: sessionsService.openNewSessionCalls,
					savedDraft: readNewChatDraftState(storageService),
				}, {
					prompts: content === 'empty' ? [] : [{
						type: 'warning',
						message: 'Replace your existing draft?',
						detail: 'This action will overwrite the existing new session draft, it will not be recoverable.',
						buttons: ['Replace Draft', 'View Draft'],
						cancelButton: true,
					}],
					commands: content === 'empty' || choice === 'replace'
						? [['workbench.action.sessions.newChat', { prompt: '/automate ', prefillPrompt: true }]]
						: [],
					draftNavigations: content !== 'empty' && choice === 'view' ? 1 : 0,
					savedDraft,
				});
			});
		}
	}

	for (const source of ['saved', 'mounted'] as const) {
		test(`Create with Agent skips the ${source} draft warning only while saved drafts are enabled`, async () => {
			const storageService = disposables.add(new InMemoryStorageService());
			const { commandService, dialogService, instantiationService, sessionsService } = setup('archive', NullHoverService, undefined, storageService);
			writeNewChatDraftState(storageService, {
				inputText: 'Keep my draft',
				attachments: [toPasteVariableEntry('Notes', 'Attached notes', { id: 'notes' })],
			});
			const savedDraft = readNewChatDraftState(storageService);
			if (source === 'mounted') {
				instantiationService.stub(INewSessionComposerService, { hasDraftInput: true });
			}
			const enabled = observableValue('savedDraftsEnabled', true);
			instantiationService.stub(ISessionDraftsService, { enabled });
			const execute = stub(commandService, 'executeCommand').resolves();
			disposables.add(toDisposable(() => execute.restore()));
			const invoke = () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.automations.createWithAgent')!.handler(accessor));

			await invoke();
			const enabledPrompts = dialogService.prompts.length;
			enabled.set(false, undefined);
			await invoke();

			assert.deepStrictEqual({
				enabledPrompts,
				disabledPrompts: dialogService.prompts.length,
				commands: execute.args,
				draftNavigations: sessionsService.openNewSessionCalls,
				savedDraft: readNewChatDraftState(storageService),
			}, {
				enabledPrompts: 0,
				disabledPrompts: 1,
				commands: [['workbench.action.sessions.newChat', { prompt: '/automate ', prefillPrompt: true }]],
				draftNavigations: 0,
				savedDraft,
			});
		});
	}

	for (const chatEnabled of [true, false]) {
		test(`header manual split button supports toolbar navigation and import (chat enabled: ${chatEnabled})`, async () => {
			const { actionFactories, automationService, contextKeyService, contextMenuService, instantiationService } = setup();
			ChatContextKeys.enabled.bindTo(contextKeyService).set(chatEnabled);
			automationService.setAutomations([automation()]);
			const actions = instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.CustomViewAutomations, contextKeyService)
				.flatMap(([, actions]) => actions);
			const create = actions.find(action => action.id === 'sessionsView.newAutomation')!;
			const container = document.createElement('div');
			document.body.append(container);
			disposables.add(toDisposable(() => container.remove()));
			const toolbar = disposables.add(new ActionBar(container, {
				actionViewItemProvider: (action, options) => actionFactories.get(action.id)?.(action, options, instantiationService, 1),
			}));
			toolbar.push([create, disposables.add(new Action('other', 'Other'))]);
			const [primary, dropdown] = container.querySelectorAll<HTMLElement>('.monaco-button');
			const other = container.querySelector<HTMLElement>('.action-label')!;
			const wrapper = primary.closest<HTMLElement>('.action-item')!;
			const initialTabStops = [wrapper, primary, dropdown, other].map(element => element.tabIndex);
			const key = (key: string, keyCode: number) => {
				document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true }));
				document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode, bubbles: true }));
			};
			toolbar.focus(0);
			const entry = document.activeElement === primary;
			key('ArrowRight', 39);
			const rightToDropdown = document.activeElement === dropdown;
			key('Enter', 13);
			const menu = contextMenuService.delegate!.getActions().map(action => action.label);
			contextMenuService.delegate!.onHide?.(false);
			key('ArrowRight', 39);
			const rightToOther = document.activeElement === other;
			key('ArrowLeft', 37);
			const leftFromOther = document.activeElement === dropdown;
			key('ArrowLeft', 37);
			const leftWithinSplit = document.activeElement === primary;
			toolbar.setFocusable(false);

			assert.deepStrictEqual({
				initialTabStops, primaryDisabled: primary.getAttribute('aria-disabled'), entry, rightToDropdown, menu,
				rightToOther, leftFromOther, leftWithinSplit,
				finalTabStops: [wrapper, primary, dropdown, other].map(element => element.tabIndex),
			}, {
				initialTabStops: [-1, 0, -1, -1],
				primaryDisabled: 'false', entry: true, rightToDropdown: true, menu: ['Import Automation...'],
				rightToOther: true, leftFromOther: true, leftWithinSplit: true, finalTabStops: [-1, -1, -1, -1],
			});
		});
	}

	test('refreshes every 60 seconds while visible without refreshing on window focus or overlapping requests', async () => {
		const clock = useFakeTimersWithRealAnimationFrames();
		const { widget, automationService, windowFocus } = setup();
		await clock.tickAsync(0);
		await clock.tickAsync(30_000);
		windowFocus.fire(false);
		windowFocus.fire(true);
		await clock.tickAsync(29_999);
		assert.strictEqual(automationService.refreshCalls, 1);
		const pending = new DeferredPromise<void>();
		automationService.pendingRefresh = pending.p;
		await clock.tickAsync(1);
		assert.strictEqual(automationService.refreshCalls, 2);
		windowFocus.fire(false);
		windowFocus.fire(true);
		await clock.tickAsync(120_000);
		assert.strictEqual(automationService.refreshCalls, 2);
		await pending.complete();
		await clock.tickAsync(59_999);
		assert.strictEqual(automationService.refreshCalls, 2);
		await clock.tickAsync(1);
		assert.strictEqual(automationService.refreshCalls, 3);
		widget.dispose();
		windowFocus.fire(true);
		await clock.tickAsync(120_000);
		assert.strictEqual(automationService.refreshCalls, 3);
	});

	test('a manual refresh in its history phase postpones the timer until 60 seconds after completion', async () => {
		const clock = useFakeTimersWithRealAnimationFrames();
		const { widget, automationService, instantiationService } = setup();
		await clock.tickAsync(59_000);
		const pending = new DeferredPromise<void>();
		automationService.pendingRefresh = pending.p;
		const command = CommandsRegistry.getCommand('sessions.automations.refresh')!;
		const refresh = instantiationService.invokeFunction(accessor => command.handler(accessor));
		automationService.isRefreshing.set(true, undefined);
		automationService.historyState.set('loading', undefined);
		await clock.tickAsync(61_000);
		const whileLoading = automationService.refreshCalls;
		await pending.complete();
		automationService.historyState.set('ready', undefined);
		automationService.isRefreshing.set(false, undefined);
		await refresh;
		await clock.tickAsync(59_999);
		const beforeNextPoll = automationService.refreshCalls;
		await clock.tickAsync(1);
		assert.deepStrictEqual({ whileLoading, beforeNextPoll, calls: automationService.refreshCalls, options: automationService.refreshOptions }, {
			whileLoading: 2, beforeNextPoll: 2, calls: 3,
			options: [{ background: true }, undefined, { background: true }],
		});
		widget.dispose();
	});

	test('automatic refresh failures are logged without toasts while explicit refresh reports the error', async () => {
		const clock = useFakeTimersWithRealAnimationFrames();
		const { widget, automationService, logService, refreshErrors, instantiationService } = setup();
		const failure = new Error('Offline');
		automationService.refreshFailure = failure;
		await clock.tickAsync(0);
		await clock.tickAsync(180_000);
		const automatic = { calls: automationService.refreshCalls, logged: logService.errors.length, toasts: [...refreshErrors] };
		const command = CommandsRegistry.getCommand('sessions.automations.refresh')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		assert.deepStrictEqual({
			automatic,
			calls: automationService.refreshCalls,
			logged: logService.errors.map(entry => entry.args[0]),
			toasts: refreshErrors,
		}, {
			automatic: { calls: 4, logged: 4, toasts: [] },
			calls: 5,
			logged: [failure, failure, failure, failure, failure],
			toasts: ['Could not refresh automations: Offline'],
		});
		widget.dispose();
	});

	for (const fails of [false, true]) {
		test(`refresh menu action reports when the request ${fails ? 'fails' : 'finishes'}`, async () => {
			const { automationService, commandService, instantiationService, contextKeyService, refreshErrors, configurationService } = setup();
			await configurationService.setUserConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, true);
			await timeout(0);
			automationService.setCatalogueState('ready');
			const ariaHost = document.createElement('div');
			document.body.appendChild(ariaHost);
			disposables.add(toDisposable(() => ariaHost.remove()));
			setARIAContainer(ariaHost);
			const progress = stub(instantiationService.get(IProgressService), 'withProgress').callThrough();
			disposables.add(toDisposable(() => progress.restore()));
			const execute = stub(commandService, 'executeCommand').callsFake(async commandId => {
				const command = CommandsRegistry.getCommand(commandId)!;
				await instantiationService.invokeFunction(accessor => command.handler(accessor));
				return undefined;
			});
			disposables.add(toDisposable(() => execute.restore()));
			automationService.refreshFailure = fails ? new Error('Offline') : undefined;
			const pending = new DeferredPromise<void>();
			automationService.pendingRefresh = pending.p;
			const action = instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.AutomationsMoreActions, contextKeyService)
				.flatMap(([, actions]) => actions).find(action => action.id === 'sessions.automations.refresh')!;
			const request = action.run();
			const started = ariaHost.textContent;
			await pending.complete();
			await request;
			assert.deepStrictEqual({
				calls: execute.callCount,
				errors: refreshErrors,
				progress: progress.firstCall.args[0],
				started,
				finished: ariaHost.textContent,
			}, {
				calls: 1, errors: fails ? ['Could not refresh automations: Offline'] : [],
				progress: { location: ProgressLocation.Notification, title: 'Refreshing cloud automations...', delay: 500 },
				started: 'Refreshing cloud automations...',
				finished: fails ? 'Refreshing cloud automations...' : 'Cloud automations refreshed.',
			});
		});
	}

	test('external run rows preserve identity, expose status and support keyboard actions without a native session', async () => {
		const { widget, automationService, opened } = setup();
		automationService.setAutomations([automation()]);
		const external = run({ sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/task'), status: 'running' });
		automationService.setRuns([external]);
		const row = widget.element.querySelector<HTMLElement>('.automations-temporary-run')!;
		row.querySelector<HTMLElement>('[aria-label="Open on GitHub"]')!.click();
		await timeout(0);
		const stop = row.querySelector<HTMLElement>('[aria-label="Stop"]')!;
		stop.focus();
		stop.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
		dispatchKeydown(stop, { key: 'Enter', keyCode: 13 });
		stop.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
		await timeout(0);
		const running = row.querySelector('.session-description')?.textContent?.includes('Running on GitHub');
		automationService.setRuns([{ ...external, status: 'completed' }]);
		assert.deepStrictEqual({
			running, stopped: automationService.stoppedRuns, opened,
			sameRow: widget.element.querySelector('.automations-temporary-run') === row,
			completed: row.getAttribute('aria-label')?.includes('Completed on GitHub'),
			stopVisible: !!row.querySelector('[aria-label="Stop"]'),
			externalVisible: !!row.querySelector('[aria-label="Open on GitHub"]'),
			focusInRow: row.contains(document.activeElement),
		}, { running: true, stopped: [external.id], opened: [external.externalResource!.toString()], sameRow: true, completed: true, stopVisible: false, externalVisible: true, focusInRow: true });
		automationService.setRuns([]);
		assert.strictEqual(document.activeElement, widget.element);
	});

	test('cloud run actions stay quiet at rest and reveal on keyboard focus', () => {
		const { widget, automationService } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/task') })]);
		const actions = widget.element.querySelector<HTMLElement>('.automations-run-actions')!;
		const action = actions.querySelector<HTMLElement>('[aria-label="Open on GitHub"]')!;
		widget.element.focus();
		const style = () => {
			const computed = getWindow(actions).getComputedStyle(actions);
			return { opacity: computed.opacity, pointerEvents: computed.pointerEvents };
		};
		const atRest = style();
		action.focus();
		const focused = style();
		widget.element.focus();
		assert.deepStrictEqual({ atRest, focused, blurred: style() }, {
			atRest: { opacity: '0', pointerEvents: 'none' },
			focused: { opacity: '1', pointerEvents: 'auto' },
			blurred: { opacity: '0', pointerEvents: 'none' },
		});
	});

	test('history states distinguish failed refresh from confirmed empty without hiding cached runs', () => {
		const { widget, automationService } = setup();
		automationService.setCatalogueState('ready');
		automationService.setAutomations([automation()]);
		const state = widget.element.querySelector('.automations-history-state')!;
		const empty = state.textContent;
		automationService.historyState.set('loading', undefined);
		const loading = state.textContent;
		automationService.setRuns([run({ sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/task') })]);
		automationService.historyState.set('error', undefined);
		assert.deepStrictEqual({
			empty, loading, error: state.textContent, rows: widget.element.querySelectorAll('.automations-temporary-run').length,
		}, {
			empty: 'No runs yet. Wait for the automation\'s next trigger, or run it now when available.',
			loading: '',
			error: 'Run history could not be refreshed. Showing the last available history. Use Refresh to try again.',
			rows: 1,
		});
	});

	test('background refresh does not insert messages or shift run history', () => {
		const { widget, automationService } = setup();
		automationService.setCatalogueState('ready');
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/task') })]);
		const history = widget.element.querySelector<HTMLElement>('.automations-history')!;
		const top = history.offsetTop;
		automationService.historyState.set('loading', undefined);
		automationService.setCatalogueState('loading');
		assert.deepStrictEqual({
			top: history.offsetTop,
			historyState: widget.element.querySelector<HTMLElement>('.automations-history-state')?.style.display,
			partialState: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')?.style.display,
		}, { top, historyState: 'none', partialState: 'none' });
	});

	test('incomplete catalogues do not claim an empty run history', () => {
		const { widget, automationService } = setup();
		automationService.setAutomations([automation()]);
		const state = widget.element.querySelector<HTMLElement>('.automations-history-state')!;
		const messages = (['loading', 'unavailable', 'error', 'ready'] as const).map(value => {
			automationService.setCatalogueState(value);
			return state.textContent;
		});
		assert.deepStrictEqual(messages, ['', '', '', 'No runs yet. Wait for the automation\'s next trigger, or run it now when available.']);
	});

	test('accessible empty history requires ready definitions, ready history and an existing automation', () => {
		const emptyAnnouncements: string[] = [];
		for (const catalogue of ['loading', 'unavailable', 'error', 'ready'] as const) {
			for (const history of ['loading', 'unavailable', 'error', 'ready', undefined] as const) {
				for (const hasDefinitions of [false, true]) {
					const content = buildAutomationsAccessibleContent(hasDefinitions ? [automation()] : [], [], catalogue, [], [], history);
					if (content.split('\n').includes('No runs.')) {
						emptyAnnouncements.push(`${catalogue}/${history}/${hasDefinitions}`);
					}
				}
			}
		}
		assert.deepStrictEqual(emptyAnnouncements, ['ready/ready/true', 'ready/undefined/true']);
	});

	test('first history failure does not claim to show cached history', () => {
		const { widget, automationService } = setup();
		automationService.setCatalogueState('ready');
		automationService.setAutomations([automation()]);
		automationService.historyState.set('error', undefined);
		const message = widget.element.querySelector('.automations-history-state')!.textContent;
		assert.strictEqual(message, 'Run history could not be loaded. Use Refresh to try again.');
	});

	test('completed cloud history uses cloud repository, separator and relative updated time', () => {
		const { widget, automationService } = setup();
		automationService.setAutomations([automation()]);
		const updatedAt = new Date().toISOString();
		const cloudRun = run({
			sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/task'),
			startedAt: '2026-01-01T00:00:00Z', updatedAt, status: 'completed',
		});
		automationService.setRuns([cloudRun]);
		const row = widget.element.querySelector('.automations-temporary-run')!;
		const details = row.querySelector('.session-details-row')!;
		const separators = details.querySelectorAll<HTMLElement>('.session-separator');
		const separatorStyles = () => [...separators].map(separator => ({
			display: getWindow(separator).getComputedStyle(separator).display,
			content: getWindow(separator).getComputedStyle(separator, '::before').content,
		}));
		const completedSeparators = separatorStyles();
		automationService.setRuns([{ ...cloudRun, status: 'running' }]);
		const runningSeparators = separatorStyles();
		automationService.setRuns([cloudRun]);
		assert.deepStrictEqual({
			cloud: !!details.querySelector('.session-details-icon .codicon-cloud-compact'),
			repository: details.querySelector('.session-badge')?.textContent,
			completedSeparators,
			runningSeparators,
			time: details.querySelector('.session-time')?.textContent,
			description: details.querySelector('.session-description')?.textContent,
			accessibleStatus: row.getAttribute('aria-label')?.includes('Completed on GitHub'),
		}, {
			cloud: true, repository: 'owner/private',
			completedSeparators: [{ display: 'none', content: 'none' }, { display: 'block', content: '"·"' }],
			runningSeparators: [{ display: 'block', content: '"·"' }, { display: 'block', content: '"·"' }],
			time: 'now', description: '', accessibleStatus: true,
		});
	});

	test('event trigger labels stay visible next to the row actions throughout history row hover and focus states', async () => {
		const { widget, automationService, configurationService, sessionsManagementService } = setup();
		configurationService.setUserConfiguration(SESSIONS_LIST_EXTERNAL_APPLICATION_BADGE_SETTING, ExternalSessionApplicationBadgeMode.Title);
		sessionsManagementService.setApplication('github/issue_labeled', 'Issue labeled');
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ externalResource: URI.parse('https://github.com/owner/private/tasks/exact') })]);
		await waitForSessionActions();
		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .monaco-list-row')!;
		const badge = row.querySelector<HTMLElement>('.session-external-application-badge-title')!;
		const toolbar = row.querySelector<HTMLElement>('.session-title-toolbar')!;
		const display = () => getWindow(badge).getComputedStyle(badge).display;
		const atRest = display();
		row.classList.add('hovered');
		const hovered = display();
		// Pointing at the label must not swap out the row's actions, such as Open on GitHub, next to it.
		badge.dispatchEvent(new MouseEvent('mouseenter'));
		const labelHovered = { label: display(), actions: getWindow(toolbar).getComputedStyle(toolbar).display };
		badge.dispatchEvent(new MouseEvent('mouseleave'));
		row.classList.remove('hovered');
		row.classList.add('focused');
		const focused = display();
		assert.deepStrictEqual({
			text: badge.textContent,
			atRest,
			hovered,
			labelHovered,
			focused,
			accessible: row.getAttribute('aria-label')?.includes('created in Issue labeled'),
		}, {
			text: 'Issue labeled',
			atRest: 'flex',
			hovered: 'flex',
			labelHovered: { label: 'flex', actions: 'block' },
			focused: 'flex',
			accessible: true,
		});
	});

	test('removing a focused external row restores focus when other history remains', () => {
		const { widget, automationService } = setup();
		automationService.setAutomations([automation()]);
		const first = run({ sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/private/tasks/first') });
		const second = { ...first, id: 'second', externalResource: URI.parse('https://github.com/owner/private/tasks/second') };
		automationService.setRuns([first, second]);
		widget.element.querySelector<HTMLElement>('.automations-run-actions [aria-label="Open on GitHub"]')!.focus();
		automationService.setRuns([second]);
		assert.deepStrictEqual({ rows: widget.element.querySelectorAll('.automations-temporary-run').length, focused: document.activeElement === widget.element }, { rows: 1, focused: true });
	});

	test('disabled cloud cards retain repository metadata and show schedules in local time when enabled', () => {
		const tooltips: string[] = [];
		const hoverService: IHoverService = {
			...NullHoverService,
			setupManagedHover: (delegate, element, content, options) => {
				if (element.classList.contains('automations-card-folder')) {
					assert.strictEqual(typeof content, 'string');
					tooltips.push(String(content));
				}
				return NullHoverService.setupManagedHover(delegate, element, content, options);
			},
		};
		const { widget, automationService } = setup('archive', hoverService);
		const cloud = automation({
			enabled: false,
			targetDisplay: { label: 'owner/private', icon: Codicon.cloud },
			schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0, timeZone: 'UTC' },
		});
		automationService.setAutomations([cloud]);
		const folder = widget.element.querySelector<HTMLElement>('.automations-card-folder')!;
		assert.deepStrictEqual({
			visible: folder.style.display, text: folder.textContent, cloudIcon: !!folder.querySelector('.codicon-cloud'),
			ariaLabel: folder.getAttribute('aria-label'), tooltips,
			accessible: buildAutomationsAccessibleContent([cloud], [], 'ready', []).includes('owner/private'),
		}, { visible: '', text: 'private', cloudIcon: true, ariaLabel: 'owner/private', tooltips: ['owner/private'], accessible: true });
		automationService.setAutomations([{ ...cloud, enabled: true }]);
		const local = automationScheduleToLocal(cloud.schedule);
		const time = new Date(Date.UTC(2000, 0, 1, local.scheduleHour, local.scheduleMinute))
			.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
		assert.strictEqual(widget.element.querySelector('.automations-card-schedule')?.textContent, `Daily at ${time}`);
	});

	test('uses sentence-case Cron for saved cards and accessible schedule text', () => {
		const { widget, automationService } = setup();
		const item = automation({
			schedule: { interval: 'cron', cronExpression: '*/15 * * * *', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
		});
		automationService.setAutomations([item]);
		assert.deepStrictEqual({
			label: widget.element.querySelector('.automations-card-schedule')?.textContent,
			accessible: buildAutomationsAccessibleContent([item], [], 'ready', []).includes('Cron: */15 * * * *'),
		}, { label: 'Cron: */15 * * * *', accessible: true });
	});

	test('run updates do not rerender catalogue cards', () => {
		const { automationService } = setup();
		automationService.setAutomations([
			automation(),
			automation({ id: 'hidden', ownership: 'repository', isCreatedByCurrentUser: false }),
		]);
		const capability = stub(automationService, 'canUpdateAutomation').callThrough();
		disposables.add(toDisposable(() => capability.restore()));
		automationService.setRuns([run({ automationId: 'hidden', status: 'running' })]);
		automationService.setRuns([run({ automationId: 'hidden', status: 'completed' })]);
		automationService.setRuns([run({ status: 'running' })]);
		assert.strictEqual(capability.callCount, 0);
	});

	test('shared creator preference filters cards, history and accessible content without changing the catalogue', () => {
		const { widget, automationService, instantiationService } = setup();
		const storageService = instantiationService.get(IStorageService);
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const accessibleView = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view')!;
		const accessibleProvider = disposables.add(instantiationService.invokeFunction(accessor => accessibleView.getProvider(accessor))!);
		const items = [
			automation({ id: 'local', name: 'Local', isCreatedByCurrentUser: undefined }),
			automation({ id: 'personal', name: 'Personal', ownership: 'user', isCreatedByCurrentUser: undefined }),
			automation({ id: 'mine', name: 'Mine', ownership: 'repository' }),
			automation({ id: 'other', name: 'Other', ownership: 'repository', isCreatedByCurrentUser: false }),
			automation({ id: 'unknown', name: 'Unknown', ownership: 'repository', isCreatedByCurrentUser: undefined, enabled: false }),
		];
		automationService.setAutomations(items);
		automationService.setRuns(items.map(item => run({
			id: `${item.id}-run`, automationId: item.id, sessionResource: undefined,
			externalResource: URI.parse(`https://github.com/owner/repo/tasks/${item.id}`),
		})));
		automationService.setCatalogueState('ready');
		const snapshot = () => {
			const content = accessibleProvider.provideContent();
			return {
				cards: Array.from(widget.element.querySelectorAll('.automations-card-name-text'), element => element.textContent).sort(),
				history: Array.from(widget.element.querySelectorAll('.automations-temporary-run .session-title'), element => element.textContent).sort(),
				accessible: items.filter(item => content.includes(item.name)).map(item => item.name).sort(),
			};
		};
		const before = snapshot();
		setShowSharedAutomationsByOthers(storageService, true);
		const optedIn = snapshot();
		setShowSharedAutomationsByOthers(storageService, false);
		const own = ['Local', 'Mine', 'Personal'];
		const all = ['Local', 'Mine', 'Other', 'Personal', 'Unknown'];
		assert.deepStrictEqual({ before, optedIn, after: snapshot(), stored: automationService.automations.get().length }, {
			before: { cards: own, history: own, accessible: own },
			optedIn: { cards: all, history: all, accessible: all },
			after: { cards: own, history: own, accessible: own },
			stored: 5,
		});
	});

	test('hidden shared automations leave the empty state and no-runs message consistent', () => {
		const { widget, automationService, contextKeyService } = setup();
		automationService.setAutomations([automation({ ownership: 'repository', isCreatedByCurrentUser: false })]);
		automationService.setRuns([run({ externalResource: URI.parse('https://github.com/owner/repo/tasks/other') })]);
		automationService.setCatalogueState('ready');
		const empty = () => ({
			hasItems: contextKeyService.getContextKeyValue(AutomationsHasItemsContext.key),
			cards: widget.element.querySelectorAll('.automations-card-wrapper').length,
			history: widget.element.querySelector<HTMLElement>('.automations-history')?.style.display,
			message: widget.element.querySelector('.automations-history-state')?.textContent,
		});
		const onlyHidden = empty();
		automationService.setAutomations([automation({ ownership: 'repository', isCreatedByCurrentUser: false }), automation({ id: 'mine' })]);
		assert.deepStrictEqual({ onlyHidden, withOwn: empty() }, {
			onlyHidden: { hasItems: false, cards: 0, history: 'none', message: '' },
			withOwn: { hasItems: true, cards: 1, history: 'none', message: 'No runs yet. Wait for the automation\'s next trigger, or run it now when available.' },
		});
	});

	test('more actions collapses empty shortcut columns without hiding assigned shortcuts', async () => {
		const { actionFactories, contextKeyService, contextMenuService, instantiationService, configurationService } = setup();
		await configurationService.setUserConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, true);
		const action = instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.CustomViewAutomations, contextKeyService)
			.flatMap(([, actions]) => actions).find(action => action instanceof SubmenuItemAction)!;
		const container = document.createElement('div');
		document.body.append(container);
		disposables.add(toDisposable(() => container.remove()));
		const item = disposables.add(actionFactories.get(AgentsWindowMenus.AutomationsMoreActions.id)!(action, {}, instantiationService, 1)!);
		item.render(container);
		dispatchKeydown(container.querySelector<HTMLElement>('[role="button"]')!, { key: 'Enter', keyCode: 13 });
		const delegate = contextMenuService.delegate!;
		const menuContainer = document.createElement('div');
		menuContainer.className = delegate.getMenuClassName!();
		container.append(menuContainer);
		const keybinding = upcastPartial<ResolvedKeybinding>({ getLabel: () => 'Ctrl+R' });
		disposables.add(new Menu(menuContainer, [
			disposables.add(new Action('withoutShortcut', 'No shortcut')),
			disposables.add(new Action('withShortcut', 'With shortcut')),
		], { getKeyBinding: action => action.id === 'withShortcut' ? keybinding : undefined }, unthemedMenuStyles));
		assert.deepStrictEqual(Array.from(menuContainer.querySelectorAll<HTMLElement>('.keybinding'), element => ({
			text: element.textContent,
			displayed: getWindow(element).getComputedStyle(element).display !== 'none',
		})), [
			{ text: '', displayed: false },
			{ text: 'Ctrl+R', displayed: true },
		]);
	});

	test('more actions follows cloud enablement and unfiltered creator attribution', async () => {
		const { automationService, configurationService, contextKeyService, instantiationService } = setup();
		const setConfiguration = async (key: string, value: boolean) => {
			await configurationService.setUserConfiguration(key, value);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: setting => setting === key, affectedKeys: new Set([key]),
				change: { keys: [key], overrides: [] }, source: ConfigurationTarget.USER,
			});
		};
		const storageService = instantiationService.get(IStorageService);
		const update = stub(configurationService, 'updateValue').callThrough();
		const store = stub(storageService, 'store').callThrough();
		disposables.add(toDisposable(() => update.restore()));
		disposables.add(toDisposable(() => store.restore()));
		const header = () => instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.CustomViewAutomations, contextKeyService).flatMap(([, actions]) => actions);
		const moreActions = () => header().find(action => action instanceof SubmenuItemAction && action.item.submenu === AgentsWindowMenus.AutomationsMoreActions);
		const menu = () => instantiationService.get(IMenuService).getMenuActions(AgentsWindowMenus.AutomationsMoreActions, contextKeyService).flatMap(([, actions]) => actions);
		const withoutCloud = menu().map(action => action.id);
		const hiddenWithoutCloud = !moreActions();
		await setConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, true);
		const settings = moreActions();
		assert.ok(settings instanceof SubmenuItemAction);
		const menuIsLast = header().at(-1)?.id === settings.id;
		const refreshInHeader = header().some(action => action.id === 'sessions.automations.refresh');
		const discovered = () => menu().map(action => action.id);
		const catalogueStates = [discovered()];
		automationService.setAutomations([automation(), automation({ id: 'personal', ownership: 'user', isCreatedByCurrentUser: false })]);
		catalogueStates.push(discovered());
		automationService.setAutomations([automation({ ownership: 'repository', isCreatedByCurrentUser: true })]);
		catalogueStates.push(discovered());
		automationService.setAutomations([automation({ ownership: 'repository', isCreatedByCurrentUser: false })]);
		const withCloud = menu().map(action => action.id);
		const checked = () => menu().find(action => action.id === 'sessions.automations.toggleShowSharedByOthers')!.checked;
		const before = checked();
		const command = CommandsRegistry.getCommand('sessions.automations.toggleShowSharedByOthers')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		const afterOn = checked();
		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		const afterOff = checked();
		automationService.setAutomations([automation({ ownership: 'repository', isCreatedByCurrentUser: undefined })]);
		catalogueStates.push(discovered());
		await setConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, false);
		const disabledCloud = { hidden: !moreActions(), actions: discovered() };
		await setConfiguration(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING, true);
		catalogueStates.push(discovered());
		automationService.setAutomations([]);
		catalogueStates.push(discovered());
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		const withoutChatReady = { hidden: !moreActions(), actions: discovered() };
		ChatEntitlementContextKeys.Setup.hidden.bindTo(contextKeyService).set(true);
		const hiddenWithAI = !moreActions();
		ChatEntitlementContextKeys.Setup.hidden.bindTo(contextKeyService).set(false);
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(false);
		assert.deepStrictEqual({
			withoutCloud, hiddenWithoutCloud, withCloud, catalogueStates, disabledCloud, menuIsLast, refreshInHeader, label: settings.label,
			states: [before, afterOn, afterOff], withoutChatReady, hiddenWithAI, hiddenWithAutomations: !moreActions(),
			configurationWrites: update.callCount,
			storageWrites: store.getCalls().map(call => call.args.slice(1)),
		}, {
			withoutCloud: ['sessions.automations.toggleShowDisabled'], hiddenWithoutCloud: false,
			withCloud: ['sessions.automations.toggleShowDisabled', 'sessions.automations.refresh', 'sessions.automations.toggleShowSharedByOthers'],
			catalogueStates: [
				['sessions.automations.toggleShowDisabled', 'sessions.automations.refresh'],
				['sessions.automations.toggleShowDisabled', 'sessions.automations.refresh'],
				['sessions.automations.toggleShowDisabled', 'sessions.automations.refresh'],
				['sessions.automations.toggleShowDisabled', 'sessions.automations.refresh', 'sessions.automations.toggleShowSharedByOthers'],
				['sessions.automations.toggleShowDisabled', 'sessions.automations.refresh', 'sessions.automations.toggleShowSharedByOthers'],
				['sessions.automations.toggleShowDisabled', 'sessions.automations.refresh'],
			],
			disabledCloud: { hidden: false, actions: ['sessions.automations.toggleShowDisabled'] },
			menuIsLast: true, refreshInHeader: false, label: 'View options',
			states: [false, true, false],
			withoutChatReady: { hidden: false, actions: ['sessions.automations.toggleShowDisabled'] },
			hiddenWithAI: true, hiddenWithAutomations: true,
			configurationWrites: 0,
			storageWrites: [
				[true, StorageScope.PROFILE, StorageTarget.MACHINE],
				[false, StorageScope.PROFILE, StorageTarget.MACHINE],
			],
		});
	});

	test('shared creator menu choice is restored and stays consistent across views using local storage', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const first = setup('archive', NullHoverService, undefined, storageService);
		const item = automation({ ownership: 'repository', isCreatedByCurrentUser: false });
		first.automationService.setAutomations([item]);
		const command = CommandsRegistry.getCommand('sessions.automations.toggleShowSharedByOthers')!;
		await first.instantiationService.invokeFunction(accessor => command.handler(accessor));
		const restored = setup('archive', NullHoverService, undefined, storageService);
		restored.automationService.setAutomations([item]);
		const isolated = setup();
		isolated.automationService.setAutomations([item]);
		const snapshot = () => ({
			cards: [first, restored, isolated].map(view => view.widget.element.querySelectorAll('.automations-card-wrapper').length),
			stored: getShowSharedAutomationsByOthers(storageService),
		});
		const shown = snapshot();
		await restored.instantiationService.invokeFunction(accessor => command.handler(accessor));
		assert.deepStrictEqual({ shown, hidden: snapshot() }, {
			shown: { cards: [1, 1, 0], stored: true },
			hidden: { cards: [0, 0, 0], stored: false },
		});
	});

	test('disabled filter remains usable before chat is ready', () => {
		const { widget, automationService, contextKeyService, disabledFilter, toggleDisabled } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setAutomations([automation({ enabled: false })]);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(false);
		const action = disabledFilter();
		toggleDisabled();
		assert.deepStrictEqual({
			enabled: action.enabled, checked: disabledFilter().checked,
			display: widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!.style.display,
		}, { enabled: true, checked: true, display: '' });
	});

	test('renders collapsible ownership sections with repository guidance and removes empty groups', () => {
		const tooltips: string[] = [];
		const hoverService: IHoverService = {
			...NullHoverService,
			setupDelayedHover: (target, options) => {
				if (target.classList.contains('automations-ownership-info')) {
					const content = (typeof options === 'function' ? options() : options).content;
					tooltips.push(typeof content === 'string' ? content : String(content));
				}
				return toDisposable(() => { });
			},
		};
		const { widget, automationService } = setup('archive', hoverService);
		const items = [
			automation({ id: 'shared', name: 'Repository review', ownership: 'repository' }),
			automation({ id: 'legacy', name: 'Legacy review' }),
			automation({ id: 'personal', name: 'Personal review', ownership: 'user' }),
			automation({ id: 'local', name: 'Local review' }),
		];
		automationService.setAutomations(items);
		const sections = Array.from(widget.element.querySelectorAll<HTMLDetailsElement>('.automations-ownership-section'));
		const repositorySection = sections[1];
		repositorySection.open = false;
		automationService.setAutomations(items);
		const snapshot = () => sections.map(section => ({
			title: section.querySelector('.automations-ownership-title')?.textContent,
			open: section.open,
			cards: Array.from(section.querySelectorAll('.automations-card-name-text'), element => element.textContent),
			description: section.querySelector('summary')?.getAttribute('aria-description'),
			info: section.querySelector('.automations-ownership-info') ? {
				hidden: section.querySelector('.automations-ownership-info')?.getAttribute('aria-hidden'),
				codicon: section.querySelector('.automations-ownership-info')?.classList.contains('codicon-info'),
				tabIndex: (section.querySelector('.automations-ownership-info') as HTMLElement).tabIndex,
			} : undefined,
		}));
		const grouped = snapshot();
		const accessible = buildAutomationsAccessibleContent(items, [], 'ready', []);
		automationService.setAutomations([items[0]]);
		const repositoryOnlyAccessible = buildAutomationsAccessibleContent([items[0]], [], 'ready', []);
		assert.deepStrictEqual({
			grouped,
			tooltips,
			accessibleGroups: ['Your automations', 'Shared automations', 'These automations are visible to anyone with repository access, and can be edited by anyone with write access.'].map(label => accessible.includes(label)),
			accessibleOrder: accessible.indexOf('Legacy review') < accessible.indexOf('Repository review'),
			remaining: Array.from(widget.element.querySelectorAll('.automations-ownership-section .automations-ownership-title'), element => element.textContent),
			emptyPersonal: {
				title: widget.element.querySelector('.automations-ownership-empty .automations-cards-empty-title')?.textContent,
				description: widget.element.querySelector('.automations-ownership-empty .automations-cards-empty-description')?.textContent,
				button: widget.element.querySelector('.automations-ownership-empty .monaco-button')?.textContent,
				accessible: repositoryOnlyAccessible.includes('Your automations\nNo automations.'),
			},
		}, {
			grouped: [
				{ title: 'Your automations', open: true, cards: ['Legacy review', 'Personal review', 'Local review'], description: null, info: undefined },
				{
					title: 'Shared automations', open: false, cards: ['Repository review'],
					description: 'These automations are visible to anyone with repository access, and can be edited by anyone with write access.',
					info: { hidden: 'true', codicon: true, tabIndex: -1 },
				},
			],
			tooltips: ['These automations are visible to anyone with repository access, and can be edited by anyone with write access.'],
			accessibleGroups: [true, true, true], accessibleOrder: true, remaining: ['Your automations', 'Shared automations'],
			emptyPersonal: {
				title: 'No automations yet',
				description: 'Describe what you want to automate, then choose when it runs.',
				button: 'Create with Agent',
				accessible: true,
			},
		});
	});

	test('accessible cloud history includes needs-input status, external link and refresh errors', () => {
		const external = run({ status: 'running', sessionResource: undefined, needsInput: true, statusDescription: 'Needs input on GitHub', externalResource: URI.parse('https://github.com/owner/private/tasks/task') });
		const content = buildAutomationsAccessibleContent([automation()], [external], 'ready', [], [], 'error');
		assert.deepStrictEqual({
			needsInput: content.includes('Needs input on GitHub'),
			external: content.includes('https://github.com/owner/private/tasks/task'),
			error: content.includes('Run history could not be refreshed. Use Refresh to try again.'),
		}, { needsInput: true, external: true, error: true });
	});

	test('reports the Automations view when rendered', () => {
		const { telemetryService } = setup();

		assert.deepStrictEqual(telemetryService.events, [
			{ name: 'automation.viewShown', data: { surface: 'agentsWindow' } },
		]);
	});

	function dispatchContextMenu(target: HTMLElement): void {
		target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
	}

	function getMoreActionsButton(widget: AutomationsCardsWidget): HTMLElement {
		const button = widget.element.querySelector<HTMLElement>('.automations-card-more-actions-button');
		assert.ok(button);
		return button;
	}

	function openAutomationCardMenu(widget: AutomationsCardsWidget, contextMenuService: TestContextMenuService): IContextMenuMenuDelegate {
		getMoreActionsButton(widget).click();
		const delegate = contextMenuService.menuDelegate;
		assert.ok(delegate);
		return delegate;
	}

	test('renders localized schedules and shared session rows', () => {
		const { automationService, widget } = setup();
		const item = automation({ schedule: { interval: 'daily', scheduleHour: 13, scheduleMinute: 5, scheduleDay: 0 } });
		automationService.setAutomations([item]);
		automationService.setRuns([run()]);
		const scheduleTime = new Date(Date.UTC(2000, 0, 1, 13, 5));

		assert.deepStrictEqual({
			schedule: widget.element.querySelector('.automations-card-meta-item')?.textContent,
			sessionTitle: widget.element.querySelector('.automations-run-session-list .monaco-highlighted-label')?.textContent,
			fallbackRows: widget.element.querySelectorAll('.automations-run-card').length,
		}, {
			schedule: `Daily at ${scheduleTime.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })}`,
			sessionTitle: 'Daily review',
			fallbackRows: 0,
		});
	});

	test('renders weekdays consistently in visible, ARIA and accessible summaries', () => {
		const { automationService, widget } = setup();
		const item = automation({ schedule: { interval: 'weekdays', scheduleHour: 13, scheduleMinute: 5, scheduleDay: 6 } });
		const time = new Date(Date.UTC(2000, 0, 1, 13, 5)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
		const expected = `Weekdays at ${time}`;
		automationService.setAutomations([item]);
		assert.deepStrictEqual({
			card: widget.element.querySelector('.automations-card-schedule')?.textContent,
			aria: widget.element.querySelector('.automations-card')?.getAttribute('aria-label'),
			accessible: buildAutomationsAccessibleContent([item], [], 'ready').includes(`Schedule: ${expected}`),
		}, { card: expected, aria: `${item.name} — ${expected}`, accessible: true });
	});

	for (const interval of ['daily', 'weekly'] as const) {
		test(`renders ${interval} UTC schedule in local time consistently in cards and accessible view`, () => {
			const { automationService, widget } = setup();
			const item = automation({ schedule: { interval, timeZone: 'UTC', scheduleHour: 2, scheduleMinute: 45, scheduleDay: 0 } });
			const local = automationScheduleToLocal(item.schedule);
			const time = new Date(Date.UTC(2000, 0, 1, local.scheduleHour, local.scheduleMinute))
				.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
			const expected = `${interval === 'daily' ? 'Daily' : DAYS_OF_WEEK[local.scheduleDay]} at ${time}`;
			automationService.setAutomations([item]);
			const accessible = buildAutomationsAccessibleContent([item], [], 'ready');
			assert.deepStrictEqual({
				card: widget.element.querySelector('.automations-card-schedule')?.textContent,
				accessible: accessible.includes(`Schedule: ${expected}`),
				canonicalHour: item.schedule.scheduleHour,
				canonicalZone: item.schedule.timeZone,
			}, { card: expected, accessible: true, canonicalHour: 2, canonicalZone: 'UTC' });
		});
	}

	test('renders card metadata below the prompt and updates enabled and workspace states', async () => {
		const storage = disposables.add(new InMemoryStorageService());
		setShowDisabledAutomations(storage, true);
		const { automationService, automationDialogService, widget } = setup('archive', NullHoverService, undefined, storage);
		const prompt = 'Review the workspace and summarize changes. '.repeat(5);
		const manual = { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 } satisfies IAutomationSchedule;
		const states = [
			automation({ prompt, schedule: manual }),
			automation({ prompt, schedule: manual, target: { kind: 'quickChat', providerId: 'host', sessionTypeId: 'copilotcli' } }),
			automation({ prompt, enabled: false }),
			automation({ prompt, enabled: false, target: { kind: 'quickChat', providerId: 'host', sessionTypeId: 'copilotcli' } }),
			automation({ prompt }),
		];
		automationService.setAutomations([states[0]]);
		const card = widget.element.querySelector<HTMLElement>('.automations-card')!;
		const main = card.querySelector<HTMLButtonElement>('.automations-card-main')!;
		const actions = card.querySelector('.automations-card-actions');
		main.focus();
		const presentations = states.map(item => {
			automationService.setAutomations([item]);
			const folder = card.querySelector<HTMLElement>('.automations-card-folder')!;
			return {
				status: card.querySelector('.automations-card-schedule')?.textContent,
				icon: card.querySelector('.automations-card-schedule .codicon')?.className,
				folderVisible: folder.style.display !== 'none',
				disabled: card.classList.contains('automation-disabled'),
				label: card.getAttribute('aria-label'),
			};
		});
		assert.deepStrictEqual({
			presentations,
			order: Array.from(main.children, element => element.className),
			prompt: card.querySelector('.automations-card-prompt')?.textContent,
			folder: card.querySelector('.automations-card-folder')?.textContent,
			folderIcon: card.querySelector('.automations-card-folder .codicon')?.className,
			decorativeIcons: Array.from(card.querySelectorAll('.automations-card-meta .codicon'), element => element.getAttribute('aria-hidden')),
			sameCard: widget.element.querySelector('.automations-card') === card,
			sameActions: card.querySelector('.automations-card-actions') === actions,
			focusPreserved: document.activeElement === main,
		}, {
			presentations: [
				{ status: 'Manual', icon: 'codicon codicon-person', folderVisible: true, disabled: false, label: 'Daily review — Manual' },
				{ status: 'Manual', icon: 'codicon codicon-person', folderVisible: false, disabled: false, label: 'Daily review — Manual' },
				{ status: 'Disabled', icon: 'codicon codicon-circle-slash', folderVisible: false, disabled: true, label: 'Daily review — Disabled' },
				{ status: 'Disabled', icon: 'codicon codicon-circle-slash', folderVisible: false, disabled: true, label: 'Daily review — Disabled' },
				{ status: 'Hourly', icon: 'codicon codicon-clockface', folderVisible: true, disabled: false, label: 'Daily review — Hourly' },
			],
			order: ['automations-card-name', 'automations-card-prompt', 'automations-card-meta'],
			prompt,
			folder: 'workspace',
			folderIcon: 'codicon codicon-folder',
			decorativeIcons: ['true', 'true'],
			sameCard: true,
			sameActions: true,
			focusPreserved: true,
		});
		automationService.setAutomations([states[2]]);
		main.click();
		await timeout(0);
		assert.strictEqual(automationDialogService.lastOptions?.existing?.enabled, false);
	});

	test('keeps a local run on its card until the session resolves without reviving after deletion', async () => {
		const { automationService, sessionsManagementService, widget } = setup();
		automationService.setAutomations([automation()]);
		const pendingRun = run({ status: 'pending', sessionResource: undefined });
		automationService.setRuns([pendingRun]);
		const card = widget.element.querySelector<HTMLElement>('.automations-card')!;
		const runButton = card.querySelector<HTMLElement>('.automations-card-run-button')!;
		const pending = {
			historyRows: widget.element.querySelectorAll('.automations-history-group-runs .session-item').length,
			prompt: card.querySelector('.automations-card-prompt')?.textContent,
			buttonDisabled: runButton.getAttribute('aria-disabled'),
			buttonLabel: runButton.getAttribute('aria-label'),
			cardLabel: card.getAttribute('aria-label'),
		};

		automationService.setRuns([{ ...pendingRun, status: 'running' }]);
		const running = {
			historyRows: widget.element.querySelectorAll('.automations-history-group-runs .session-item').length,
			cardLabel: card.getAttribute('aria-label'),
		};

		automationService.setRuns([{ ...pendingRun, status: 'running', sessionResource: SESSION_RESOURCE }]);
		const resolved = {
			historyRows: widget.element.querySelectorAll('.automations-run-session-list .session-item').length,
			prompt: card.querySelector('.automations-card-prompt')?.textContent,
			buttonDisabled: runButton.getAttribute('aria-disabled'),
			buttonLabel: runButton.getAttribute('aria-label'),
			cardLabel: card.getAttribute('aria-label'),
		};
		const completedRun = { ...pendingRun, status: 'completed' as const, sessionResource: SESSION_RESOURCE };
		automationService.setRuns([completedRun]);
		await sessionsManagementService.deleteSession(sessionsManagementService.session);
		const deleted = {
			historyRows: widget.element.querySelectorAll('.automations-run-session-list .session-item').length,
			prompt: card.querySelector('.automations-card-prompt')?.textContent,
			buttonDisabled: runButton.getAttribute('aria-disabled'),
			buttonLabel: runButton.getAttribute('aria-label'),
			cardLabel: card.getAttribute('aria-label'),
		};
		automationService.setRuns([{ ...completedRun, sessionResource: undefined }]);

		assert.deepStrictEqual({
			pending,
			running,
			resolved,
			deleted,
			sessionlessCompleted: {
				historyRows: widget.element.querySelectorAll('.automations-run-session-list .session-item').length,
				prompt: card.querySelector('.automations-card-prompt')?.textContent,
				buttonDisabled: runButton.getAttribute('aria-disabled'),
				buttonLabel: runButton.getAttribute('aria-label'),
				cardLabel: card.getAttribute('aria-label'),
			},
		}, {
			pending: {
				historyRows: 0,
				prompt: 'Starting run...',
				buttonDisabled: 'true',
				buttonLabel: 'Running',
				cardLabel: 'Daily review — Running',
			},
			running: {
				historyRows: 0,
				cardLabel: 'Daily review — Running',
			},
			resolved: {
				historyRows: 1,
				prompt: automation().prompt,
				buttonDisabled: 'false',
				buttonLabel: 'Run now',
				cardLabel: 'Daily review — Hourly',
			},
			deleted: {
				historyRows: 0,
				prompt: automation().prompt,
				buttonDisabled: 'false',
				buttonLabel: 'Run now',
				cardLabel: 'Daily review — Hourly',
			},
			sessionlessCompleted: {
				historyRows: 0,
				prompt: automation().prompt,
				buttonDisabled: 'false',
				buttonLabel: 'Run now',
				cardLabel: 'Daily review — Hourly',
			},
		});
	});

	test('history rows show the automation name instead of the session title', () => {
		const { automationService, widget } = setup();
		const now = Date.now();
		automationService.setAutomations([automation({ name: 'Zebra digest' }), automation({ id: 'cloud', name: 'Cloud review' })]);
		automationService.setRuns([
			run({ id: 'local', sessionResource: SECOND_SESSION_RESOURCE, startedAt: new Date(now).toISOString() }),
			run({
				id: 'cloud-run', automationId: 'cloud', sessionResource: SESSION_RESOURCE,
				externalResource: URI.parse('https://github.com/owner/private/tasks/cloud'), startedAt: new Date(now - 1000).toISOString(),
			}),
		]);
		const titles = () => [...widget.element.querySelectorAll('.automations-history-group-runs .session-item')].map(row =>
			row.querySelector('.monaco-highlighted-label')?.textContent ?? row.querySelector('.session-title')?.textContent);
		const initial = titles();
		automationService.setAutomations([automation({ name: 'Renamed digest' }), automation({ id: 'cloud', name: 'Cloud review' })]);
		assert.deepStrictEqual({ initial, renamed: titles() }, {
			initial: ['Zebra digest', 'Cloud review'],
			renamed: ['Renamed digest', 'Cloud review'],
		});
	});

	test('local session resolution keeps older cloud runs in chronological order', () => {
		const { automationService, widget } = setup();
		const now = Date.now();
		automationService.setAutomations([automation(), automation({ id: 'cloud', name: 'Cloud review' })]);
		const local = run({ status: 'pending', sessionResource: undefined, startedAt: new Date(now).toISOString() });
		const cloud = run({
			id: 'cloud-run', automationId: 'cloud', status: 'completed', sessionResource: undefined,
			externalResource: URI.parse('https://github.com/owner/private/tasks/cloud'), startedAt: new Date(now - 1000).toISOString(),
		});
		const titles = () => [...widget.element.querySelectorAll('.automations-history-group-runs .session-item')].map(row =>
			row.querySelector('.monaco-highlighted-label')?.textContent ?? row.querySelector('.session-title')?.textContent);
		automationService.setRuns([local, cloud]);
		const pending = titles();
		const cloudRow = widget.element.querySelector('.automations-temporary-run')!;
		const cloudAction = cloudRow.querySelector<HTMLElement>('[aria-label="Open on GitHub"]')!;
		cloudAction.focus();
		automationService.setRuns([{ ...local, status: 'running', sessionResource: SESSION_RESOURCE }, cloud]);
		const running = titles();
		const cloudFocusPreserved = document.activeElement === cloudAction;
		automationService.setRuns([{ ...local, status: 'completed', sessionResource: SESSION_RESOURCE }, cloud]);
		assert.deepStrictEqual({
			pending, running, completed: titles(), cloudFocusPreserved,
			cloudRowPreserved: widget.element.querySelector('.automations-temporary-run') === cloudRow,
		}, {
			pending: ['Cloud review'], running: ['Daily review', 'Cloud review'],
			completed: ['Daily review', 'Cloud review'], cloudFocusPreserved: true, cloudRowPreserved: true,
		});
	});

	test('history reveals twenty more entries at a time after resolving and deduplicating sessions', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 33);
		automationService.setRuns([
			run({ id: 'unresolved', sessionResource: URI.parse('vscode-chat-session://test/missing') }),
			...history,
			{ ...history[0], id: 'same-chat-older-run' },
		]);
		const button = widget.element.querySelector<HTMLElement>('.automations-history-show-more')!;
		const snapshot = () => ({
			titles: [...widget.element.querySelectorAll('.automations-run-session-list .monaco-highlighted-label')].map(label => label.textContent),
			showMore: button.style.display !== 'none',
			label: button.getAttribute('aria-label'),
			focused: document.activeElement?.closest('.automations-run-session-list')?.querySelector('.monaco-list-row.focused .monaco-highlighted-label')?.textContent,
		});
		const initial = snapshot();
		button.focus();
		dispatchKeydown(button, { key: 'Enter', keyCode: 13 });
		const secondPage = snapshot();
		button.focus();
		dispatchKeydown(button, { key: ' ', keyCode: 32 });
		assert.deepStrictEqual({ initial, secondPage, lastPage: snapshot() }, {
			initial: {
				titles: Array.from({ length: 10 }, (_, index) => `History ${index}`),
				showMore: true, label: 'Show more run history, 23 remaining', focused: undefined,
			},
			secondPage: {
				titles: Array.from({ length: 30 }, (_, index) => `History ${index}`),
				showMore: true, label: 'Show more run history, 3 remaining', focused: 'History 10',
			},
			lastPage: {
				titles: Array.from({ length: 33 }, (_, index) => `History ${index}`),
				showMore: false, label: 'Show more run history, 0 remaining', focused: 'History 30',
			},
		});
	});

	test('history keeps older active sessions visible and reveals twenty hidden entries around them', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 42);
		const activeStatus = observableValue('historyStatus', SessionStatus.InProgress);
		for (let index = 10; index < 20; index++) {
			sessionsManagementService.addSession(history[index].sessionResource!, `History ${index}`, activeStatus);
		}
		automationService.setRuns(history);
		const rows = () => widget.element.querySelectorAll('.automations-run-session-list .monaco-list-row').length;
		const running = rows();
		activeStatus.set(SessionStatus.NeedsInput, undefined);
		const needsInput = rows();
		activeStatus.set(SessionStatus.Completed, undefined);
		const collapsedAfterCompletion = rows();
		activeStatus.set(SessionStatus.NeedsInput, undefined);
		widget.element.querySelector<HTMLElement>('.automations-history-show-more')!.click();
		const expanded = rows();
		activeStatus.set(SessionStatus.Completed, undefined);
		const completed = rows();
		assert.deepStrictEqual({ running, needsInput, collapsedAfterCompletion, expanded, completed }, {
			running: 20, needsInput: 20, collapsedAfterCompletion: 10, expanded: 40, completed: 40,
		});
	});

	test('automation history surfaces older local and cloud prompts before recent completed runs', (): void => {
		const { automationService, sessionsManagementService, widget } = setup();
		automationService.setAutomations([automation()]);
		const history: IAutomationRun[] = createHistoryRuns(sessionsManagementService, 12);
		const localStatus: ISettableObservable<SessionStatus> = observableValue('localAutomationStatus', SessionStatus.NeedsInput);
		sessionsManagementService.addSession(history[11].sessionResource!, 'History 11', localStatus);
		const cloud: IAutomationRun = run({
			id: 'cloud-prompt', status: 'running', needsInput: true, sessionResource: undefined,
			startedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
			externalResource: URI.parse('https://github.com/owner/repo/tasks/cloud-prompt'),
		});
		automationService.setRuns([...history, cloud]);
		const snapshot = (): { heading: string | null | undefined; titles: (string | null)[] } => {
			const group: Element | null = widget.element.querySelector('.automations-history-group');
			return {
				heading: group?.querySelector('.automations-history-group-header')?.textContent,
				titles: Array.from(group?.querySelectorAll('.session-item') ?? [], (row: Element): string | null =>
					row.querySelector('.monaco-highlighted-label, .session-title')?.textContent ?? null),
			};
		};
		const waiting: ReturnType<typeof snapshot> = snapshot();
		localStatus.set(SessionStatus.Completed, undefined);
		const cloudOnly: ReturnType<typeof snapshot> = snapshot();
		automationService.setRuns([...history, { ...cloud, status: 'completed', needsInput: false }]);
		assert.deepStrictEqual({ waiting, cloudOnly, afterCompletion: snapshot().heading }, {
			waiting: { heading: 'Needs Attention', titles: ['History 11', 'Daily review'] },
			cloudOnly: { heading: 'Needs Attention', titles: ['Daily review'] },
			afterCompletion: 'Today',
		});
	});

	test('automation history leaves Needs Attention when local progress supersedes a stale cloud prompt', (): void => {
		const { automationService, widget, chatModels } = setup();
		automationService.setAutomations([automation()]);
		const needsInput: ISettableObservable<{ title: string } | undefined> = observableValue<{ title: string } | undefined>('cloudApproval', { title: 'Approval needed' });
		const running: ISettableObservable<boolean> = observableValue('cloudRunning', false);
		chatModels.set([upcastPartial<IChatModel>({
			sessionResource: SESSION_RESOURCE, requestInProgress: running, requestNeedsInput: needsInput,
			lastRequestObs: constObservable(upcastPartial<IChatRequestModel>({ timestamp: Date.now() })),
			onDidChange: Event.None, getRequests: () => [],
		})], undefined);
		automationService.setRuns([run({
			status: 'running', needsInput: true, externalResource: URI.parse('https://github.com/owner/repo/tasks/resuming'),
		})]);
		const heading = (): string | null | undefined => widget.element.querySelector('.automations-history-group-header')?.textContent;
		const waiting: ReturnType<typeof heading> = heading();
		needsInput.set(undefined, undefined);
		running.set(true, undefined);
		assert.deepStrictEqual({
			waiting, resumed: heading(), inProgress: !!widget.element.querySelector('.session-item.in-progress'),
		}, { waiting: 'Needs Attention', resumed: 'Today', inProgress: true });
	});

	test('automation prompt regrouping preserves keyboard focus on an existing external run', (): void => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation()]);
		const cloud: IAutomationRun = run({
			id: 'cloud-focus', status: 'running', sessionResource: undefined,
			startedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
			externalResource: URI.parse('https://github.com/owner/repo/tasks/cloud-focus'),
		});
		automationService.setRuns([run(), cloud]);
		const row: HTMLElement = widget.element.querySelector<HTMLElement>('.automations-temporary-run')!;
		const action: HTMLElement = row.querySelector<HTMLElement>('[aria-label="Open on GitHub"]')!;
		const dateHeading: string | null | undefined = row.closest('.automations-history-group')?.querySelector('.automations-history-group-header')?.textContent;
		action.focus();
		for (let turn: number = 0; turn < 100; turn++) {
			const needsInput: boolean = turn % 2 === 0;
			automationService.setRuns([run(), { ...cloud, needsInput }]);
			assert.deepStrictEqual({
				heading: row.closest('.automations-history-group')?.querySelector('.automations-history-group-header')?.textContent,
				focused: document.activeElement === action,
			}, { heading: needsInput ? 'Needs Attention' : dateHeading, focused: true });
		}
		automationService.setRuns([run(), { ...cloud, needsInput: false, status: 'completed' }]);
		assert.deepStrictEqual({
			heading: row.closest('.automations-history-group')?.querySelector('.automations-history-group-header')?.textContent,
			focused: row.contains(document.activeElement),
		}, { heading: dateHeading, focused: true });
	});

	test('history pagination preserves bulk mark-read and resets for a new view', async () => {
		const { automationService, sessionsManagementService, widget, instantiationService } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 20);
		automationService.setRuns([...history, run({ startedAt: new Date(Date.now() - 21 * 86_400_000).toISOString() })]);
		const hiddenUnread = {
			rows: widget.element.querySelectorAll('.automations-run-session-list .monaco-list-row').length,
			markAllRead: isMarkAllReadVisible(widget),
		};
		widget.element.querySelector<HTMLElement>('.automations-mark-all-read')!.click();
		await sessionsManagementService.markAllReadCompleted.p;
		await timeout(0);
		widget.element.querySelector<HTMLElement>('.automations-history-show-more')!.click();
		const expanded = widget.element.querySelectorAll('.automations-run-session-list .monaco-list-row').length;
		widget.dispose();
		widget.element.remove();
		const reopened = disposables.add(instantiationService.createInstance(AutomationsCardsWidget));
		assert.deepStrictEqual({
			hiddenUnread, expanded,
			markedRead: sessionsManagementService.isRead.get(),
			markedCount: sessionsManagementService.markAllReadSessionCount,
			reopened: reopened.element.querySelectorAll('.automations-run-session-list .monaco-list-row').length,
		}, { hiddenUnread: { rows: 10, markAllRead: true }, expanded: 21, markedRead: true, markedCount: 1, reopened: 10 });
	});

	test('history pagination reveals external rows and preserves focus during catalogue updates', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 10);
		const external = run({
			id: 'external', sessionResource: undefined, startedAt: new Date(Date.now() - 11 * 86_400_000).toISOString(),
			externalResource: URI.parse('https://github.com/owner/repo/tasks/history'),
		});
		automationService.setRuns([...history, external]);
		const externalRows = () => widget.element.querySelectorAll('.automations-temporary-run').length;
		const initial = externalRows();
		widget.element.querySelector<HTMLElement>('.automations-history-show-more')!.click();
		const expanded = { rows: externalRows(), focused: widget.element.querySelector('.automations-temporary-run')?.contains(document.activeElement) };
		const focusedAction = document.activeElement;
		automationService.setRuns([{ ...external, id: 'newest', startedAt: new Date().toISOString() }, ...history, external]);
		assert.deepStrictEqual({
			initial, expanded,
			afterUpdate: { rows: externalRows(), focusPreserved: document.activeElement === focusedAction },
		}, { initial: 0, expanded: { rows: 1, focused: true }, afterUpdate: { rows: 2, focusPreserved: true } });
	});

	test('history pagination reveals newly shown rows above older active runs', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 41);
		for (let index = 31; index < history.length; index++) {
			sessionsManagementService.addSession(history[index].sessionResource!, `History ${index}`, constObservable(SessionStatus.InProgress));
		}
		const scroller = document.createElement('div');
		scroller.style.cssText = 'height: 300px; width: 640px; overflow: auto;';
		document.body.appendChild(scroller);
		scroller.appendChild(widget.element);
		disposables.add(toDisposable(() => scroller.remove()));
		widget.layout(600, 300);
		automationService.setRuns(history);
		const button = widget.element.querySelector<HTMLElement>('.automations-history-show-more')!;
		button.focus();
		scroller.scrollTop = scroller.scrollHeight;
		const before = scroller.scrollTop;
		button.click();
		const focusedRow = widget.element.querySelector<HTMLElement>('.monaco-list-row.focused')!;
		const rowBounds = focusedRow.getBoundingClientRect();
		const viewport = scroller.getBoundingClientRect();
		// Scroll offsets snap to device pixels, so a revealed row can sit a fraction of a pixel past the edge on HiDPI screens.
		const slack = 1 / getWindow(scroller).devicePixelRatio;
		assert.deepStrictEqual({
			title: focusedRow.querySelector('.monaco-highlighted-label')?.textContent,
			scrolledUp: scroller.scrollTop < before,
			visible: rowBounds.top >= viewport.top - slack && rowBounds.bottom <= viewport.bottom + slack,
		}, { title: 'History 10', scrolledUp: true, visible: true });
	});

	test('history pagination waits for mark-all-read without deferring focus', async () => {
		const { automationService, sessionsManagementService, widget } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 20);
		automationService.setRuns([run(), ...history]);
		const pending = new DeferredPromise<void>();
		const markRead = stub(sessionsManagementService, 'markAllRead').callsFake(() => pending.p);
		disposables.add(toDisposable(() => markRead.restore()));
		const button = widget.element.querySelector<HTMLElement>('.automations-history-show-more')!;
		widget.element.querySelector<HTMLElement>('.automations-mark-all-read')!.click();
		const disabled = button.getAttribute('aria-disabled');
		button.click();
		widget.focus();
		await pending.complete();
		await timeout(0);
		assert.deepStrictEqual({
			disabled,
			enabledAfter: button.getAttribute('aria-disabled'),
			rows: widget.element.querySelectorAll('.automations-run-session-list .monaco-list-row').length,
			focusPreserved: document.activeElement === widget.element,
		}, { disabled: 'true', enabledAfter: 'false', rows: 10, focusPreserved: true });
	});

	test('history pagination keeps hydrated cloud sessions visible while the provider is active', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 11);
		const providerStatus = observableValue('providerStatus', SessionStatus.Completed);
		sessionsManagementService.addSession(history[10].sessionResource!, 'Active cloud conversation', providerStatus);
		history[10] = { ...history[10], externalResource: URI.parse('https://github.com/owner/repo/tasks/history') };
		automationService.setRuns(history);
		const titles = () => [...widget.element.querySelectorAll('.automations-run-session-list .monaco-highlighted-label')].map(label => label.textContent);
		const initial = titles();
		providerStatus.set(SessionStatus.InProgress, undefined);
		const running = titles();
		providerStatus.set(SessionStatus.NeedsInput, undefined);
		const needsInput = titles();
		providerStatus.set(SessionStatus.Completed, undefined);
		const recent = Array.from({ length: 10 }, (_, index) => `History ${index}`);
		assert.deepStrictEqual({ initial, running, needsInput, completed: titles() }, {
			initial: recent, running: [...recent, 'History 10'], needsInput: [...recent, 'History 10'], completed: recent,
		});
	});

	test('history pagination preserves toolbar focus across the page boundary', async () => {
		const { automationService, sessionsManagementService, widget } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 11).map(run => ({ ...run, startedAt: new Date().toISOString() }));
		automationService.setRuns(history);
		await waitForSessionActions();
		const rows = widget.element.querySelectorAll<HTMLElement>('.automations-run-session-list .monaco-list-row');
		widget.element.querySelector<HTMLElement>('.automations-run-session-list .monaco-list')!.focus();
		rows[0].click();
		rows[9].classList.add('hovered');
		const action = rows[9].querySelector<HTMLElement>('.action-label')!;
		action.focus();
		const toolbarFocused = document.activeElement === action;
		automationService.setRuns([history[10], ...history.slice(0, 10)]);
		const focusedList = document.activeElement?.closest('.automations-run-session-list');
		const focusedRow = document.activeElement?.closest('.monaco-list-row') ?? focusedList?.querySelector('.monaco-list-row.focused');
		assert.deepStrictEqual({
			toolbarFocused,
			rows: widget.element.querySelectorAll('.automations-run-session-list .monaco-list-row').length,
			focusedTitle: focusedRow?.querySelector('.monaco-highlighted-label')?.textContent,
		}, { toolbarFocused: true, rows: 11, focusedTitle: 'History 9' });
	});

	test('history pagination restores the focused session when an active cloud row splits its list', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		const history = createHistoryRuns(automationService, sessionsManagementService, 12).map(run => ({ ...run, startedAt: new Date().toISOString() }));
		sessionsManagementService.addSession(history[11].sessionResource!, 'Older active session', constObservable(SessionStatus.InProgress));
		const cloud = { ...history[10], sessionResource: undefined, externalResource: URI.parse('https://github.com/owner/repo/tasks/history') };
		automationService.setRuns([...history.slice(0, 10), cloud, history[11]]);
		const olderRow = [...widget.element.querySelectorAll<HTMLElement>('.monaco-list-row')].find(row => row.querySelector('.monaco-highlighted-label')?.textContent === 'History 11')!;
		const originalList = olderRow.closest('.automations-run-session-list')!;
		originalList.querySelector<HTMLElement>('.monaco-list')!.focus();
		olderRow.click();
		const originalFocus = originalList.querySelector('.monaco-list-row.focused .monaco-highlighted-label')?.textContent;
		automationService.setRuns([...history.slice(0, 10), { ...cloud, status: 'running' }, history[11]]);
		const focusedList = document.activeElement?.closest('.automations-run-session-list');
		assert.deepStrictEqual({
			originalFocus,
			originalListConnected: originalList.isConnected,
			movedToNewList: !!focusedList && focusedList !== originalList,
			focusedTitle: focusedList?.querySelector('.monaco-list-row.focused .monaco-highlighted-label')?.textContent,
		}, { originalFocus: 'History 11', originalListConnected: true, movedToNewList: true, focusedTitle: 'History 11' });
	});

	test('mixed history interleaves cloud rows and contiguous native lists and merges lists after removal', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation(), automation({ id: 'cloud', name: 'Cloud review' }), automation({ id: 'second', name: 'Second daily review' })]);
		const local = run();
		const cloud = run({
			id: 'cloud-run', automationId: 'cloud', sessionResource: undefined,
			externalResource: URI.parse('https://github.com/owner/private/tasks/cloud'),
		});
		const olderLocal = run({ id: 'older-local', automationId: 'second', sessionResource: SECOND_SESSION_RESOURCE });
		const oldestCloud = { ...cloud, id: 'oldest-cloud' };
		const titles = () => [...widget.element.querySelectorAll('.automations-history-group-runs .session-item')].map(row =>
			row.querySelector('.monaco-highlighted-label')?.textContent ?? row.querySelector('.session-title')?.textContent);
		automationService.setRuns([local, cloud, olderLocal, oldestCloud]);
		const before = { titles: titles(), lists: widget.element.querySelectorAll('.automations-run-session-list').length };
		const firstList = widget.element.querySelector('.automations-run-session-list');
		automationService.setRuns([local, olderLocal, oldestCloud]);
		assert.deepStrictEqual({
			before, titles: titles(), lists: widget.element.querySelectorAll('.automations-run-session-list').length,
			firstListPreserved: widget.element.querySelector('.automations-run-session-list') === firstList,
		}, {
			before: { titles: ['Daily review', 'Cloud review', 'Second daily review', 'Cloud review'], lists: 2 },
			titles: ['Daily review', 'Second daily review', 'Cloud review'], lists: 1, firstListPreserved: true,
		});
	});

	test('runs that continue one session show it once without keeping the card starting', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation(), automation({ id: 'second', name: 'Second daily review' })]);
		automationService.setRuns([run({ id: 'newest' }), run({ id: 'older' }), run({ id: 'other', automationId: 'second', sessionResource: SECOND_SESSION_RESOURCE })]);
		assert.deepStrictEqual({
			titles: [...widget.element.querySelectorAll('.automations-history-group-runs .session-item .monaco-highlighted-label')].map(label => label.textContent),
			card: widget.element.querySelector('.automations-card')?.getAttribute('aria-label')?.includes('Running'),
		}, { titles: ['Daily review', 'Second daily review'], card: false });
	});

	test('focus follows a shared session when a newer run moves it to another date group', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation()]);
		const older = run({ id: 'older', startedAt: new Date(Date.now() - 86_400_000).toISOString() });
		automationService.setRuns([older]);
		const list = widget.element.querySelector<HTMLElement>('.automations-run-session-list .monaco-list')!;
		list.focus();
		list.querySelector<HTMLElement>('.monaco-list-row')!.click();
		const before = document.activeElement?.closest('.automations-history-group')?.querySelector('.automations-history-group-header')?.textContent;
		automationService.setRuns([run({ id: 'newer' }), older]);
		const after = document.activeElement?.closest('.automations-history-group');
		assert.deepStrictEqual({
			before,
			after: after?.querySelector('.automations-history-group-header')?.textContent,
			row: after?.querySelector('.monaco-list-row.focused .monaco-highlighted-label')?.textContent,
		}, { before: 'Yesterday', after: 'Today', row: 'Daily review' });
	});

	test('waits for the committed session catalog before showing local history', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		automationService.setAutomations([automation()]);
		sessionsManagementService.setFirstSessionCataloged(false);
		const pendingRun = run({ status: 'pending', sessionResource: undefined });
		automationService.setRuns([pendingRun]);

		automationService.setRuns([{ ...pendingRun, status: 'completed', sessionResource: SESSION_RESOURCE }]);
		const beforeCatalogCommit = {
			temporaryRows: widget.element.querySelectorAll('.automations-temporary-run').length,
			sessionRows: widget.element.querySelectorAll('.automations-run-session-list .session-item').length,
		};
		let transition: { cardLabel: string | null | undefined; sessionRows: number } | undefined;
		sessionsManagementService.onGetSessions = () => transition ??= {
			cardLabel: widget.element.querySelector('.automations-card')?.getAttribute('aria-label'),
			sessionRows: widget.element.querySelectorAll('.automations-run-session-list .session-item').length,
		};
		sessionsManagementService.setFirstSessionCataloged(true);

		assert.deepStrictEqual({
			beforeCatalogCommit,
			transition,
			temporaryRowsAfterCommit: widget.element.querySelectorAll('.automations-temporary-run').length,
			sessionRowsAfterCommit: widget.element.querySelectorAll('.automations-run-session-list .session-item').length,
		}, {
			beforeCatalogCommit: {
				temporaryRows: 0,
				sessionRows: 0,
			},
			transition: {
				cardLabel: 'Daily review — Running',
				sessionRows: 0,
			},
			temporaryRowsAfterCommit: 0,
			sessionRowsAfterCommit: 1,
		});
	});

	test('removes a temporary row when the run fails before session creation', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation()]);
		const pendingRun = run({ status: 'pending', sessionResource: undefined });
		automationService.setRuns([pendingRun]);

		automationService.setRuns([{ ...pendingRun, status: 'failed', errorMessage: 'failed before session creation' }]);

		assert.deepStrictEqual({
			temporaryRows: widget.element.querySelectorAll('.automations-temporary-run').length,
			historyVisible: widget.element.querySelector<HTMLElement>('.automations-history')?.style.display !== 'none',
		}, {
			temporaryRows: 0,
			historyVisible: false,
		});
	});

	test('automation updates preserve card identity and focus', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation()]);
		const card = widget.element.querySelector('.automations-card');
		const editButton = widget.element.querySelector<HTMLButtonElement>('.automations-card-main');
		editButton?.focus();

		automationService.setAutomations([automation({ prompt: 'Updated prompt' })]);

		assert.deepStrictEqual({
			sameCard: widget.element.querySelector('.automations-card') === card,
			focusPreserved: document.activeElement === editButton,
			prompt: widget.element.querySelector('.automations-card-prompt')?.textContent,
		}, {
			sameCard: true,
			focusPreserved: true,
			prompt: 'Updated prompt',
		});
	});

	test('card metadata shows the end date without recreating the card', () => {
		const storage = disposables.add(new InMemoryStorageService());
		setShowDisabledAutomations(storage, true);
		const { automationService, widget } = setup('archive', NullHoverService, undefined, storage);
		const dateCondition = { kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T15:00:00Z' };
		const endDate = new Date(dateCondition.date);
		const formattedDate = endDate.toLocaleString(undefined, {
			year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
		});
		const formattedLabelDate = endDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
		const formattedTime = endDate.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
		const states: Partial<IAutomationDescriptor>[] = [
			{ disableConditions: [dateCondition] },
			{ disableConditions: [dateCondition], enabled: false },
			{ disableConditions: [dateCondition] },
			{ disableConditions: [] },
			{},
		];
		automationService.setAutomations([automation(states[0])]);
		const card = widget.element.querySelector('.automations-card');
		const editButton = widget.element.querySelector<HTMLButtonElement>('.automations-card-main')!;
		editButton.focus();
		const metadata = states.map(state => {
			automationService.setAutomations([automation(state)]);
			return {
				schedule: widget.element.querySelector('.automations-card-schedule')?.textContent,
				folder: widget.element.querySelector('.automations-card-folder')?.textContent,
				description: editButton.getAttribute('aria-description'),
				sameCard: widget.element.querySelector('.automations-card') === card,
				focusPreserved: document.activeElement === editButton,
			};
		});
		assert.deepStrictEqual(metadata, [
			{ schedule: `Hourly until ${formattedLabelDate} ${formattedTime}`, description: `Stops scheduling at ${formattedDate}.` },
			{ schedule: 'Disabled', description: null },
			{ schedule: `Hourly until ${formattedLabelDate} ${formattedTime}`, description: `Stops scheduling at ${formattedDate}.` },
			{ schedule: 'Hourly', description: null },
			{ schedule: 'Hourly', description: null },
		].map(expected => ({ folder: 'workspace', sameCard: true, focusPreserved: true, ...expected })));
	});

	test('end date labels use today, tomorrow and short future dates', () => {
		const clock = useFakeTimersWithRealAnimationFrames();
		clock.setSystemTime(new Date(2026, 10, 11, 12));
		const { automationService, widget } = setup();
		const dates = [
			new Date(2026, 10, 11, 17, 50),
			new Date(2026, 10, 12, 17, 50),
			new Date(2026, 10, 13, 21, 30),
		];
		const labels = dates.map(date => {
			automationService.setAutomations([automation({
				disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: date.toISOString() }],
			})]);
			return widget.element.querySelector('.automations-card-schedule')?.textContent;
		});
		assert.deepStrictEqual(labels, [
			`Hourly until today at ${dates[0].toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`,
			`Hourly until tomorrow at ${dates[1].toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`,
			`Hourly until ${dates[2].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${dates[2].toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`,
		]);
	});

	test('end date label refreshes on a local day transition without recreating the card', () => {
		const clock = useFakeTimersWithRealAnimationFrames();
		clock.setSystemTime(new Date(2026, 10, 11, 23, 59));
		const { automationService, widget } = setup();
		const endDate = new Date(2026, 10, 12, 21, 30);
		automationService.setAutomations([automation({
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: endDate.toISOString() }],
		})]);
		const card = widget.element.querySelector('.automations-card');
		const before = widget.element.querySelector('.automations-card-schedule')?.textContent;
		clock.tick(2 * 60 * 1000);
		assert.deepStrictEqual({
			before,
			after: widget.element.querySelector('.automations-card-schedule')?.textContent,
			sameCard: widget.element.querySelector('.automations-card') === card,
		}, {
			before: `Hourly until tomorrow at ${endDate.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`,
			after: `Hourly until today at ${endDate.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`,
			sameCard: true,
		});
	});

	test('end date hovers update only with conditions and dispose on clearing or removal', () => {
		const hovers: { content: string; disposed: boolean }[] = [];
		const hoverService: IHoverService = {
			...NullHoverService,
			setupManagedHover: (delegate, target, content) => {
				if (!target.classList.contains('automations-card-schedule') || typeof content !== 'string' || !content.startsWith('Stops scheduling at')) {
					return NullHoverService.setupManagedHover(delegate, target, content);
				}
				const entry = { content, disposed: false };
				hovers.push(entry);
				return {
					...NullHoverService.setupManagedHover(delegate, target, content),
					dispose: () => { entry.disposed = true; },
				};
			},
		};
		const { automationService } = setup('archive', hoverService);
		const limited = automation({ disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }] });
		automationService.setAutomations([limited]);
		automationService.setAutomations([{ ...limited, prompt: 'An unrelated edit' }]);
		automationService.setAutomations([{ ...limited, disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: '2099-01-02T00:00:00Z' }] }]);
		automationService.setAutomations([automation()]);
		automationService.setAutomations([limited]);
		automationService.setAutomations([]);

		assert.deepStrictEqual(hovers, ['2099-01-01T00:00:00Z', '2099-01-02T00:00:00Z', '2099-01-01T00:00:00Z'].map(date => ({
			content: `Stops scheduling at ${new Date(date).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`,
			disposed: true,
		})));
	});

	test('an end date joins the schedule text without adding a metadata item or icon', () => {
		const { automationService, widget } = setup();
		const dateCondition = { kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T15:00:00Z' };
		const states = [[], [dateCondition], []];
		const layouts = states.map(disableConditions => {
			automationService.setAutomations([automation({ disableConditions })]);
			const main = widget.element.querySelector<HTMLElement>('.automations-card-main')!;
			const meta = main.querySelector<HTMLElement>('.automations-card-meta')!;
			const schedule = meta.querySelector<HTMLElement>('.automations-card-schedule')!;
			const promptElement = main.querySelector<HTMLElement>('.automations-card-prompt')!;
			return {
				schedule: schedule.textContent,
				metaItems: Array.from(meta.children, element => element.classList[1]),
				icons: Array.from(schedule.querySelectorAll('.codicon'), icon => icon.className),
				promptLines: getWindow(promptElement).getComputedStyle(promptElement).webkitLineClamp,
			};
		});
		assert.deepStrictEqual(layouts, [false, true, false].map(hasLimit => ({
			schedule: hasLimit ? `Hourly until ${new Date(dateCondition.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${new Date(dateCondition.date).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : 'Hourly',
			metaItems: ['automations-card-schedule', 'automations-card-folder'],
			icons: ['codicon codicon-clockface'],
			promptLines: '2',
		})));
	});

	test('a combined schedule and end date leaves room for the workspace label on a narrow card', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation({ disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: '2099-01-01T15:00:00Z' }] })]);
		widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!.style.width = '220px';
		const width = (selector: string) => widget.element.querySelector(`${selector} .automations-card-meta-label`)!.getBoundingClientRect().width;
		assert.deepStrictEqual({ folder: width('.automations-card-folder') > 0, schedule: width('.automations-card-schedule') > 0 }, { folder: true, schedule: true });
	});

	test('host disablement hides saved limits and re-enabling restores them without changing the definition', () => {
		const storage = disposables.add(new InMemoryStorageService());
		setShowDisabledAutomations(storage, true);
		const { automationService, widget } = setup('archive', NullHoverService, undefined, storage);
		const capped = automation({
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
		});
		const dated = automation({
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: '2000-01-01T00:00:00Z' }],
		});
		for (const item of [capped, dated]) {
			automationService.setAutomations([item]);
			const card = widget.element.querySelector('.automations-card');
			const main = widget.element.querySelector<HTMLButtonElement>('.automations-card-main')!;
			main.focus();
			const states = [true, false, true].map(enabled => {
				const updated = { ...item, enabled };
				automationService.setAutomations([updated]);
				const schedule = main.querySelector<HTMLElement>('.automations-card-schedule')!;
				const prompt = main.querySelector<HTMLElement>('.automations-card-prompt')!;
				return {
					scheduleHasEndDate: schedule.textContent?.includes('until') === true,
					hasDescription: main.hasAttribute('aria-description'),
					promptLines: getWindow(prompt).getComputedStyle(prompt).webkitLineClamp,
					savedConditions: automationService.getAutomation(item.id)?.disableConditions,
					sameCard: widget.element.querySelector('.automations-card') === card,
					focusPreserved: document.activeElement === main,
				};
			});
			assert.deepStrictEqual(states, [true, false, true].map(enabled => ({
				scheduleHasEndDate: enabled,
				hasDescription: enabled,
				promptLines: '2',
				savedConditions: item.disableConditions,
				sameCard: true,
				focusPreserved: true,
			})));
		}
	});

	test('changing a focused Run now card to any event trigger moves focus to More Actions', () => {
		const eventTriggers: readonly NonNullable<IAutomationDescriptor['cloudTrigger']>['triggers'][] = [
			{ issues: { types: ['opened'] } },
			{ pull_request_future: { types: ['future'] } },
		];
		for (const triggers of eventTriggers) {
			const { automationService, widget } = setup();
			automationService.setAutomations([automation()]);
			const runButton = widget.element.querySelector<HTMLElement>('.automations-card-run-button')!;
			const moreActions = widget.element.querySelector<HTMLElement>('.automations-card-more-actions-button')!;
			runButton.focus();

			automationService.setAutomations([automation({
				schedule: { ...hourly(), interval: 'custom', timeZone: 'UTC' },
				cloudTrigger: { triggers },
			})]);

			assert.deepStrictEqual({
				runDisplay: runButton.style.display,
				focusMoved: document.activeElement === moreActions,
			}, { runDisplay: 'none', focusMoved: true });
		}
	});

	test('persistent history groups survive updates and dispose on removal', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation()]);

		// Create a run in "today" bucket
		const todayRun = run({ id: 'run-today', startedAt: new Date().toISOString() });
		automationService.setRuns([todayRun]);

		const todayGroup = widget.element.querySelector('.automations-history-group');
		const todayList = todayGroup?.querySelector('.automations-run-session-list');
		assert.ok(todayGroup, 'today group should exist');
		assert.ok(todayList, 'today group should have a session list');

		// Add a second run in same bucket — group identity should be preserved
		const todayRun2 = run({ id: 'run-today-2', startedAt: new Date().toISOString(), sessionResource: SECOND_SESSION_RESOURCE });
		automationService.setRuns([todayRun, todayRun2]);

		const todayGroupAfter = widget.element.querySelector('.automations-history-group');
		assert.deepStrictEqual({
			groupReused: todayGroupAfter === todayGroup,
			listReused: todayGroupAfter?.querySelector('.automations-run-session-list') === todayList,
			rowCount: todayGroupAfter?.querySelectorAll('.session-item').length,
		}, {
			groupReused: true,
			listReused: true,
			rowCount: 2,
		});

		// Remove all runs — group should be disposed and removed from DOM
		automationService.setRuns([]);
		const remainingGroups = widget.element.querySelectorAll('.automations-history-group');
		assert.strictEqual(remainingGroups.length, 0, 'groups should be removed when empty');
	});

	test('run feedback survives acknowledgement and refresh until the new run session appears', async () => {
		const clock = useFakeTimersWithRealAnimationFrames();
		const { automationService, runner, widget } = setup();
		automationService.setAutomations([automation()]);
		const previousRun = run({ status: 'failed', sessionResource: undefined });
		automationService.setRuns([previousRun]);
		const dispatched = new DeferredPromise<IAutomationRunDispatch>();
		runner.whenDispatched = dispatched.p;
		const runButton = widget.element.querySelector<HTMLElement>('.automations-card-run-button')!;
		const icon = widget.element.querySelector<HTMLElement>('.automations-card-name .codicon-modifier-spin')!;
		const title = widget.element.querySelector<HTMLElement>('.automations-card-name-text')!;
		widget.layout(800, 600);
		const titleLeft = title.getBoundingClientRect().left;
		const state = () => ({
			disabled: runButton.getAttribute('aria-disabled'),
			label: runButton.getAttribute('aria-label'),
			spinner: icon.style.display !== 'none',
			prompt: widget.element.querySelector('.automations-card-prompt')!.textContent,
		});
		runButton.click();
		const starting = state();
		assert.deepStrictEqual({
			titleHasWidth: title.getBoundingClientRect().width > 0,
			titleLeft: title.getBoundingClientRect().left,
			spinnerOnRight: icon.getBoundingClientRect().left >= title.getBoundingClientRect().right,
		}, { titleHasWidth: true, titleLeft, spinnerOnRight: true });
		await dispatched.complete({ kind: 'accepted' });
		await clock.tickAsync(10_000);
		automationService.setAutomations([automation({ prompt: 'Updated prompt' })]);
		automationService.setRuns([previousRun, run({ id: 'unrelated', automationId: 'other', sessionResource: undefined })]);
		runButton.click();
		const accepted = state();
		automationService.setRuns([previousRun, run({ id: 'new-run', status: 'pending', sessionResource: undefined })]);
		const pending = state();
		automationService.setRuns([previousRun, run({ id: 'new-run', status: 'running', sessionResource: SESSION_RESOURCE })]);
		assert.deepStrictEqual({ starting, accepted, pending, restored: state(), cardLabel: widget.element.querySelector('.automations-card')?.getAttribute('aria-label'), requests: runner.runCalls }, {
			starting: { disabled: 'true', label: 'Running', spinner: true, prompt: 'Starting run...' },
			accepted: { disabled: 'true', label: 'Running', spinner: true, prompt: 'Starting run...' },
			pending: { disabled: 'true', label: 'Running', spinner: true, prompt: 'Starting run...' },
			restored: { disabled: 'false', label: 'Run now', spinner: false, prompt: 'Updated prompt' },
			cardLabel: 'Daily review — Hourly',
			requests: 1,
		});
		widget.dispose();
	});

	for (const name of ['Review', 'Review all new changes across the repository before the next release']) {
		test(`run spinner sits immediately after title text: ${name}`, async () => {
			const { automationService, runner, widget } = setup();
			automationService.setAutomations([automation({ name })]);
			runner.whenDispatched = Promise.resolve({ kind: 'accepted' });
			widget.layout(520, 600);
			widget.element.querySelector<HTMLElement>('.automations-card-wrapper')!.style.width = '300px';
			const title = widget.element.querySelector<HTMLElement>('.automations-card-name-text')!;
			const row = title.parentElement!;
			const icon = row.querySelector<HTMLElement>('.codicon-loading')!;
			// Icon glyph rules are generated at runtime and absent in unit tests; emulate the 16px glyph.
			icon.style.width = '16px';
			const initialLeft = title.getBoundingClientRect().left;
			widget.element.querySelector<HTMLElement>('.automations-card-run-button')!.click();
			const titleBounds = title.getBoundingClientRect();
			const iconBounds = icon.getBoundingClientRect();
			const textRange = document.createRange();
			textRange.selectNodeContents(title);
			const visibleTextRight = Math.min(textRange.getBoundingClientRect().right, titleBounds.right);
			const gap = parseFloat(getWindow(row).getComputedStyle(row).gap);
			assert.deepStrictEqual({
				titleStationary: titleBounds.left === initialLeft,
				spinnerFollowsText: Math.abs(iconBounds.left - visibleTextRight - gap) < 1,
				spinnerHasWidth: iconBounds.width > 0,
				spinnerFitsRow: iconBounds.right <= row.getBoundingClientRect().right,
				ellipsis: getWindow(title).getComputedStyle(title).textOverflow,
				truncated: title.scrollWidth > title.clientWidth,
			}, { titleStationary: true, spinnerFollowsText: true, spinnerHasWidth: true, spinnerFitsRow: true, ellipsis: 'ellipsis', truncated: name !== 'Review' });
			await timeout(0);
		});
	}

	test('pending feedback survives an unavailable catalogue while the card can still run', async () => {
		const { automationService, runner, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setCatalogueState('unavailable');
		const dispatched = new DeferredPromise<IAutomationRunDispatch>();
		runner.whenDispatched = dispatched.p;
		const card = widget.element.querySelector<HTMLElement>('.automations-card')!;
		const readState = () => ({
			prompt: card.querySelector('.automations-card-prompt')!.textContent,
			spinner: card.querySelector<HTMLElement>('.codicon-loading')!.style.display !== 'none',
			disabled: card.querySelector('.automations-card-run-button')!.getAttribute('aria-disabled'),
		});
		card.querySelector<HTMLElement>('.automations-card-run-button')!.click();
		const starting = readState();
		await dispatched.complete({ kind: 'accepted' });
		await timeout(0);
		const accepted = readState();
		automationService.setRuns([run({ sessionResource: undefined, status: 'pending' })]);
		const discovered = readState();
		automationService.setRuns([run({ sessionResource: undefined, status: 'failed' })]);
		assert.deepStrictEqual({ starting, accepted, discovered, failed: readState() }, {
			starting: { prompt: 'Starting run...', spinner: true, disabled: 'true' },
			accepted: { prompt: 'Starting run...', spinner: true, disabled: 'true' },
			discovered: { prompt: 'Starting run...', spinner: true, disabled: 'true' },
			failed: { prompt: automation().prompt, spinner: false, disabled: 'false' },
		});
	});

	test('failed dispatch clears run feedback immediately', async () => {
		const { automationService, runner, widget } = setup();
		automationService.setAutomations([automation()]);
		const dispatched = new DeferredPromise<IAutomationRunDispatch>();
		runner.whenDispatched = dispatched.p;
		widget.element.querySelector<HTMLElement>('.automations-card-run-button')!.click();
		await dispatched.complete({ kind: 'notStarted', reason: 'error' });
		await timeout(0);
		assert.deepStrictEqual({
			disabled: widget.element.querySelector('.automations-card-run-button')!.getAttribute('aria-disabled'),
			spinner: widget.element.querySelector<HTMLElement>('.automations-card-name .codicon-modifier-spin')!.style.display,
			prompt: widget.element.querySelector('.automations-card-prompt')!.textContent,
		}, { disabled: 'false', spinner: 'none', prompt: automation().prompt });
	});

	test('focus targets the view without selecting an automation card', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation()]);

		widget.focus();

		assert.deepStrictEqual({
			activeElement: document.activeElement,
			cardFocused: widget.element.querySelector('.automations-card-main') === document.activeElement,
		}, {
			activeElement: widget.element,
			cardFocused: false,
		});
	});

	test('uses the shared list interaction contract for custom controls', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation()]);

		assert.deepStrictEqual({
			ownershipHeading: widget.element.querySelector('.automations-ownership-heading')?.className,
			card: widget.element.querySelector('.automations-card')?.className,
			templateSummary: widget.element.querySelector('.automations-template-section-summary')?.className,
			templateCard: widget.element.querySelector('.automations-template-card')?.className,
		}, {
			ownershipHeading: 'automations-ownership-heading agent-sessions-interactive agent-sessions-interactive-list',
			card: 'automations-card agent-sessions-interactive agent-sessions-interactive-list agent-sessions-interactive-bordered',
			templateSummary: 'automations-template-section-summary agent-sessions-interactive agent-sessions-interactive-list sessions-disclosure',
			templateCard: 'automations-template-card agent-sessions-interactive agent-sessions-interactive-list agent-sessions-interactive-bordered',
		});
	});

	test('empty state is rendered once across repeated empty updates', () => {
		const { automationService, widget } = setup();

		automationService.setCatalogueState('ready');
		automationService.setAutomations([]);
		automationService.setAutomations([]);

		assert.deepStrictEqual({
			titles: widget.element.querySelectorAll('.automations-cards-empty-title').length,
			descriptions: widget.element.querySelectorAll('.automations-cards-empty-description').length,
			description: widget.element.querySelector('.automations-cards-empty-description')?.textContent,
			buttons: widget.element.querySelectorAll('.automations-cards-create-button').length,
			templateSections: widget.element.querySelectorAll('.automations-templates').length,
			templateNames: Array.from(widget.element.querySelectorAll('.automations-template-card-name-text'), element => element.textContent),
		}, {
			titles: 1,
			descriptions: 1,
			description: 'Describe what you want to automate, then choose when it runs.',
			buttons: 1,
			templateSections: 1,
			templateNames: ['Catch up on main', 'Issue triage', 'Find bugs'],
		});
	});

	test('template cards put the prompt before the schedule', () => {
		const { widget } = setup();
		const cards = Array.from(widget.element.querySelectorAll('.automations-template-card'));
		assert.deepStrictEqual(cards.map(card => {
			const descriptionId = card.getAttribute('aria-describedby');
			return {
				name: card.querySelector('.automations-template-card-name-text')?.textContent,
				order: Array.from(card.children, element => element.className),
				promptDescribed: !!descriptionId && descriptionId === card.querySelector('.automations-template-card-prompt')?.id,
			};
		}), ['Catch up on main', 'Issue triage', 'Find bugs'].map(name => ({
			name,
			order: ['automations-template-card-name', 'automations-template-card-prompt', 'automations-template-card-schedule'],
			promptDescribed: true,
		})));
	});

	test('shows enabled plugin Automation templates and opens them disabled by default', async () => {
		const { agentPluginService, automationDialogService, automationService, widget } = setup();
		automationService.setCatalogueState('ready');
		const pluginEnablement = observableValue('pluginEnablement', ContributionEnablementState.EnabledProfile);
		agentPluginService.setPlugins([upcastPartial<IAgentPlugin>({
			uri: URI.file('/plugins/review'),
			label: 'Review plugin',
			enablement: pluginEnablement,
			automations: observableValue('pluginAutomations', [{
				uri: URI.file('/plugins/review/automations/weekly-review.automation.md'),
				blueprint: {
					version: 2,
					id: 'weekly-review',
					name: 'Weekly review',
					description: 'Review the past week.',
					disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
					prompt: 'Review the workspace for the past week.',
					schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 5 },
				},
			}]),
		})]);

		const cards = widget.element.querySelectorAll<HTMLButtonElement>('.automations-template-card');
		cards[cards.length - 1].click();
		await timeout(0);
		const enabledNames = Array.from(widget.element.querySelectorAll('.automations-template-card-name-text'), element => element.textContent);
		const sourceBadge = cards[cards.length - 1].querySelector('.automations-template-card-badge')?.textContent;
		const sourceLabel = cards[cards.length - 1].querySelector('.automations-template-card-source')?.textContent;
		const initialValues = getCreateInitialValues(automationDialogService.lastOptions);
		const builtInSection = widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates');
		const pluginSection = widget.element.querySelector<HTMLDetailsElement>('.automations-plugin-templates');

		pluginEnablement.set(ContributionEnablementState.DisabledProfile, undefined);
		const disabledNames = Array.from(widget.element.querySelectorAll('.automations-template-card-name-text'), element => element.textContent);

		assert.deepStrictEqual({
			enabledNames,
			sourceBadge,
			sourceLabel,
			initialValues,
			builtInSection: {
				label: builtInSection?.querySelector('.automations-template-section-title')?.textContent,
				count: builtInSection?.querySelector('.automations-template-section-count')?.textContent,
				open: builtInSection?.open,
			},
			pluginSection: {
				label: pluginSection?.querySelector('.automations-template-section-title')?.textContent,
				count: pluginSection?.querySelector('.automations-template-section-count')?.textContent,
				open: pluginSection?.open,
				unreadVisible: pluginSection?.querySelector('.automations-template-section-unread')?.classList.contains('visible'),
			},
			disabledNames,
		}, {
			enabledNames: ['Catch up on main', 'Issue triage', 'Find bugs', 'Weekly review'],
			sourceBadge: 'Plugin',
			sourceLabel: 'From Review plugin',
			initialValues: {
				name: 'Weekly review',
				prompt: 'Review the workspace for the past week.',
				schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 5 },
				disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
				enabled: false,
			},
			builtInSection: {
				label: 'Built-in Templates',
				count: String(AUTOMATION_TEMPLATES.length),
				open: true,
			},
			pluginSection: {
				label: 'Templates from Plugins',
				count: '1',
				open: true,
				unreadVisible: false,
			},
			disabledNames: ['Catch up on main', 'Issue triage', 'Find bugs'],
		});
	});

	test('keeps plugin templates available and moves focus out of hidden built-in templates', () => {
		const { agentPluginService, automationService, widget } = setup();
		agentPluginService.setPlugins([upcastPartial<IAgentPlugin>({
			uri: URI.file('/plugins/review'),
			label: 'Review plugin',
			enablement: observableValue('pluginEnablement', ContributionEnablementState.EnabledProfile),
			automations: observableValue('pluginAutomations', [{
				uri: URI.file('/plugins/review/automations/weekly-review.automation.md'),
				blueprint: {
					version: 1,
					id: 'weekly-review',
					name: 'Weekly review',
					description: 'Review the past week.',
					prompt: 'Review the workspace for the past week.',
					schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 5 },
				},
			}]),
		})]);
		const builtInSection = widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates');
		const pluginSection = widget.element.querySelector<HTMLDetailsElement>('.automations-plugin-templates');
		assert.ok(builtInSection);
		assert.ok(pluginSection);
		builtInSection.querySelector('summary')!.focus();
		automationService.setAutomations([automation()]);
		automationService.setAutomations([automation({ name: 'Updated review' })]);

		assert.deepStrictEqual({
			builtInDisplay: builtInSection.style.display,
			builtInSectionOpen: builtInSection.open,
			focusedCard: document.activeElement?.getAttribute('aria-label'),
			pluginContainerDisplay: widget.element.querySelector<HTMLElement>('.automations-templates')?.style.display,
			pluginTemplateNames: Array.from(pluginSection.querySelectorAll('.automations-template-card-name-text'), element => element.textContent),
			pluginSectionOpen: pluginSection.open,
		}, {
			builtInDisplay: 'none',
			builtInSectionOpen: false,
			focusedCard: 'Edit automation Updated review',
			pluginContainerDisplay: '',
			pluginTemplateNames: ['Weekly review'],
			pluginSectionOpen: false,
		});
	});

	test('marks new folded plugin templates unread until the section is expanded', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const { agentPluginService, automationService, widget } = setup('archive', NullHoverService, undefined, storageService);
		automationService.setAutomations([automation()]);
		const makePlugin = (templateNames: readonly string[]) => upcastPartial<IAgentPlugin>({
			uri: URI.file('/plugins/review'),
			label: 'Review plugin',
			enablement: observableValue('pluginEnablement', ContributionEnablementState.EnabledProfile),
			automations: observableValue('pluginAutomations', templateNames.map((name, index) => ({
				uri: URI.file(`/plugins/review/automations/review-${index}.automation.md`),
				blueprint: {
					version: 1,
					id: `review-${index}`,
					name,
					prompt: `Run ${name}.`,
					schedule: { interval: 'manual' as const, scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
				},
			}))),
		});
		agentPluginService.setPlugins([makePlugin(['First review'])]);

		let section = widget.element.querySelector<HTMLDetailsElement>('.automations-plugin-templates');
		assert.ok(section);
		const summary = section.querySelector<HTMLElement>('summary');
		assert.ok(summary);
		const initial = {
			open: section.open,
			unreadVisible: section.querySelector('.automations-template-section-unread')?.classList.contains('visible'),
			ariaLabel: summary.getAttribute('aria-label'),
		};
		summary.click();
		await timeout(0);
		const afterExpand = {
			open: section.open,
			unreadVisible: section.querySelector('.automations-template-section-unread')?.classList.contains('visible'),
			stored: JSON.parse(storageService.get(SEEN_PLUGIN_AUTOMATION_TEMPLATES_STORAGE_KEY, StorageScope.PROFILE) ?? '[]'),
		};
		summary.click();
		await timeout(0);
		agentPluginService.setPlugins([makePlugin(['First review', 'Second review'])]);
		section = widget.element.querySelector<HTMLDetailsElement>('.automations-plugin-templates');
		assert.ok(section);
		const afterNewTemplate = {
			open: section.open,
			unreadVisible: section.querySelector('.automations-template-section-unread')?.classList.contains('visible'),
			ariaLabel: section.querySelector('summary')?.getAttribute('aria-label'),
		};
		section.querySelector<HTMLElement>('summary')?.click();
		await timeout(0);
		widget.dispose();
		const recreated = setup('archive', NullHoverService, undefined, storageService);
		recreated.automationService.setAutomations([automation()]);
		recreated.agentPluginService.setPlugins([makePlugin(['First review', 'Second review'])]);
		const recreatedSection = recreated.widget.element.querySelector<HTMLDetailsElement>('.automations-plugin-templates');
		assert.ok(recreatedSection);

		assert.deepStrictEqual({
			initial,
			afterExpand,
			afterNewTemplate,
			storedAfterSecondExpand: JSON.parse(storageService.get(SEEN_PLUGIN_AUTOMATION_TEMPLATES_STORAGE_KEY, StorageScope.PROFILE) ?? '[]'),
			recreated: {
				open: recreatedSection.open,
				unreadVisible: recreatedSection.querySelector('.automations-template-section-unread')?.classList.contains('visible'),
			},
		}, {
			initial: {
				open: false,
				unreadVisible: true,
				ariaLabel: 'Templates from Plugins, 1 new template',
			},
			afterExpand: {
				open: true,
				unreadVisible: false,
				stored: ['file:///plugins/review#automation=review-0'],
			},
			afterNewTemplate: {
				open: false,
				unreadVisible: true,
				ariaLabel: 'Templates from Plugins, 1 new template',
			},
			storedAfterSecondExpand: [
				'file:///plugins/review#automation=review-0',
				'file:///plugins/review#automation=review-1',
			],
			recreated: {
				open: false,
				unreadVisible: false,
			},
		});
	});

	test('imports an Automation blueprint through review with disabled defaults', async () => {
		const { automationDialogService, automationService, instantiationService } = setup();
		const resource = URI.file('/shared/weekly-review.automation.md');
		instantiationService.stub(IFileDialogService, new class extends mock<IFileDialogService>() {
			override async showOpenDialog(): Promise<URI[]> {
				return [resource];
			}
		}());
		instantiationService.stub(IFileService, new class extends mock<IFileService>() {
			override async readFile(): Promise<IFileContent> {
				return upcastPartial<IFileContent>({
					resource,
					value: VSBuffer.fromString([
						'---',
						'version: 2',
						'id: weekly-review',
						'name: Weekly review',
						'disableConditions:',
						'  - kind: afterDate',
						'    date: "2099-01-01T00:00:00Z"',
						'schedule:',
						'  kind: cron',
						'  expression: "30 10 * * 5"',
						'  timeZone: local',
						'---',
						'Review the workspace for the past week.',
					].join('\n')),
				});
			}

			override async writeFile(): Promise<IFileStatWithMetadata> {
				throw new Error('Unexpected write');
			}
		}());
		automationDialogService.result = {
			kind: 'create',
			value: {
				name: 'Weekly review',
				prompt: 'Review the workspace for the past week.',
				schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 5 },
				target: workspaceTarget(),
				enabled: false,
			},
		};

		const command = CommandsRegistry.getCommand('sessions.automations.import');
		assert.ok(command);
		await instantiationService.invokeFunction(accessor => command.handler(accessor));

		const initialValues = getCreateInitialValues(automationDialogService.lastOptions);
		assert.deepStrictEqual({
			initialValues,
			createCalls: automationService.createCalls,
		}, {
			initialValues: {
				name: 'Weekly review',
				prompt: 'Review the workspace for the past week.',
				schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 5 },
				disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
				enabled: false,
			},
			createCalls: [{
				name: 'Weekly review',
				prompt: 'Review the workspace for the past week.',
				schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 5 },
				target: workspaceTarget(),
				enabled: false,
			}],
		});
	});

	test('rejects importing a file without the Automation blueprint suffix', async () => {
		const resource = URI.file('/shared/weekly-review.md');
		let readCount = 0;
		const fileService = new class extends mock<IFileService>() {
			override async readFile(): Promise<IFileContent> {
				readCount++;
				throw new Error('Unexpected read');
			}
		}();
		const { automationDialogService, dialogService, instantiationService } = setup('archive', NullHoverService, fileService);
		instantiationService.stub(IFileDialogService, new class extends mock<IFileDialogService>() {
			override async showOpenDialog(): Promise<URI[]> {
				return [resource];
			}
		}());

		const command = CommandsRegistry.getCommand('sessions.automations.import');
		assert.ok(command);
		await instantiationService.invokeFunction(accessor => command.handler(accessor));

		assert.deepStrictEqual({
			readCount,
			dialogOptions: automationDialogService.lastOptions,
			errors: dialogService.errors,
		}, {
			readCount: 0,
			dialogOptions: undefined,
			errors: [{
				message: 'Unable to import automation.',
				detail: 'Only .automation.md files can be imported.',
			}],
		});
	});

	test('confirms the normalized Automation blueprint destination before export', async () => {
		const writes: { resource: URI; content: string }[] = [];
		const saveDialogDefaults: (URI | undefined)[] = [];
		const saveDialogResults = [
			URI.file('/exports/review.automation.md.automation.md'),
			URI.file('/exports/review.automation.md'),
		];
		const fileService = new class extends mock<IFileService>() {
			override async writeFile(resource: URI, buffer: VSBuffer): Promise<IFileStatWithMetadata> {
				writes.push({ resource, content: buffer.toString() });
				return upcastPartial<IFileStatWithMetadata>({ resource });
			}
		}();
		const { dialogService, instantiationService } = setup('archive', NullHoverService, fileService);
		instantiationService.stub(IFileDialogService, new class extends mock<IFileDialogService>() {
			override async defaultFilePath(): Promise<URI> {
				return URI.file('/exports');
			}

			override async showSaveDialog(options: ISaveDialogOptions): Promise<URI | undefined> {
				saveDialogDefaults.push(options.defaultUri);
				return saveDialogResults.shift();
			}
		}());
		const command = CommandsRegistry.getCommand('sessions.automations.export');
		assert.ok(command);
		await instantiationService.invokeFunction(accessor => command.handler(accessor, automation()));

		assert.deepStrictEqual({
			saveDialogDefaults: saveDialogDefaults.map(resource => resource?.path),
			errors: dialogService.errors,
			writes: writes.map(write => ({
				path: write.resource.path,
				hasHourlySchedule: write.content.includes('kind: hourly'),
				hasCron: write.content.includes('kind: cron'),
				hasTarget: write.content.includes('/workspace'),
			})),
		}, {
			saveDialogDefaults: [
				'/exports/daily-review.automation.md',
				'/exports/review.automation.md',
			],
			errors: [{
				message: 'Unable to export automation.',
				detail: 'Use a file name ending in exactly one .automation.md suffix.',
			}],
			writes: [{
				path: '/exports/review.automation.md',
				hasHourlySchedule: true,
				hasCron: false,
				hasTarget: false,
			}],
		});
	});

	test('Export suggests a local folder on desktop only with the Automations modal on, and the window default folder as before with it off', async () => {
		const dialogs: { defaultUri: string | undefined; availableFileSystems: readonly string[] | undefined }[] = [];
		let defaultFolderRequests = 0;
		const { configurationService, dialogService, instantiationService } = setup('archive', NullHoverService);
		instantiationService.stub(IPathService, new TestPathService(URI.file('/home/me')));
		instantiationService.stub(IFileDialogService, new class extends mock<IFileDialogService>() {
			// A window on a GitHub repository resolves its default folder over the network; the desktop modal doesn't wait for it.
			override async defaultFilePath(): Promise<URI> {
				defaultFolderRequests++;
				return URI.from({ scheme: 'vscode-vfs', authority: 'github', path: '/microsoft/vscode' });
			}

			override async showSaveDialog(options: ISaveDialogOptions): Promise<URI | undefined> {
				dialogs.push({ defaultUri: options.defaultUri?.toString(), availableFileSystems: options.availableFileSystems });
				return undefined;
			}
		}());
		const command = CommandsRegistry.getCommand('sessions.automations.export');
		assert.ok(command);
		for (const modal of [false, true]) {
			await configurationService.setUserConfiguration(AUTOMATIONS_MODAL_SETTING, modal);
			await instantiationService.invokeFunction(accessor => command.handler(accessor, automation()));
		}
		const windowDefault = { defaultUri: 'vscode-vfs://github/microsoft/vscode/daily-review.automation.md', availableFileSystems: undefined };
		assert.deepStrictEqual({ dialogs, defaultFolderRequests, errors: dialogService.errors }, {
			// The web can't save on this computer, so it keeps the window's folder.
			dialogs: [windowDefault, isWeb ? windowDefault : { defaultUri: 'file:///home/me/daily-review.automation.md', availableFileSystems: [Schemas.file] }],
			defaultFolderRequests: isWeb ? 2 : 1,
			errors: [],
		});
	});

	test('imports a dropped Automation blueprint through the same review flow', async () => {
		const resource = URI.file('/shared/weekly-review.automation.md');
		const fileService = new class extends mock<IFileService>() {
			override async readFile(): Promise<IFileContent> {
				return upcastPartial<IFileContent>({
					resource,
					value: VSBuffer.fromString([
						'---',
						'version: 1',
						'id: weekly-review',
						'name: Weekly review',
						'schedule:',
						'  kind: cron',
						'  expression: "30 10 * * 5"',
						'  timeZone: local',
						'---',
						'Review the workspace for the past week.',
					].join('\n')),
				});
			}
		}();
		const { automationDialogService, widget } = setup('archive', NullHoverService, fileService);
		const dataTransfer = new DataTransfer();
		dataTransfer.setData(DataTransfers.RESOURCES, JSON.stringify([resource.toString()]));
		const overlay = () => widget.element.querySelector('.automation-import-drop-overlay')?.className;

		widget.element.dispatchEvent(createDragEvent(EventType.DRAG_ENTER, new ProtectedModeDataTransfer(dataTransfer)));
		const overlayWhileDragging = overlay();
		widget.element.dispatchEvent(new DragEvent(EventType.DROP, { bubbles: true, cancelable: true, dataTransfer }));
		await timeout(0);

		assert.deepStrictEqual({
			overlayWhileDragging,
			overlayAfterDrop: overlay(),
			initialValues: getCreateInitialValues(automationDialogService.lastOptions),
		}, {
			overlayWhileDragging: 'automation-import-drop-overlay visible accept',
			overlayAfterDrop: 'automation-import-drop-overlay',
			initialValues: {
				name: 'Weekly review',
				prompt: 'Review the workspace for the past week.',
				schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 5 },
				enabled: false,
			},
		});
	});

	test('keeps templates available while distinguishing incomplete catalogues from confirmed empty', () => {
		const { automationService, widget } = setup();

		const loadingState = {
			loading: widget.element.querySelector<HTMLElement>('.automations-cards-loading')?.style.display,
			error: widget.element.querySelector<HTMLElement>('.automations-cards-error')?.style.display,
			createButton: widget.element.querySelector<HTMLButtonElement>('.automations-cards-loading .automations-cards-state-create-button')?.textContent,
			templates: widget.element.querySelectorAll('.automations-template-card').length,
		};
		automationService.setCatalogueState('error');
		const errorState = {
			loading: widget.element.querySelector<HTMLElement>('.automations-cards-loading')?.style.display,
			error: widget.element.querySelector<HTMLElement>('.automations-cards-error')?.style.display,
			createButton: widget.element.querySelector<HTMLButtonElement>('.automations-cards-error .automations-cards-state-create-button')?.textContent,
			description: widget.element.querySelector('.automations-cards-error .automations-cards-state-description')?.textContent,
			templates: widget.element.querySelectorAll('.automations-template-card').length,
		};
		automationService.setCatalogueState('unavailable');
		const unavailableState = {
			loading: widget.element.querySelector<HTMLElement>('.automations-cards-loading')?.style.display,
			unavailable: widget.element.querySelector<HTMLElement>('.automations-cards-unavailable')?.style.display,
			error: widget.element.querySelector<HTMLElement>('.automations-cards-error')?.style.display,
			title: widget.element.querySelector<HTMLElement>('.automations-cards-unavailable .automations-cards-state-title')?.textContent,
			createButton: widget.element.querySelector<HTMLButtonElement>('.automations-cards-unavailable .automations-cards-state-create-button')?.textContent,
			templates: widget.element.querySelectorAll('.automations-template-card').length,
		};
		automationService.setCatalogueState('ready');
		const readyState = {
			loading: widget.element.querySelector<HTMLElement>('.automations-cards-loading')?.style.display,
			error: widget.element.querySelector<HTMLElement>('.automations-cards-error')?.style.display,
			templates: widget.element.querySelectorAll('.automations-template-card').length,
		};

		assert.deepStrictEqual({ loadingState, errorState, unavailableState, readyState }, {
			loadingState: { loading: '', error: 'none', createButton: 'Create with Agent', templates: AUTOMATION_TEMPLATES.length },
			errorState: { loading: 'none', error: '', createButton: 'Create with Agent', description: 'The complete automation catalogue could not be read.', templates: AUTOMATION_TEMPLATES.length },
			unavailableState: { loading: 'none', unavailable: '', error: 'none', title: 'No available automations', createButton: 'Create with Agent', templates: AUTOMATION_TEMPLATES.length },
			readyState: { loading: 'none', error: 'none', templates: AUTOMATION_TEMPLATES.length },
		});
	});

	test('surfaces partial catalogue states with saved automations', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation()]);
		const loadingDisplay = widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')?.style.display;
		automationService.setUnavailableProviders([{ id: 'remote-build-host', label: 'Remote build host' }]);
		automationService.setCatalogueState('unavailable');
		const partialState = widget.element.querySelector<HTMLElement>('.automations-cards-partial-state');
		const unavailableMessage = partialState?.querySelector('.automations-cards-partial-state-message')?.textContent;
		automationService.setCatalogueState('error');

		assert.deepStrictEqual({
			loadingDisplay,
			unavailableMessage,
			errorMessage: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state-message')?.textContent,
			savedCards: widget.element.querySelectorAll('.automations-card').length,
			appearsAfterCards: partialState?.previousElementSibling?.classList.contains('automations-cards-grid'),
			templatesDisplay: widget.element.querySelector<HTMLElement>('.automations-templates')?.style.display,
		}, {
			loadingDisplay: 'none',
			unavailableMessage: 'Automations are unavailable on Remote build host.',
			errorMessage: 'Some automations could not be loaded.',
			savedCards: 1,
			appearsAfterCards: true,
			templatesDisplay: 'none',
		});
	});

	test('initializing providers do not show load failures in visible or accessible output', () => {
		const { automationService, widget } = setup();
		const snapshot = () => ({
			visibleError: widget.element.querySelector<HTMLElement>('.automations-cards-error')?.style.display !== 'none',
			accessibleError: buildAutomationsAccessibleContent([], [], automationService.catalogueState.get()).includes('Unable to load automations.'),
		});
		const initializing = snapshot();
		automationService.setCatalogueState('error');
		const failed = snapshot();
		automationService.setCatalogueState('loading');
		const retrying = snapshot();
		assert.deepStrictEqual({ initializing, failed, retrying }, {
			initializing: { visibleError: false, accessibleError: false },
			failed: { visibleError: true, accessibleError: true },
			retrying: { visibleError: false, accessibleError: false },
		});
	});

	test('in-view Create with Agent remains a standalone button after a catalogue error', async () => {
		const { automationService, commandService, widget } = setup();
		automationService.setCatalogueState('error');
		const executed: string[] = [];
		const execute = stub(commandService, 'executeCommand').callsFake(async (commandId: string) => { executed.push(commandId); return undefined; });
		disposables.add(toDisposable(() => execute.restore()));

		const errorState = widget.element.querySelector<HTMLElement>('.automations-cards-error')!;
		errorState.querySelector<HTMLButtonElement>('.automations-cards-state-create-button')!.click();
		await Promise.resolve();

		assert.deepStrictEqual({
			label: errorState.querySelector('.automations-cards-state-create-button')?.textContent,
			executed,
			hasDropdown: !!errorState.querySelector('.monaco-dropdown-button'),
		}, {
			label: 'Create with Agent',
			executed: ['sessions.automations.createWithAgent'],
			hasDropdown: false,
		});
	});

	test('empty-state Create with Agent button tracks chat readiness without a dropdown', async () => {
		const { automationService, commandService, contextKeyService, widget } = setup();
		const execute = stub(commandService, 'executeCommand').resolves();
		disposables.add(toDisposable(() => execute.restore()));
		automationService.setCatalogueState('ready');
		const chatEnabled = ChatContextKeys.enabled.bindTo(contextKeyService);
		chatEnabled.set(false);
		const primary = widget.element.querySelector<HTMLElement>('.automations-cards-empty .automations-cards-create-button')!;
		primary.click();
		const unavailable = { disabled: primary.getAttribute('aria-disabled'), agentCalls: execute.callCount };
		chatEnabled.set(true);
		primary.click();

		assert.deepStrictEqual({ unavailable, restored: primary.getAttribute('aria-disabled'), agentCalls: execute.callCount, hasDropdown: !!primary.parentElement!.querySelector('.monaco-dropdown-button') }, {
			unavailable: { disabled: 'true', agentCalls: 0 }, restored: 'false', agentCalls: 1, hasDropdown: false,
		});
	});

	test('in-view Create with Agent failures are logged and surfaced in every catalogue state', async () => {
		const { automationService, commandService, logService, refreshErrors, widget } = setup();
		const failure = new Error('Session could not open');
		const execute = stub(commandService, 'executeCommand').rejects(failure);
		disposables.add(toDisposable(() => execute.restore()));
		const states: readonly AutomationCatalogueState[] = ['loading', 'ready', 'unavailable', 'error'];
		for (const state of states) {
			automationService.setCatalogueState(state);
			const selector = state === 'ready' ? '.automations-cards-empty .automations-cards-create-button' : `.automations-cards-${state} .automations-cards-state-create-button`;
			widget.element.querySelector<HTMLElement>(selector)!.click();
			await timeout(0);
		}

		assert.deepStrictEqual({
			notifications: refreshErrors,
			logs: logService.errors.map(entry => ({ message: entry.message, error: entry.args[0] })),
		}, {
			notifications: states.map(() => 'Could not open a session to create an automation: Session could not open'),
			logs: states.map(() => ({ message: '[Automations] Failed to open agent creation session', error: failure })),
		});
	});

	test('renders an initially unavailable disconnected remote without reading uninitialized state', () => {
		const entry = tunnelEntry('Remote host', 'remote');
		const { widget } = setup('archive', NullHoverService, undefined, undefined, {
			catalogueState: 'unavailable',
			unavailableProviders: [{ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' }],
			configuredEntries: [entry],
		});

		assert.deepStrictEqual({
			count: widget.element.querySelector('.automations-cards-unavailable .automations-manage-remotes-count')?.textContent,
			warningDisplay: widget.element.querySelector<HTMLElement>('.automations-cards-unavailable-message')?.style.display,
			previousSibling: widget.element.querySelector('.automations-manage-remotes-target')?.previousElementSibling?.className,
			hasIcon: !!widget.element.querySelector('.automations-cards-unavailable .automations-cards-state-icon'),
		}, {
			count: '0/1 remotes detected',
			warningDisplay: 'none',
			previousSibling: 'automations-cards-state-description',
			hasIcon: false,
		});
	});

	test('late configured remotes show only the centered warning when all seven saved automations are hidden', () => {
		const entries = Array.from({ length: 6 }, (_, index) => tunnelEntry(`Host ${index}`, `host-${index}`));
		const ssh: IRemoteAgentHostEntry = { name: 'SSH host', connection: { type: RemoteAgentHostEntryType.SSH, address: 'localhost:1234', hostName: 'ssh-host' } };
		const { automationService, remoteAgentHostService, widget } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage(), {
			catalogueState: 'unavailable',
			unavailableProviders: [...entries, ssh].map(entry => ({ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' })),
			configuredEntries: [],
		});
		automationService.setAutomations(Array.from({ length: 7 }, (_, index) => automation({ id: `disabled-${index}`, enabled: false })));
		remoteAgentHostService.setConnections(entries.slice(0, 2).map(entry => ({ name: entry.name, address: getEntryAddress(entry), status: RemoteAgentHostConnectionStatus.connected })));
		// Discovery can arrive after the unavailable catalogue and the disabled filter.
		remoteAgentHostService.setConfiguredEntries([...entries, ssh]);
		const partial = widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')!;
		const centered = widget.element.querySelector<HTMLElement>('.automations-cards-unavailable')!;
		assert.deepStrictEqual({
			partialVisible: partial.checkVisibility(),
			centeredVisible: centered.checkVisibility(),
			counts: [...widget.element.querySelectorAll<HTMLElement>('.automations-manage-remotes-count')].filter(element => element.checkVisibility()).map(element => element.textContent),
			links: [...widget.element.querySelectorAll<HTMLElement>('.automations-manage-remotes .monaco-link')].filter(element => element.checkVisibility()).length,
			reason: centered.querySelector('.automations-cards-unavailable-message')?.textContent,
		}, {
			partialVisible: false, centeredVisible: true, counts: ['2/6 remotes detected'], links: 1,
			reason: '',
		});
	});

	test('late remote discovery does not show a partial warning for other-owned shared automations', () => {
		const entry = tunnelEntry('Host', 'host');
		const { automationService, remoteAgentHostService, widget } = setup('archive', NullHoverService, undefined, undefined, {
			catalogueState: 'unavailable',
			unavailableProviders: [{ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' }],
			configuredEntries: [],
		});
		automationService.setAutomations([automation({ ownership: 'repository', isCreatedByCurrentUser: false })]);
		remoteAgentHostService.setConfiguredEntries([entry]);
		assert.deepStrictEqual({
			partial: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')!.checkVisibility(),
			centered: widget.element.querySelector<HTMLElement>('.automations-cards-unavailable')!.checkVisibility(),
			cards: widget.element.querySelectorAll('.automations-card').length,
		}, { partial: false, centered: true, cards: 0 });
	});

	test('warning focus follows the committed filter and catalogue state before the outgoing surface hides', () => {
		const entry = tunnelEntry('Host', 'host');
		const { automationService, toggleDisabled, widget } = setup('archive', NullHoverService, undefined, undefined, {
			catalogueState: 'unavailable',
			unavailableProviders: [{ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' }],
			configuredEntries: [entry],
		});
		automationService.setAutomations([automation({ enabled: false })]);
		const partial = widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')!;
		const link = partial.querySelector<HTMLElement>('.monaco-link')!;
		const centered = widget.element.querySelector<HTMLElement>('.automations-cards-unavailable')!;
		const centeredLink = centered.querySelector<HTMLElement>('.monaco-link')!;
		const snapshots: { state: AutomationCatalogueState; partial: boolean; centered: boolean; error: boolean; focusedVisible: boolean; message: string | null; errorStyle: boolean }[] = [];
		// Focus must leave while the outgoing warning is still visible, not after display:none.
		const outgoingVisibility: boolean[] = [];
		for (const target of [widget.element, centeredLink, widget.element.querySelector<HTMLElement>('.automations-cards-error .automations-cards-state-create-button')!]) {
			const focus = target.focus.bind(target);
			const focusStub = stub(target, 'focus').callsFake(() => {
				if (document.activeElement === link) {
					outgoingVisibility.push(partial.checkVisibility());
				}
				focus();
			});
			disposables.add(toDisposable(() => focusStub.restore()));
		}
		const snapshot = () => snapshots.push({
			state: automationService.catalogueState.get(), partial: partial.checkVisibility(),
			centered: widget.element.querySelector<HTMLElement>('.automations-cards-unavailable')!.checkVisibility(),
			error: widget.element.querySelector<HTMLElement>('.automations-cards-error')!.checkVisibility(),
			focusedVisible: document.activeElement instanceof HTMLElement && document.activeElement !== document.body && document.activeElement.checkVisibility(),
			message: partial.querySelector('.automations-cards-partial-state-message')!.textContent,
			errorStyle: partial.classList.contains('automations-cards-partial-state-error'),
		});
		link.focus();
		assert.strictEqual(document.activeElement, link);
		toggleDisabled();
		const centeredHandoff = { focused: document.activeElement === centeredLink, partial: partial.checkVisibility(), centered: centered.checkVisibility() };
		toggleDisabled();
		link.focus();
		transaction(tx => {
			automationService.setCatalogueState('error', tx);
			toggleDisabled();
		});
		snapshot();
		automationService.setCatalogueState('ready');
		snapshot();
		transaction(tx => {
			automationService.setCatalogueState('unavailable', tx);
			toggleDisabled();
		});
		link.focus();
		assert.ok(partial.checkVisibility());
		assert.strictEqual(document.activeElement, link);
		automationService.setCatalogueState('error');
		snapshot();
		automationService.setCatalogueState('ready');
		snapshot();
		automationService.setCatalogueState('loading');
		snapshot();
		assert.deepStrictEqual({ snapshots, outgoingVisibility, centeredHandoff, roles: [partial.getAttribute('role'), partial.getAttribute('aria-live'), widget.element.querySelector('.automations-cards-error')!.getAttribute('role')] }, {
			snapshots: [
				{ state: 'error', partial: false, centered: false, error: true, focusedVisible: true, message: 'Some automations could not be loaded.', errorStyle: true },
				{ state: 'ready', partial: false, centered: false, error: false, focusedVisible: true, message: 'Some automations could not be loaded.', errorStyle: false },
				{ state: 'error', partial: true, centered: false, error: false, focusedVisible: true, message: 'Some automations could not be loaded.', errorStyle: true },
				{ state: 'ready', partial: false, centered: false, error: false, focusedVisible: true, message: 'Some automations could not be loaded.', errorStyle: false },
				{ state: 'loading', partial: false, centered: false, error: false, focusedVisible: true, message: 'Some automations could not be loaded.', errorStyle: false },
			],
			outgoingVisibility: [true, true, true], centeredHandoff: { focused: true, partial: false, centered: true }, roles: ['status', 'off', 'alert'],
		});
	});

	for (const state of ['unavailable', 'error'] as const) {
		test(`exposes one polite announcement when a partial ${state} warning appears or reappears`, () => {
			const ariaHost = document.body.appendChild(document.createElement('div'));
			disposables.add(toDisposable(() => ariaHost.remove()));
			setARIAContainer(ariaHost);
			const entry = tunnelEntry('Host', 'host');
			const { automationService, remoteAgentHostService, widget } = setup('archive', NullHoverService, undefined, undefined, {
				catalogueState: 'ready',
				unavailableProviders: [
					{ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' },
					{ id: 'local', label: 'This Computer', unavailableReasonCode: 'disconnected' },
				],
				configuredEntries: [entry],
			});
			automationService.setAutomations([automation()]);
			const observer = new MutationObserver(() => { });
			disposables.add(toDisposable(() => observer.disconnect()));
			observer.observe(ariaHost, { childList: true, subtree: true });
			const announcements = () => observer.takeRecords().flatMap(record => [...record.addedNodes].map(node => node.textContent)).filter(Boolean);
			const snapshots: (string | null)[][] = [];
			automationService.setCatalogueState(state);
			snapshots.push(announcements());
			automationService.setUnavailableProviders([...automationService.unavailableProviders.get()]);
			remoteAgentHostService.setConnections([{ name: entry.name, address: getEntryAddress(entry), status: RemoteAgentHostConnectionStatus.connected }]);
			snapshots.push(announcements());
			automationService.setCatalogueState('ready');
			snapshots.push(announcements());
			automationService.setCatalogueState(state);
			snapshots.push(announcements());
			automationService.setUnavailableProviders([{ id: 'local', label: 'This Computer', unavailableReasonCode: 'unsupported' }]);
			snapshots.push(announcements());
			automationService.setUnavailableProviders([{ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' }]);
			snapshots.push(announcements());
			const warning = state === 'error' ? 'Some automations could not be loaded.' : 'Manage Remotes';
			assert.deepStrictEqual({
				snapshots,
				localLive: widget.element.querySelector('.automations-cards-partial-state')!.getAttribute('aria-live'),
				exposedPoliteRegions: [...ariaHost.querySelectorAll<HTMLElement>('[aria-live="polite"]')].every(element => element.checkVisibility()),
			}, {
				snapshots: [[warning], [], [], [warning], state === 'error' ? [] : ['Automations are not supported on This Computer.'], state === 'error' ? [] : ['Manage Remotes']],
				localLive: 'off', exposedPoliteRegions: true,
			});
		});
	}

	for (const revealDisabled of [false, true]) {
		test(`centered Manage Remotes transfers focus before hiding when ${revealDisabled ? 'the filter reveals a card' : 'a background catalogue adds a card'}`, () => {
			const entry = tunnelEntry('Host', 'host');
			const { automationService, widget, toggleDisabled } = setup('archive', NullHoverService, undefined, revealDisabled ? hiddenDisabledStorage() : undefined, {
				catalogueState: 'unavailable',
				unavailableProviders: [{ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' }],
				configuredEntries: [entry],
			});
			if (revealDisabled) {
				automationService.setAutomations([automation({ enabled: false })]);
			}
			const centered = widget.element.querySelector<HTMLElement>('.automations-cards-unavailable')!;
			const centeredLink = centered.querySelector<HTMLElement>('.monaco-link')!;
			const partial = widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')!;
			const partialLink = partial.querySelector<HTMLElement>('.monaco-link')!;
			const handoffs: { outgoingFocused: boolean; outgoingVisible: boolean; destinationVisible: boolean }[] = [];
			const focus = partialLink.focus.bind(partialLink);
			const focusStub = stub(partialLink, 'focus').callsFake(() => {
				handoffs.push({ outgoingFocused: document.activeElement === centeredLink, outgoingVisible: centered.checkVisibility(), destinationVisible: partial.checkVisibility() });
				focus();
			});
			disposables.add(toDisposable(() => focusStub.restore()));
			centeredLink.focus();
			if (revealDisabled) {
				toggleDisabled();
			} else {
				automationService.setAutomations([automation()]);
			}
			assert.deepStrictEqual({
				handoffs, focused: document.activeElement === partialLink,
				centered: centered.checkVisibility(), partial: partial.checkVisibility(),
			}, {
				handoffs: [{ outgoingFocused: true, outgoingVisible: true, destinationVisible: true }],
				focused: true, centered: false, partial: true,
			});
		});
	}

	test('connection-only events preserve unchanged status DOM, card DOM and focus', () => {
		const entries = [tunnelEntry('Host 1', 'host-1'), tunnelEntry('Host 2', 'host-2')];
		const { automationService, remoteAgentHostService, widget } = setup('archive', NullHoverService, undefined, undefined, {
			catalogueState: 'unavailable',
			unavailableProviders: [
				{ id: providerId(entries[0]), label: entries[0].name, unavailableReasonCode: 'disconnected' },
				{ id: 'local', label: 'This Computer', unavailableReasonCode: 'disconnected' },
				{ id: 'unsupported', label: 'Unsupported host', unavailableReasonCode: 'unsupported' },
			],
			configuredEntries: entries,
		});
		automationService.setAutomations([automation()]);
		const partial = widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')!;
		const link = partial.querySelector<HTMLElement>('.monaco-link')!;
		const count = partial.querySelector<HTMLElement>('.automations-manage-remotes-count')!;
		const message = partial.querySelector<HTMLElement>('.automations-cards-partial-state-message')!;
		const grid = widget.element.querySelector<HTMLElement>('.automations-cards-grid')!;
		const observer = new MutationObserver(() => { });
		disposables.add(toDisposable(() => observer.disconnect()));
		for (const target of [message, grid, count, link]) {
			observer.observe(target, { childList: true, subtree: true, characterData: true, attributes: true });
		}
		link.focus();
		remoteAgentHostService.setConnections([]);
		const unchangedMutations = observer.takeRecords().length;
		remoteAgentHostService.setConnections([{ name: entries[0].name, address: getEntryAddress(entries[0]), status: RemoteAgentHostConnectionStatus.connected }]);
		const changed = observer.takeRecords();
		assert.deepStrictEqual({
			unchangedMutations,
			messageOrGridMutations: changed.filter(record => message.contains(record.target) || grid.contains(record.target)).length,
			count: count.textContent, ariaLabel: link.getAttribute('aria-label'), focused: document.activeElement === link,
			reason: message.textContent,
		}, {
			unchangedMutations: 0, messageOrGridMutations: 0, count: '1/2 remotes detected', ariaLabel: '1/2 remotes detected, Manage Remotes', focused: true,
			reason: 'Automations are not supported on Unsupported host.',
		});
	});

	test('restores the partial warning message when a disconnected catalogue becomes an error', async () => {
		const { automationService, configurationService, remoteAgentHostService, widget } = setup();
		for (const setting of [RemoteAgentHostsEnabledSettingId, ENVIRONMENT_PICKER_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]) {
			await configurationService.setUserConfiguration(setting, true);
		}
		const entry = tunnelEntry('Remote host', 'remote');
		remoteAgentHostService.setConfiguredEntries([entry]);
		automationService.setAutomations([automation()]);
		automationService.setUnavailableProviders([{ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' }]);
		automationService.setCatalogueState('unavailable');
		const message = widget.element.querySelector<HTMLElement>('.automations-cards-partial-state-message')!;
		const disconnectedDisplay = message.style.display;
		const icon = widget.element.querySelector<HTMLElement>('.automations-cards-partial-state-icon')!;
		const disconnectedIconDisplay = icon.style.display;
		automationService.setCatalogueState('error');

		assert.deepStrictEqual({
			disconnectedDisplay,
			disconnectedIconDisplay,
			errorDisplay: message.style.display,
			errorIconDisplay: icon.style.display,
			error: message.textContent,
		}, {
			disconnectedDisplay: 'none',
			disconnectedIconDisplay: 'none',
			errorDisplay: '',
			errorIconDisplay: '',
			error: 'Some automations could not be loaded.',
		});
	});

	for (const hasSavedAutomations of [false, true]) {
		test(`omits disconnected WSL warnings ${hasSavedAutomations ? 'with' : 'without'} saved automations`, () => {
			const { automationService, widget } = setup();
			automationService.setAutomations(hasSavedAutomations ? [automation()] : []);
			const provider: IAutomationProviderDescriptor = { id: 'wsl-host', label: 'WSL', unavailableReasonCode: 'disconnected' };
			automationService.setUnavailableProviders([provider]);
			automationService.setCatalogueState('unavailable');
			const message = widget.element.querySelector<HTMLElement>(hasSavedAutomations ? '.automations-cards-partial-state-message' : '.automations-cards-unavailable-message')!;
			const snapshot = () => ({
				text: message.textContent,
				display: message.style.display,
				bannerDisplay: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')!.style.display,
				title: widget.element.querySelector('.automations-cards-unavailable .automations-cards-state-title')!.textContent,
			});
			const disconnected = snapshot();
			automationService.setUnavailableProviders([{ ...provider, unavailableReasonCode: 'incompatible' }]);
			const incompatible = snapshot();
			automationService.setUnavailableProviders([provider]);

			assert.deepStrictEqual({ disconnected, incompatible, disconnectedAgain: snapshot() }, {
				disconnected: { text: '', display: 'none', bannerDisplay: 'none', title: 'No available automations' },
				incompatible: {
					text: 'The agent host needs to be updated to use automations on WSL.',
					display: '',
					bannerDisplay: hasSavedAutomations ? '' : 'none',
					title: 'No available automations',
				},
				disconnectedAgain: { text: '', display: 'none', bannerDisplay: 'none', title: 'No available automations' },
			});
		});

		test(`preserves mixed-provider warnings without disconnected hosts ${hasSavedAutomations ? 'with' : 'without'} saved automations`, () => {
			const { automationService, widget } = setup();
			automationService.setAutomations(hasSavedAutomations ? [automation()] : []);
			const disconnected: IAutomationProviderDescriptor = { id: 'wsl', label: 'WSL', unavailableReasonCode: 'disconnected', unavailableMessage: 'Reconnect WSL.' };
			automationService.setUnavailableProviders([
				disconnected,
				{ id: 'disabled', label: 'Disabled host', unavailableReasonCode: 'disabled' },
				{ id: 'unsupported', label: 'Old host', unavailableReasonCode: 'unsupported' },
			]);
			automationService.setCatalogueState('unavailable');
			const selector = hasSavedAutomations ? '.automations-cards-partial-state-message' : '.automations-cards-unavailable-message';
			const message = widget.element.querySelector<HTMLElement>(selector)!;
			const mixed = {
				reasons: [...message.querySelectorAll('li')].map(element => element.textContent),
				display: message.style.display,
				iconDisplay: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state-icon')!.style.display,
			};
			automationService.setUnavailableProviders([disconnected]);

			assert.deepStrictEqual({
				mixed,
				disconnectedOnly: {
					text: message.textContent,
					display: message.style.display,
					bannerDisplay: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')!.style.display,
				},
			}, {
				mixed: {
					reasons: ['Automations are disabled on Disabled host.', 'Automations are not supported on Old host.'],
					display: '',
					iconDisplay: '',
				},
				disconnectedOnly: { text: '', display: 'none', bannerDisplay: 'none' },
			});
		});

		test(`registered Accessible View suppresses disconnected hosts with management disabled ${hasSavedAutomations ? 'with' : 'without'} saved automations`, async () => {
			const { automationService, configurationService, instantiationService } = setup();
			await configurationService.setUserConfiguration(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, false);
			automationService.setAutomations(hasSavedAutomations ? [automation()] : []);
			const disconnected: IAutomationProviderDescriptor[] = ['WSL', 'SSH', 'Local', 'Tunnel', 'GitHub Environment']
				.map(label => ({ id: label, label, unavailableReasonCode: 'disconnected', unavailableMessage: `Reconnect ${label}.` }));
			automationService.setUnavailableProviders(disconnected);
			automationService.setCatalogueState('unavailable');
			instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
			stubSessionsHostLayout(instantiationService);
			const accessibleView = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view')!;
			const provider = disposables.add(instantiationService.invokeFunction(accessor => accessibleView.getProvider(accessor))!);
			const content = provider.provideContent();
			automationService.setUnavailableProviders([...disconnected, { id: 'old', label: 'Old host', unavailableReasonCode: 'incompatible' }]);
			const mixedContent = provider.provideContent();

			assert.deepStrictEqual({
				disconnected: {
					hasReconnect: content.includes('Reconnect'),
					hasUnavailable: content.includes('Some automations are unavailable.'),
					hasSavedAutomation: content.includes('Daily review, enabled'),
					hasAuthoritativeEmpty: content.includes('No automations.') || content.includes('No runs.'),
					hasNoneAvailable: content.includes('No available automations.'),
				},
				mixed: {
					hasReconnect: mixedContent.includes('Reconnect'),
					hasUpgrade: mixedContent.includes('The agent host needs to be updated to use automations on Old host.'),
					hasSavedAutomation: mixedContent.includes('Daily review, enabled'),
				},
			}, {
				disconnected: { hasReconnect: false, hasUnavailable: false, hasSavedAutomation: hasSavedAutomations, hasAuthoritativeEmpty: false, hasNoneAvailable: !hasSavedAutomations },
				mixed: { hasReconnect: false, hasUpgrade: true, hasSavedAutomation: hasSavedAutomations },
			});
		});

		test(`opens Manage Remotes from disconnected providers ${hasSavedAutomations ? 'with' : 'without'} saved automations`, async () => {
			const { automationService, widget, configurationService, commandService, remoteAgentHostService } = setup();
			const settings = [RemoteAgentHostsEnabledSettingId, ENVIRONMENT_PICKER_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING];
			const setSetting = async (setting: string, value: boolean) => {
				await configurationService.setUserConfiguration(setting, value);
				configurationService.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER,
					affectedKeys: new Set([setting]),
					change: { keys: [setting], overrides: [] },
					affectsConfiguration: key => key === setting,
				});
			};
			for (const setting of settings) {
				await setSetting(setting, true);
			}
			const entries = [
				tunnelEntry('Host 1', 'host-1'),
				tunnelEntry('Host 2', 'host-2'),
			];
			remoteAgentHostService.setConfiguredEntries(entries);
			automationService.setAutomations(hasSavedAutomations ? [automation()] : []);
			automationService.setUnavailableProviders(entries.map(entry => ({
				id: providerId(entry),
				label: entry.name,
				unavailableReasonCode: 'disconnected' as const,
			})));
			automationService.setCatalogueState('unavailable');
			const selector = hasSavedAutomations ? '.automations-cards-partial-state' : '.automations-cards-unavailable';
			const container = widget.element.querySelector<HTMLElement>(`${selector} .automations-manage-remotes`)!;
			const link = container.querySelector<HTMLAnchorElement>('.monaco-link')!;
			const description = widget.element.querySelector<HTMLElement>(hasSavedAutomations ? '.automations-cards-partial-state-message' : '.automations-cards-unavailable-message')!;
			const initial = {
				display: container.style.display,
				label: link.textContent,
				role: link.getAttribute('role'),
				tabIndex: link.tabIndex,
				count: container.querySelector('.automations-manage-remotes-count')?.textContent,
				ariaLabel: link.getAttribute('aria-label'),
				children: [...container.children].map(child => child.className),
				disconnectedWarningDisplay: description.style.display,
			};
			link.click();
			dispatchKeydown(link, { key: 'Enter', keyCode: 13 });
			dispatchKeydown(link, { key: ' ', keyCode: 32 });
			await Promise.resolve();
			automationService.setUnavailableProviders([{ id: providerId(entries[0]), label: entries[0].name, unavailableReasonCode: 'disconnected' }]);
			const singleRemote = container.style.display;
			const disabledSettings = [];
			for (const setting of settings) {
				await setSetting(setting, false);
				disabledSettings.push(container.style.display);
				await setSetting(setting, true);
			}
			const restored = container.style.display;
			automationService.setUnavailableProviders([{ id: providerId(entries[0]), label: entries[0].name, unavailableReasonCode: 'unsupported' }]);
			const unsupported = { control: container.style.display, warning: description.textContent, warningDisplay: description.style.display };
			automationService.setUnavailableProviders([{ id: providerId(entries[0]), label: entries[0].name, unavailableReasonCode: 'disconnected' }]);
			automationService.setCatalogueState('ready');
			assert.deepStrictEqual({
				initial, singleRemote, disabledSettings, restored, unsupported, ready: container.style.display,
				sameLink: container.querySelector('.monaco-link') === link,
				commands: commandService.calls.map(call => call.commandId),
			}, {
				initial: {
					display: '', label: 'Manage Remotes', role: 'button', tabIndex: 0,
					count: '0/2 remotes detected', ariaLabel: '0/2 remotes detected, Manage Remotes',
					children: ['automations-manage-remotes-count', 'monaco-link'], disconnectedWarningDisplay: 'none',
				},
				singleRemote: '', disabledSettings: ['none', 'none', 'none'], restored: '', ready: 'none',
				unsupported: { control: 'none', warning: 'Automations are not supported on Host 1.', warningDisplay: '' },
				sameLink: true,
				commands: [OPEN_REMOTES_EDITOR_COMMAND_ID, OPEN_REMOTES_EDITOR_COMMAND_ID, OPEN_REMOTES_EDITOR_COMMAND_ID],
			});
		});

		test(`groups unavailable providers into visual and accessible bullet lists ${hasSavedAutomations ? 'with' : 'without'} saved automations`, () => {
			const { automationService, widget } = setup();
			const automations = hasSavedAutomations ? [automation()] : [];
			automationService.setAutomations(automations);
			const providers: IAutomationProviderDescriptor[] = [
				{ id: 'host1', label: 'Host 1', unavailableReasonCode: 'disabled' },
				{ id: 'host2', label: 'Host 2', unavailableReasonCode: 'unsupported' },
				{ id: 'host3', label: 'Host 3', unavailableReasonCode: 'disabled' },
			];
			automationService.setUnavailableProviders(providers);
			automationService.setCatalogueState('unavailable');
			const selector = hasSavedAutomations ? '.automations-cards-partial-state-message' : '.automations-cards-unavailable-message';
			const description = widget.element.querySelector<HTMLElement>(selector)!;
			const reasons = [
				'Automations are disabled on Host 1, Host 3.',
				'Automations are not supported on Host 2.',
			];
			const readMessage = () => ({
				hasSummary: !!description.querySelector(':scope > div'),
				hasList: !!description.querySelector('ul'),
				reasons: description.querySelector('ul')
					? [...description.querySelectorAll('ul > li')].map(item => item.textContent)
					: [description.textContent],
			});
			const initial = {
				message: readMessage(),
				whiteSpace: getWindow(description).getComputedStyle(description).whiteSpace,
				textAlign: getWindow(description).getComputedStyle(description.querySelector('li')!).textAlign,
				accessible: buildAutomationsAccessibleContent(automations, [], 'unavailable', [], providers).includes(reasons.map(reason => `- ${reason}`).join('\n')),
			};
			automationService.setUnavailableProviders(providers.map(provider => ({ ...provider, unavailableReasonCode: 'disabled' })));
			const updated = readMessage();
			automationService.setUnavailableProviders([providers[0]]);
			const singleProvider = readMessage();
			automationService.setUnavailableProviders(providers.map(provider => ({ id: provider.id, label: provider.label })));
			const withoutReasons = readMessage();
			automationService.setUnavailableProviders([]);

			assert.deepStrictEqual({ initial, updated, singleProvider, withoutReasons, hasEmptyList: !!description.querySelector('ul') }, {
				initial: { message: { hasSummary: false, hasList: true, reasons }, whiteSpace: 'pre-line', textAlign: 'left', accessible: true },
				updated: { hasSummary: false, hasList: false, reasons: ['Automations are disabled on Host 1, Host 2, Host 3.'] },
				singleProvider: { hasSummary: false, hasList: false, reasons: ['Automations are disabled on Host 1.'] },
				withoutReasons: { hasSummary: false, hasList: false, reasons: ['Automations are unavailable on Host 1, Host 2, Host 3.'] },
				hasEmptyList: false,
			});
		});
	}

	test('omits local disconnected warnings while preserving generic unavailable warnings', async () => {
		const { automationService, configurationService, remoteAgentHostService, widget } = setup();
		for (const setting of [RemoteAgentHostsEnabledSettingId, ENVIRONMENT_PICKER_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]) {
			await configurationService.setUserConfiguration(setting, true);
		}
		const remote = tunnelEntry('Remote host', 'remote');
		remoteAgentHostService.setConfiguredEntries([remote]);
		automationService.setUnavailableProviders([
			{ id: providerId(remote), label: remote.name, unavailableReasonCode: 'disconnected' },
			{ id: 'local-agent-host', label: 'This Computer', unavailableReasonCode: 'disconnected' },
		]);
		automationService.setCatalogueState('unavailable');
		const warning = widget.element.querySelector<HTMLElement>('.automations-cards-unavailable-message')!;
		const remoteReplaced = {
			control: widget.element.querySelector<HTMLElement>('.automations-cards-unavailable .automations-manage-remotes')?.style.display,
			warning: warning.textContent,
			warningDisplay: warning.style.display,
		};
		automationService.setUnavailableProviders([]);
		const generic = { warning: warning.textContent, warningDisplay: warning.style.display };

		assert.deepStrictEqual({ remoteReplaced, generic }, {
			remoteReplaced: {
				control: '',
				warning: '',
				warningDisplay: 'none',
			},
			generic: {
				warning: 'Some automations are unavailable.',
				warningDisplay: '',
			},
		});
	});

	test('ignores disconnected GitHub Environments and excludes them from the remote count', async () => {
		const { automationService, configurationService, instantiationService, missionControlEnvironmentService, remoteAgentHostService, widget } = setup();
		for (const setting of [RemoteAgentHostsEnabledSettingId, ENVIRONMENT_PICKER_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]) {
			await configurationService.setUserConfiguration(setting, true);
		}
		const tunnel = tunnelEntry('benbox3', 'benbox3');
		const environment = githubEnvironmentEntry('CPC-bevil', 'environment');
		remoteAgentHostService.setConfiguredEntries([tunnel]);
		remoteAgentHostService.setConnections([{
			name: tunnel.name,
			address: getEntryAddress(tunnel),
			status: RemoteAgentHostConnectionStatus.connected,
		}]);
		missionControlEnvironmentService.setHosts([{
			id: 'environment',
			name: environment.name,
			kind: 'user-local',
			status: 'offline',
		}]);
		automationService.setUnavailableProviders([{
			id: providerId(environment),
			label: environment.name,
			unavailableReasonCode: 'disconnected',
		}]);
		automationService.setCatalogueState('unavailable');

		const emptyState = {
			controlDisplay: widget.element.querySelector<HTMLElement>('.automations-cards-unavailable .automations-manage-remotes')?.style.display,
			count: widget.element.querySelector('.automations-cards-unavailable .automations-manage-remotes-count')?.textContent,
			warningDisplay: widget.element.querySelector<HTMLElement>('.automations-cards-unavailable-message')?.style.display,
		};
		automationService.setAutomations([automation()]);
		const savedState = {
			bannerDisplay: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')?.style.display,
			warningDisplay: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state-message')?.style.display,
		};
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const accessibleView = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view')!;
		const accessibleProvider = disposables.add(instantiationService.invokeFunction(accessor => accessibleView.getProvider(accessor))!);
		const accessibleContent = accessibleProvider.provideContent();
		await configurationService.setUserConfiguration(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, false);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]),
			change: { keys: [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING], overrides: [] },
			affectsConfiguration: key => key === ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING,
		});

		assert.deepStrictEqual({
			emptyState, savedState, suppressedWithoutRemoteManagement: !widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')!.checkVisibility(), accessible: {
				includesEnvironment: accessibleContent.includes(environment.name),
				includesUnavailable: accessibleContent.includes('Some automations are unavailable.'),
			}
		}, {
			emptyState: {
				controlDisplay: 'none',
				count: '1/1 remotes detected',
				warningDisplay: 'none',
			},
			savedState: {
				bannerDisplay: 'none',
				warningDisplay: 'none',
			},
			suppressedWithoutRemoteManagement: true,
			accessible: {
				includesEnvironment: false,
				includesUnavailable: false,
			},
		});
	});

	test('updates Manage Remotes detected count for connection and configured-entry changes', async () => {
		const { automationService, configurationService, remoteAgentHostService, widget } = setup();
		const settings = [RemoteAgentHostsEnabledSettingId, ENVIRONMENT_PICKER_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING];
		for (const setting of settings) {
			await configurationService.setUserConfiguration(setting, true);
		}
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set(settings),
			change: { keys: settings, overrides: [] },
			affectsConfiguration: key => settings.includes(key),
		});

		const entries = Array.from({ length: 5 }, (_, index) => tunnelEntry(`Host ${index + 1}`, `host-${index + 1}`));
		const githubEnvironment = githubEnvironmentEntry('GitHub Environment', 'environment');
		const connection = (index: number, status: RemoteAgentHostConnectionStatus): IRemoteAgentHostConnectionInfo => ({
			name: entries[index].name,
			address: getEntryAddress(entries[index]),
			status,
		});

		remoteAgentHostService.setConfiguredEntries([...entries, githubEnvironment]);
		remoteAgentHostService.setConnections([
			connection(0, RemoteAgentHostConnectionStatus.connected),
			connection(1, RemoteAgentHostConnectionStatus.connected),
			connection(2, RemoteAgentHostConnectionStatus.connecting),
			connection(3, RemoteAgentHostConnectionStatus.reconnecting),
			connection(4, RemoteAgentHostConnectionStatus.disconnected),
		]);
		automationService.setUnavailableProviders([{ id: providerId(entries[0]), label: entries[0].name, unavailableReasonCode: 'disconnected' }]);
		automationService.setCatalogueState('unavailable');

		const count = widget.element.querySelector<HTMLElement>('.automations-cards-unavailable .automations-manage-remotes-count');
		const link = widget.element.querySelector<HTMLElement>('.automations-cards-unavailable .automations-manage-remotes .monaco-link');
		assert.ok(count);
		assert.ok(link);

		const snapshots: { readonly text: string; readonly ariaLabel: string | null }[] = [];
		const snapshot = () => snapshots.push({ text: count.textContent ?? '', ariaLabel: link.getAttribute('aria-label') });
		snapshot();

		remoteAgentHostService.setConnections([
			connection(0, RemoteAgentHostConnectionStatus.reconnecting),
			connection(1, RemoteAgentHostConnectionStatus.connecting),
			connection(2, RemoteAgentHostConnectionStatus.disconnected),
		]);
		snapshot();

		remoteAgentHostService.setConnections([connection(0, RemoteAgentHostConnectionStatus.connected)]);
		remoteAgentHostService.setConfiguredEntries(entries.slice(0, 4));
		snapshot();

		remoteAgentHostService.setConfiguredEntries([...entries.slice(0, 4), tunnelEntry('Host 6', 'host-6'), githubEnvironment]);
		snapshot();

		assert.deepStrictEqual(snapshots, [
			{ text: '2/5 remotes detected', ariaLabel: '2/5 remotes detected, Manage Remotes' },
			{ text: '0/5 remotes detected', ariaLabel: '0/5 remotes detected, Manage Remotes' },
			{ text: '1/4 remotes detected', ariaLabel: '1/4 remotes detected, Manage Remotes' },
			{ text: '1/5 remotes detected', ariaLabel: '1/5 remotes detected, Manage Remotes' },
		]);
	});

	test('reports Manage Remotes command failures', async () => {
		const { automationService, widget, configurationService, commandService, refreshErrors, remoteAgentHostService } = setup();
		for (const setting of [RemoteAgentHostsEnabledSettingId, ENVIRONMENT_PICKER_SETTING, ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]) {
			await configurationService.setUserConfiguration(setting, true);
		}
		const entry = tunnelEntry('Host 1', 'host-1');
		remoteAgentHostService.setConfiguredEntries([entry]);
		automationService.setUnavailableProviders([{ id: providerId(entry), label: entry.name, unavailableReasonCode: 'disconnected' }]);
		automationService.setCatalogueState('unavailable');
		const failure = new Error('Remote Environments could not be opened');
		const stubbedCommand = stub(commandService, 'executeCommand').rejects(failure);
		disposables.add(toDisposable(() => stubbedCommand.restore()));
		widget.element.querySelector<HTMLAnchorElement>('.automations-cards-unavailable .automations-manage-remotes .monaco-link')!.click();
		await Promise.resolve();
		assert.deepStrictEqual(refreshErrors, [String(failure)]);
	});

	test('hides built-in templates when saved automations become available', () => {
		const { automationService, widget } = setup();

		automationService.setAutomations([automation()]);
		automationService.setCatalogueState('ready');

		assert.deepStrictEqual({
			savedCards: widget.element.querySelectorAll('.automations-card').length,
			templatesDisplay: widget.element.querySelector<HTMLElement>('.automations-templates')?.style.display,
			builtInOpen: widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates')?.open,
		}, {
			savedCards: 1,
			templatesDisplay: 'none',
			builtInOpen: false,
		});
	});

	test('built-in templates follow the in-view creation empty state through catalogue changes', () => {
		const { automationService, widget } = setup();
		automationService.setCatalogueState('ready');
		const personal = automation();
		const shared = automation({ id: 'shared', ownership: 'repository' });
		const disabledPersonal = automation({ enabled: false });
		const disabledShared = automation({ ...shared, enabled: false });
		const catalogues = [
			[],
			[shared],
			[personal, shared],
			[shared],
			[disabledPersonal, shared],
			[disabledPersonal],
			[disabledShared],
			[],
		];

		assert.deepStrictEqual(catalogues.map(items => {
			automationService.setAutomations(items);
			const builtIn = widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates')!;
			return {
				visible: builtIn.checkVisibility(),
				expanded: builtIn.open,
				accessible: buildAutomationsAccessibleContent(items, [], 'ready').includes('\nBuilt-in Templates\n'),
			};
		}), [
			{ visible: true, expanded: true, accessible: true },
			{ visible: true, expanded: true, accessible: true },
			{ visible: false, expanded: false, accessible: false },
			{ visible: true, expanded: true, accessible: true },
			{ visible: false, expanded: false, accessible: false },
			{ visible: false, expanded: false, accessible: false },
			{ visible: true, expanded: true, accessible: true },
			{ visible: true, expanded: true, accessible: true },
		]);
	});

	test('places built-in templates before disabled shared automations and preserves focus across updates', () => {
		const { automationService, agentPluginService, widget } = setup();
		automationService.setCatalogueState('ready');
		const shared = automation({ id: 'shared', ownership: 'repository', enabled: false });
		automationService.setAutomations([shared]);
		const builtIn = widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates')!;
		const summary = builtIn.querySelector('summary')!;
		summary.focus();
		const headings = () => Array.from(widget.element.querySelectorAll('.automations-ownership-title, .automations-template-section-title'))
			.filter(element => element.checkVisibility()).map(element => element.textContent);
		const initialOrder = headings();
		automationService.setAutomations([{ ...shared, name: 'Updated shared automation' }]);
		const retainedFocus = document.activeElement === summary;
		agentPluginService.setPlugins([upcastPartial<IAgentPlugin>({
			uri: URI.file('/plugins/review'),
			label: 'Review plugin',
			enablement: constObservable(ContributionEnablementState.EnabledProfile),
			automations: constObservable([{
				uri: URI.file('/plugins/review/automations/review.automation.md'),
				blueprint: { version: 1, id: 'review', name: 'Review', description: 'Review changes.', prompt: 'Review changes.', schedule: shared.schedule },
			}]),
		})]);
		const withPlugin = headings();
		const templateSectionCount = widget.element.querySelectorAll('.automations-built-in-templates').length;
		automationService.setAutomations([]);
		const emptyOrder = headings();
		const accessible = buildAutomationsAccessibleContent([shared], [], 'ready');

		assert.deepStrictEqual({
			initialOrder, retainedFocus, withPlugin, templateSectionCount, emptyOrder,
			accessibleOrder: accessible.split('\n').filter(line => ['Your automations', 'Built-in Templates', 'Shared automations'].includes(line)),
		}, {
			initialOrder: ['Your automations', 'Built-in Templates', 'Shared automations'],
			retainedFocus: true,
			withPlugin: ['Your automations', 'Built-in Templates', 'Shared automations', 'Templates from Plugins'],
			templateSectionCount: 1,
			emptyOrder: ['Built-in Templates', 'Templates from Plugins'],
			accessibleOrder: ['Your automations', 'Built-in Templates', 'Shared automations'],
		});
	});

	for (const [index, template] of AUTOMATION_TEMPLATES.entries()) {
		test(`template '${template.name}' opens create dialog with target-less initial values`, async () => {
			const { automationDialogService, automationService, widget } = setup();
			automationService.setCatalogueState('ready');

			const templateCard = widget.element.querySelectorAll<HTMLButtonElement>('.automations-template-card')[index];
			const describedBy = templateCard?.getAttribute('aria-describedby');
			templateCard?.click();
			await Promise.resolve();

			assert.deepStrictEqual({
				dialogOptions: automationDialogService.lastOptions,
				visibleDescription: templateCard?.querySelector('.automations-template-card-prompt')?.textContent,
				accessibleDescription: describedBy ? widget.element.querySelector(`#${describedBy}`)?.textContent : undefined,
			}, {
				dialogOptions: {
					commit: automationDialogService.lastOptions?.commit,
					initialValues: {
						name: template.name,
						prompt: template.prompt,
						schedule: template.schedule,
					},
				},
				visibleDescription: template.description,
				accessibleDescription: template.description,
			});
		});
	}

	test('card keyboard focus exposes the full current prompt without changing pointer hover targets', () => {
		const shown: string[] = [];
		const focusTargets: string[] = [];
		let pointerTarget: HTMLElement | undefined;
		let hidden = 0;
		let pointerDisposed = false;
		let focusDisposed = 0;
		const hoverService: IHoverService = {
			...NullHoverService,
			setupManagedHover: (delegate, element, content, options) => {
				if (!element.classList.contains('automations-card-prompt')) {
					return NullHoverService.setupManagedHover(delegate, element, content, options);
				}
				pointerTarget = element;
				return {
					show: () => { },
					hide: () => { hidden++; },
					update: () => { },
					dispose: () => { pointerDisposed = true; },
				};
			},
			showInstantHover: options => {
				assert.ok(options.target instanceof HTMLElement);
				assert.ok(typeof options.content === 'string');
				focusTargets.push(options.target.className);
				shown.push(options.content);
				let isDisposed = false;
				return {
					get isDisposed() { return isDisposed; },
					dispose: () => {
						if (!isDisposed) {
							isDisposed = true;
							focusDisposed++;
						}
					},
				};
			},
		};
		const { automationService, widget } = setup('archive', hoverService);
		const prompt = 'Review recent changes and summarize follow-up work. '.repeat(6);
		automationService.setCatalogueState('ready');
		automationService.setAutomations([automation({ prompt })]);
		const main = widget.element.querySelector<HTMLElement>('.automations-card-main')!;
		const matches = stub(main, 'matches');
		disposables.add(toDisposable(() => matches.restore()));
		const focusVisible = matches.withArgs(':focus-visible').returns(false);
		main.dispatchEvent(new FocusEvent('focus'));
		assert.deepStrictEqual(shown, []);
		focusVisible.returns(true);
		main.dispatchEvent(new FocusEvent('focus'));
		main.dispatchEvent(new FocusEvent('blur'));
		automationService.setAutomations([automation({ prompt: `${prompt}Updated.` })]);
		main.dispatchEvent(new FocusEvent('focus'));
		main.dispatchEvent(new FocusEvent('blur'));
		widget.dispose();
		assert.deepStrictEqual({
			pointerTarget: pointerTarget?.className, focusTargets, shown, hidden, pointerDisposed, focusDisposed,
		}, {
			pointerTarget: 'automations-card-prompt',
			focusTargets: ['automations-card-prompt', 'automations-card-prompt'],
			shown: [prompt, `${prompt}Updated.`],
			hidden: 2,
			pointerDisposed: true,
			focusDisposed: 2,
		});
	});

	test('template hovers expose full text once and are disposed with the widget', () => {
		const hovers: { target: HTMLElement; content: IDelayedHoverOptions['content']; disposed: boolean }[] = [];
		const hoverService: IHoverService = {
			...NullHoverService,
			setupDelayedHover: (target, options) => {
				const entry = { target, content: (typeof options === 'function' ? options() : options).content, disposed: false };
				hovers.push(entry);
				return toDisposable(() => entry.disposed = true);
			},
		};
		const { automationService, widget } = setup('archive', hoverService);
		const beforeReady = hovers.length;
		automationService.setCatalogueState('ready');
		automationService.setAutomations([]);
		automationService.setCatalogueState('error');
		automationService.setCatalogueState('ready');
		const contents = hovers.map(hover => ({ target: hover.target.className, content: hover.content }));
		widget.dispose();

		assert.deepStrictEqual({
			beforeReady,
			contents,
			allDisposed: hovers.every(hover => hover.disposed),
		}, {
			beforeReady: AUTOMATION_TEMPLATES.length * 2,
			contents: AUTOMATION_TEMPLATES.flatMap(template => [
				{ target: 'automations-template-card-name-text', content: template.name },
				{ target: 'automations-template-card-prompt', content: template.prompt },
			]),
			allDisposed: true,
		});
	});

	test('template creation focuses the newly created automation card', async () => {
		const { automationDialogService, automationService, widget } = setup();
		const submitted: ICreateAutomationOptions = {
			name: 'Customized issue triage',
			prompt: 'Review issues assigned to this project.',
			schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 2 },
			target: { kind: 'quickChat', providerId: 'provider', sessionTypeId: 'agent' },
			enabled: true,
		};
		automationDialogService.result = { kind: 'create', value: submitted };
		automationService.setCatalogueState('ready');

		const templateCard = widget.element.querySelector<HTMLButtonElement>('.automations-template-card');
		templateCard?.focus();
		templateCard?.click();
		await timeout(0);

		assert.deepStrictEqual({
			createCalls: automationService.createCalls,
			activeElementLabel: document.activeElement?.getAttribute('aria-label'),
			templateVisible: widget.element.querySelector<HTMLElement>('.automations-templates')?.style.display,
			builtInOpen: widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates')?.open,
		}, {
			createCalls: [submitted],
			activeElementLabel: 'Edit automation Customized issue triage',
			templateVisible: 'none',
			builtInOpen: false,
		});
	});

	test('disabled template creation focuses the empty state with guidance to reveal it', async () => {
		const { widget, automationService, automationDialogService } = setup('archive', NullHoverService, undefined, hiddenDisabledStorage());
		automationService.setCatalogueState('ready');
		automationDialogService.result = { kind: 'create', value: { ...automation(), enabled: false } };
		const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card')!;
		template.focus();
		template.click();
		await timeout(0);
		const emptyButton = widget.element.querySelector<HTMLElement>('.automations-cards-scroll-content > .automations-cards-empty .monaco-button');
		assert.deepStrictEqual({
			focused: document.activeElement === emptyButton,
			description: emptyButton?.getAttribute('aria-description'),
			visible: emptyButton?.checkVisibility(),
		}, {
			focused: true,
			description: 'Disabled automations are hidden. Use View options, then Show disabled automations to reveal them.',
			visible: true,
		});
	});

	for (const catalogueState of ['loading', 'unavailable', 'error'] as const) {
		test(`creates from a template without requiring a complete ${catalogueState} catalogue`, async () => {
			const { automationDialogService, automationService, widget } = setup();
			automationService.setCatalogueState(catalogueState);
			const submitted: ICreateAutomationOptions = {
				name: 'Local review',
				prompt: 'Review the local workspace.',
				schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
				target: { kind: 'quickChat', providerId: 'local-agent-host', sessionTypeId: 'copilotcli' },
			};
			automationDialogService.result = { kind: 'create', value: submitted };
			const templates = widget.element.querySelector<HTMLElement>('.automations-templates');
			const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card');
			assert.ok(templates && template);
			const beforeCreate = {
				templatesVisible: templates.style.display === '',
				emptyClaimVisible: widget.element.querySelector<HTMLElement>('.automations-cards-empty')?.style.display === '',
				catalogueStatusVisible: widget.element.querySelector<HTMLElement>(`.automations-cards-${catalogueState}`)?.style.display === '',
			};
			template.focus();
			template.click();
			await timeout(0);

			assert.deepStrictEqual({
				beforeCreate,
				createCalls: automationService.createCalls,
				catalogueState: automationService.catalogueState.get(),
				templateDisplay: templates.style.display,
				builtInOpen: widget.element.querySelector<HTMLDetailsElement>('.automations-built-in-templates')?.open,
				cardLabel: widget.element.querySelector('.automations-card-main')?.getAttribute('aria-label'),
				warningVisible: widget.element.querySelector<HTMLElement>('.automations-cards-partial-state')?.style.display === '',
			}, {
				beforeCreate: { templatesVisible: true, emptyClaimVisible: false, catalogueStatusVisible: true },
				createCalls: [submitted],
				catalogueState,
				templateDisplay: 'none',
				builtInOpen: false,
				cardLabel: 'Edit automation Local review',
				warningVisible: catalogueState !== 'loading',
			});
		});
	}

	test('catalogue status changes preserve the focused template', () => {
		const { automationService, widget } = setup();
		const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card');
		assert.ok(template);
		template.focus();
		const states: readonly AutomationCatalogueState[] = ['unavailable', 'error', 'ready', 'loading'];
		const focusedStates = states.map(state => {
			automationService.setCatalogueState(state);
			return document.activeElement === template;
		});

		assert.deepStrictEqual(focusedStates, [true, true, true, true]);
	});

	test('state transitions preserve focus within the Automations view', () => {
		const { automationService, widget } = setup();
		const loadingCreate = widget.element.querySelector<HTMLButtonElement>('.automations-cards-loading .automations-cards-state-create-button');
		assert.ok(loadingCreate);
		loadingCreate.focus();

		const stateFocus = (['error', 'unavailable', 'ready'] as const).map(state => {
			automationService.setCatalogueState(state);
			const selector = state === 'ready' ? '.automations-cards-empty .automations-cards-create-button' : `.automations-cards-${state} .automations-cards-state-create-button`;
			return widget.element.querySelector(selector) === document.activeElement;
		});
		const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card');
		assert.ok(template);
		template.focus();
		automationService.setAutomations([automation()]);
		const afterPopulated = document.activeElement?.getAttribute('aria-label');
		automationService.setCatalogueState('unavailable');
		automationService.setAutomations([]);

		assert.deepStrictEqual({
			stateFocus,
			afterPopulated,
			afterRemoval: widget.element.querySelector('.automations-cards-unavailable .automations-cards-state-create-button') === document.activeElement,
		}, {
			stateFocus: [true, true, true],
			afterPopulated: 'Edit automation Daily review',
			afterRemoval: true,
		});
	});

	test('repeated empty updates retain the focused template', () => {
		const { automationService, widget } = setup();
		automationService.setCatalogueState('ready');
		const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card');
		assert.ok(template);
		template.focus();
		automationService.setAutomations([]);
		automationService.setAutomations([]);

		assert.strictEqual(document.activeElement, template);
	});

	test('state changes do not move focus from another view', () => {
		const { automationService, widget } = setup();
		const outside = document.createElement('button');
		document.body.append(outside);
		disposables.add(toDisposable(() => outside.remove()));
		outside.focus();
		automationService.setCatalogueState('unavailable');
		automationService.setCatalogueState('error');
		automationService.setCatalogueState('ready');
		automationService.setAutomations([automation()]);

		assert.deepStrictEqual({
			focusUnchanged: document.activeElement === outside,
			cards: widget.element.querySelectorAll('.automations-card-main').length,
		}, { focusUnchanged: true, cards: 1 });
	});

	for (const focusAction of ['stay', 'leave-and-return', 'navigate'] as const) {
		test(`delayed creation respects focus ownership: ${focusAction}`, async () => {
			const { automationDialogService, automationService, widget } = setup();
			automationService.publishCreates = false;
			automationDialogService.result = {
				kind: 'create',
				value: {
					name: 'Delayed automation',
					prompt: 'Publish later.',
					schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
					target: { kind: 'quickChat', providerId: 'provider', sessionTypeId: 'agent' },
				},
			};
			automationService.setCatalogueState('ready');
			const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card');
			assert.ok(template);
			template.focus();
			template.click();
			await timeout(0);

			if (focusAction === 'leave-and-return') {
				const outside = document.createElement('button');
				document.body.append(outside);
				disposables.add(toDisposable(() => outside.remove()));
				moveFocus(template, outside);
				await timeout(0);
				widget.focus();
			} else if (focusAction === 'navigate') {
				dispatchKeydown(template, { key: 'Tab', code: 'Tab', keyCode: 9 });
				widget.focus();
			}
			const created = automationService.createdAutomation;
			assert.ok(created);
			automationService.setAutomations([automation(), created]);

			assert.strictEqual(
				document.activeElement,
				focusAction === 'stay'
					? widget.element.querySelector('[aria-label="Edit automation Delayed automation"]')
					: widget.element,
			);
		});
	}

	test('creating an automation expands its collapsed ownership section before focusing it', async () => {
		const { automationDialogService, automationService, widget } = setup();
		automationService.publishCreates = false;
		automationDialogService.result = {
			kind: 'create',
			value: {
				name: 'Created automation',
				prompt: 'Publish later.',
				schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
				target: { kind: 'quickChat', providerId: 'provider', sessionTypeId: 'agent' },
			},
		};
		automationService.setCatalogueState('ready');
		const shared = automation({ ownership: 'repository' });
		automationService.setAutomations([shared]);
		const section = widget.element.querySelector<HTMLDetailsElement>('.automations-ownership-section');
		const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card');
		assert.ok(section);
		assert.ok(template);
		template.closest<HTMLDetailsElement>('details')!.open = true;
		section.open = false;
		template.focus();
		template.click();
		await timeout(0);
		const created = automationService.createdAutomation;
		assert.ok(created);
		automationService.setAutomations([shared, created]);
		assert.deepStrictEqual({
			expanded: section.open,
			focused: document.activeElement?.getAttribute('aria-label'),
		}, { expanded: true, focused: 'Edit automation Created automation' });
	});

	test('removing a focused card expands the collapsed fallback ownership section', () => {
		const { automationService, widget } = setup();
		const personal = automation({ id: 'personal', name: 'Personal' });
		const repository = automation({ id: 'repository', name: 'Repository', ownership: 'repository' });
		automationService.setAutomations([personal, repository]);
		const sections = widget.element.querySelectorAll<HTMLDetailsElement>('.automations-ownership-section');
		const personalCard = widget.element.querySelector<HTMLButtonElement>('[aria-label="Edit automation Personal"]');
		assert.strictEqual(sections.length, 2);
		assert.ok(personalCard);
		sections[1].open = false;
		personalCard.focus();
		automationService.setAutomations([repository]);
		assert.deepStrictEqual({
			expanded: sections[1].open,
			focused: document.activeElement?.getAttribute('aria-label'),
		}, { expanded: true, focused: 'Edit automation Repository' });
	});

	test('a pending create cannot re-arm focus after the user leaves and returns', async () => {
		const { automationDialogService, automationService, widget } = setup();
		const createStarted = new DeferredPromise<void>();
		const completeCreate = new DeferredPromise<void>();
		automationService.beforeCreate = async () => {
			await createStarted.complete();
			await completeCreate.p;
		};
		automationService.publishCreates = false;
		automationDialogService.result = {
			kind: 'create',
			value: {
				name: 'Slow create',
				prompt: 'Finish later.',
				schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
				target: { kind: 'quickChat', providerId: 'provider', sessionTypeId: 'agent' },
			},
		};
		automationService.setCatalogueState('ready');
		const template = widget.element.querySelector<HTMLButtonElement>('.automations-template-card');
		assert.ok(template);
		template.focus();
		template.click();
		await createStarted.p;
		const outside = document.createElement('button');
		document.body.append(outside);
		disposables.add(toDisposable(() => outside.remove()));
		moveFocus(template, outside);
		await timeout(0);
		widget.focus();
		await completeCreate.complete();
		await timeout(0);
		const created = automationService.createdAutomation;
		assert.ok(created);
		automationService.setAutomations([created]);

		assert.strictEqual(document.activeElement, widget.element);
	});

	test('template creation honors automations being disabled while the dialog is open', async () => {
		const { automationDialogService, automationService, configurationService, dialogService, widget } = setup();
		automationDialogService.result = {
			kind: 'create',
			value: {
				name: 'Issue triage',
				prompt: 'Review issues.',
				schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0 },
				target: { kind: 'quickChat', providerId: 'provider', sessionTypeId: 'agent' },
			},
		};
		automationDialogService.beforeReturn = () => configurationService.setUserConfiguration('chat.automations.enabled', false);
		automationService.setCatalogueState('ready');

		widget.element.querySelector<HTMLButtonElement>('.automations-template-card')?.click();
		await automationDialogService.commitFailed.p;

		assert.deepStrictEqual({
			info: dialogService.infos,
			inlineErrors: automationDialogService.commitErrors,
			createCalls: automationService.createCalls,
		}, {
			info: [],
			inlineErrors: ['Automations were disabled before the change could be saved.'],
			createCalls: [],
		});
	});

	test('clicking the card opens edit without intercepting Run now or More Actions clicks', async () => {
		const { automationDialogService, automationService, contextMenuService, runner, widget } = setup();
		const item = automation();
		automationService.setAutomations([item]);

		widget.element.querySelector<HTMLElement>('.automations-card')?.click();
		await Promise.resolve();
		const runButton = widget.element.querySelector<HTMLButtonElement>('.automations-card-run-button');
		assert.ok(runButton);
		runButton.click();
		getMoreActionsButton(widget).click();
		await Promise.resolve();

		assert.deepStrictEqual({
			showCalls: automationDialogService.showCalls,
			existing: automationDialogService.lastOptions?.existing,
			runCalls: runner.runCalls,
			menuId: contextMenuService.menuDelegate?.menuId,
		}, {
			showCalls: 1,
			existing: item,
			runCalls: 1,
			menuId: AgentsWindowMenus.AutomationCardContext,
		});
	});

	test('card right-click no longer opens the Automation actions menu', () => {
		const { automationService, contextMenuService, widget } = setup();
		automationService.setAutomations([automation()]);
		const card = widget.element.querySelector<HTMLElement>('.automations-card');
		assert.ok(card);

		dispatchContextMenu(card);

		assert.strictEqual(contextMenuService.menuDelegate, undefined);
	});

	test('More Actions opens the Automation menu with the current Automation and scoped context', () => {
		const { automationService, contextKeyService, contextMenuService, instantiationService, widget } = setup();
		automationService.canDelete = false;
		const source = automation();
		const current = automation({ name: 'Current daily review', enabled: false });
		automationService.setAutomations([source]);
		automationService.setAutomations([current]);
		const moreActionsButton = getMoreActionsButton(widget);

		const delegate = openAutomationCardMenu(widget, contextMenuService);
		const menuActions = instantiationService.get(IMenuService).getMenuActions(
			AgentsWindowMenus.AutomationCardContext,
			delegate.contextKeyService ?? contextKeyService,
			delegate.menuActionOptions,
		).flatMap(([, actions]) => actions);
		const actions = moreActionsButton.closest('.automations-card-actions');
		const openState = {
			ariaExpanded: moreActionsButton.getAttribute('aria-expanded'),
			menuOpen: actions?.classList.contains('menu-open'),
		};
		delegate.onHide?.(false);

		assert.deepStrictEqual({
			menuId: delegate.menuId,
			shouldForwardArgs: delegate.menuActionOptions?.shouldForwardArgs,
			argument: delegate.menuActionOptions?.arg,
			anchor: delegate.getAnchor(),
			actions: menuActions.map(action => ({ id: action.id, enabled: action.enabled })),
			openState,
			closedState: {
				ariaExpanded: moreActionsButton.getAttribute('aria-expanded'),
				menuOpen: actions?.classList.contains('menu-open'),
			},
		}, {
			menuId: AgentsWindowMenus.AutomationCardContext,
			shouldForwardArgs: true,
			argument: current,
			anchor: moreActionsButton,
			actions: [
				{ id: 'sessions.automations.enable', enabled: true },
				{ id: 'sessions.automations.duplicate', enabled: true },
				{ id: 'sessions.automations.export', enabled: true },
				{ id: 'sessions.automations.delete', enabled: false },
			],
			openState: {
				ariaExpanded: 'true',
				menuOpen: true,
			},
			closedState: {
				ariaExpanded: 'false',
				menuOpen: false,
			},
		});
	});

	test('More Actions offers Open on GitHub only for external definitions and opens the current definition', async () => {
		const { automationService, contextKeyService, contextMenuService, instantiationService, widget, opened, dialogService } = setup();
		const id = 'sessions.automations.openOnGitHub';
		const source = automation({ externalResource: URI.parse('https://github.com/owner/private/agents/automations/one'), enabled: false });
		automationService.setAutomations([source]);
		const menu = () => {
			const delegate = openAutomationCardMenu(widget, contextMenuService);
			const actions = instantiationService.get(IMenuService).getMenuActions(
				AgentsWindowMenus.AutomationCardContext, delegate.contextKeyService ?? contextKeyService, delegate.menuActionOptions,
			).flatMap(([, actions]) => actions);
			delegate.onHide?.(false);
			return actions.find(action => action.id === id);
		};
		const externalAction = menu();
		const updated = { ...source, externalResource: URI.parse('https://github.com/owner/private/agents/automations/two') };
		automationService.setAutomations([updated]);
		const command = CommandsRegistry.getCommand(id)!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		automationService.setAutomations([automation()]);
		const localAction = menu();
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		assert.deepStrictEqual({
			external: externalAction?.enabled, local: localAction, opened,
			error: dialogService.errors,
		}, {
			external: true, local: undefined, opened: [updated.externalResource.toString()],
			error: [{ message: 'Failed to open the automation on GitHub.', detail: 'This automation is no longer available on GitHub.' }],
		});
	});

	test('duplicate action opens create mode seeded with all editable fields', async () => {
		const { automationDialogService, automationService, contextKeyService, contextMenuService, instantiationService, widget } = setup();
		const source = automation({
			name: 'Daily review',
			prompt: 'Review all open issues',
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
			schedule: { interval: 'weekly', scheduleHour: 9, scheduleMinute: 30, scheduleDay: 1 },
			target: { kind: 'quickChat', providerId: 'provider', sessionTypeId: 'agent' },
			sessionTemplate: {
				modelId: 'model',
				agent: { uri: 'file:///agents/reviewer.agent.md' },
				config: {
					mode: 'agent',
					autoApprove: 'autopilot',
					providerOption: true,
				},
			},
			enabled: false,
		});
		automationService.setAutomations([source]);
		automationService.setRuns([run()]);

		const delegate = openAutomationCardMenu(widget, contextMenuService);
		assert.strictEqual(delegate.menuId, AgentsWindowMenus.AutomationCardContext);
		assert.strictEqual(delegate.menuActionOptions?.arg, source);
		const menuActions = instantiationService.get(IMenuService).getMenuActions(
			AgentsWindowMenus.AutomationCardContext,
			delegate.contextKeyService ?? contextKeyService,
			delegate.menuActionOptions,
		).flatMap(([, actions]) => actions);
		assert.deepStrictEqual(menuActions.map(action => ({ id: action.id, enabled: action.enabled })), [
			{ id: 'sessions.automations.enable', enabled: true },
			{ id: 'sessions.automations.removeLimits', enabled: true },
			{ id: 'sessions.automations.duplicate', enabled: true },
			{ id: 'sessions.automations.export', enabled: true },
			{ id: 'sessions.automations.delete', enabled: true },
		]);
		const command = CommandsRegistry.getCommand('sessions.automations.duplicate');
		assert.ok(command);
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));

		assert.deepStrictEqual({
			dialogOptions: automationDialogService.lastOptions,
			createCalls: automationService.createCalls,
			automationNames: automationService.automations.get().map(item => item.name),
			runCount: automationService.runs.get().length,
		}, {
			dialogOptions: {
				commit: automationDialogService.lastOptions?.commit,
				initialValues: {
					name: 'Daily review Copy',
					prompt: 'Review all open issues',
					disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }],
					schedule: source.schedule,
					target: source.target,
					sessionTemplate: source.sessionTemplate,
					enabled: false,
				},
			},
			createCalls: [],
			automationNames: ['Daily review'],
			runCount: 1,
		});
	});

	test('duplicate allows custom interval schedules but redirects event triggers to GitHub', async () => {
		const intervalContext = setup();
		const command = CommandsRegistry.getCommand('sessions.automations.duplicate');
		assert.ok(command);
		const interval = automation({
			schedule: { ...hourly(), interval: 'custom' },
			cloudTrigger: { triggers: { interval: { types: ['future'] } } },
		});
		await intervalContext.instantiationService.invokeFunction(accessor => command.handler(accessor, interval));

		const eventContext = setup();
		const event = automation({
			schedule: { ...hourly(), interval: 'custom' },
			cloudTrigger: { triggers: { pull_request_future: { types: ['future'] } } },
		});
		await eventContext.instantiationService.invokeFunction(accessor => command.handler(accessor, event));

		assert.deepStrictEqual({
			intervalDialog: !!intervalContext.automationDialogService.lastOptions,
			eventDialog: !!eventContext.automationDialogService.lastOptions,
			eventError: eventContext.dialogService.errors,
		}, {
			intervalDialog: true,
			eventDialog: false,
			eventError: [{
				message: 'Failed to duplicate automation.',
				detail: 'Duplicate event-triggered automations on GitHub to preserve their complete configuration.',
			}],
		});
	});

	test('duplicate creates the automation with values submitted from the dialog', async () => {
		const { automationDialogService, automationService, instantiationService } = setup();
		const source = automation({ name: 'Daily review' });
		const existingCopy = automation({ id: 'copy', name: 'Daily review Copy' });
		automationService.setAutomations([source, existingCopy]);
		const submitted: ICreateAutomationOptions = {
			name: 'Customized copy',
			prompt: 'Customized prompt',
			schedule: { interval: 'hourly', scheduleHour: 10, scheduleMinute: 15, scheduleDay: 2 },
			target: { kind: 'quickChat', providerId: 'provider', sessionTypeId: 'agent' },
			modelId: 'custom-model',
			mode: 'ask',
			permissionLevel: 'default',
			enabled: true,
		};
		automationDialogService.result = { kind: 'create', value: submitted };
		const command = CommandsRegistry.getCommand('sessions.automations.duplicate');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));

		assert.deepStrictEqual({
			initialName: automationDialogService.lastOptions?.initialValues?.name,
			createCalls: automationService.createCalls,
			createdNames: automationService.automations.get().map(item => item.name),
		}, {
			initialName: 'Daily review Copy 2',
			createCalls: [submitted],
			createdNames: ['Customized copy', 'Daily review', 'Daily review Copy'],
		});
	});

	test('duplicate preserves legacy flat configuration when no session template exists', async () => {
		const { automationDialogService, automationService, instantiationService } = setup();
		const source = automation({
			name: 'Legacy review',
			sessionTemplate: undefined,
			modelId: 'legacy-model',
			mode: 'ask',
			permissionLevel: 'autopilot',
		});
		automationService.setAutomations([source]);
		const command = CommandsRegistry.getCommand('sessions.automations.duplicate');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));

		assert.deepStrictEqual(automationDialogService.lastOptions?.initialValues, {
			name: 'Legacy review Copy',
			prompt: source.prompt,
			schedule: source.schedule,
			target: source.target,
			modelId: 'legacy-model',
			mode: 'ask',
			permissionLevel: 'autopilot',
			enabled: source.enabled,
		});
	});

	test('duplicate preserves the source ownership', async () => {
		const initialOwnership = async (ownership: IAutomationDescriptor['ownership']) => {
			const { automationDialogService, automationService, instantiationService } = setup();
			const source = automation({ ownership });
			automationService.setAutomations([source]);
			const command = CommandsRegistry.getCommand('sessions.automations.duplicate');
			assert.ok(command);
			await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
			return automationDialogService.lastOptions?.initialValues?.ownership;
		};

		assert.deepStrictEqual({
			repository: await initialOwnership('repository'),
			user: await initialOwnership('user'),
			legacy: await initialOwnership(undefined),
		}, {
			repository: 'repository',
			user: 'user',
			legacy: undefined,
		});
	});

	test('duplicate dialog failures are logged and reported to the user', async () => {
		const { automationDialogService, automationService, dialogService, instantiationService, logService } = setup();
		const source = automation();
		const error = new Error('dialog failed');
		automationDialogService.error = error;
		automationService.setAutomations([source]);
		const command = CommandsRegistry.getCommand('sessions.automations.duplicate');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		await dialogService.errorCalled.p;

		assert.deepStrictEqual({
			createCalls: automationService.createCalls,
			loggedErrors: logService.errors,
			dialogErrors: dialogService.errors,
		}, {
			createCalls: [],
			loggedErrors: [{
				message: '[Automations] Failed to duplicate automation',
				args: [error],
			}],
			dialogErrors: [{
				message: 'Failed to duplicate automation.',
				detail: 'dialog failed',
			}],
		});
	});

	test('duplicate creation failures stay in the automation dialog', async () => {
		const { automationDialogService, automationService, contextKeyService, contextMenuService, dialogService, instantiationService, logService, widget } = setup();
		const source = automation();
		const error = new Error('create failed');
		automationService.createError = error;
		automationDialogService.result = {
			kind: 'create',
			value: {
				name: 'Daily review Copy',
				prompt: source.prompt,
				schedule: source.schedule,
				target: source.target,
				modelId: source.modelId,
				mode: source.mode,
				permissionLevel: source.permissionLevel,
				enabled: source.enabled,
			},
		};
		automationService.setAutomations([source]);

		const delegate = openAutomationCardMenu(widget, contextMenuService);
		const duplicateActions = instantiationService.get(IMenuService).getMenuActions(
			AgentsWindowMenus.AutomationCardContext,
			delegate.contextKeyService ?? contextKeyService,
			delegate.menuActionOptions,
		).flatMap(([, actions]) => actions);
		assert.deepStrictEqual(duplicateActions.map(action => action.id), ['sessions.automations.disable', 'sessions.automations.duplicate', 'sessions.automations.export', 'sessions.automations.delete']);
		const command = CommandsRegistry.getCommand('sessions.automations.duplicate');
		assert.ok(command);
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		await automationDialogService.commitFailed.p;

		assert.deepStrictEqual({
			loggedErrors: logService.errors,
			dialogErrors: dialogService.errors,
			inlineErrors: automationDialogService.commitErrors,
		}, {
			loggedErrors: [],
			dialogErrors: [],
			inlineErrors: ['create failed'],
		});
	});

	test('event-triggered automations do not offer Duplicate', () => {
		const { automationService, contextKeyService, contextMenuService, instantiationService, widget } = setup();
		const menuActions = (item: IAutomationDescriptor) => {
			automationService.setAutomations([item]);
			const delegate = openAutomationCardMenu(widget, contextMenuService);
			return instantiationService.get(IMenuService).getMenuActions(
				AgentsWindowMenus.AutomationCardContext,
				delegate.contextKeyService ?? contextKeyService,
				delegate.menuActionOptions,
			).flatMap(([, actions]) => actions).map(action => action.id);
		};
		const scheduled = menuActions(automation({ cloudTrigger: { triggers: {} }, ownership: 'user' }));
		const eventTriggered = menuActions(automation({
			schedule: { ...hourly(), interval: 'custom', timeZone: 'UTC' },
			cloudTrigger: { triggers: { issue_labeled: { types: ['labeled'] } } },
			ownership: 'user',
		}));

		assert.deepStrictEqual({
			scheduled: scheduled.includes('sessions.automations.duplicate'),
			eventTriggered: eventTriggered.includes('sessions.automations.duplicate'),
		}, { scheduled: true, eventTriggered: false });
	});

	test('cloud automations do not offer Export', () => {
		const { automationService, contextKeyService, contextMenuService, instantiationService, widget } = setup();
		const menuActions = (item: IAutomationDescriptor) => {
			automationService.setAutomations([item]);
			const delegate = openAutomationCardMenu(widget, contextMenuService);
			return instantiationService.get(IMenuService).getMenuActions(
				AgentsWindowMenus.AutomationCardContext,
				delegate.contextKeyService ?? contextKeyService,
				delegate.menuActionOptions,
			).flatMap(([, actions]) => actions).map(action => action.id);
		};
		const local = menuActions(automation());
		const cloud = menuActions(automation({ cloudTrigger: { triggers: {} }, ownership: 'user' }));

		assert.deepStrictEqual({
			local: local.includes('sessions.automations.export'),
			cloud: cloud.includes('sessions.automations.export'),
		}, { local: true, cloud: false });
	});

	test('Enable and Disable are the first menu action and toggle with Automation state', async () => {
		const { automationService, contextKeyService, contextMenuService, instantiationService, widget } = setup();
		const source = automation();
		automationService.setAutomations([source]);
		const getMenuActions = () => {
			const delegate = openAutomationCardMenu(widget, contextMenuService);
			return instantiationService.get(IMenuService).getMenuActions(
				AgentsWindowMenus.AutomationCardContext,
				delegate.contextKeyService ?? contextKeyService,
				delegate.menuActionOptions,
			).flatMap(([, actions]) => actions);
		};
		const disableCommand = CommandsRegistry.getCommand('sessions.automations.disable');
		const enableCommand = CommandsRegistry.getCommand('sessions.automations.enable');
		assert.ok(disableCommand);
		assert.ok(enableCommand);

		const enabledMenuActions = getMenuActions().map(action => action.id);
		await instantiationService.invokeFunction(accessor => disableCommand.handler(accessor, source));
		const disabledAutomation = automationService.automations.get()[0];
		const disabledMenuActions = getMenuActions().map(action => action.id);
		await instantiationService.invokeFunction(accessor => enableCommand.handler(accessor, disabledAutomation));

		assert.deepStrictEqual({
			enabledMenuActions,
			disabledMenuActions,
			updateCalls: automationService.guardedUpdateCalls,
			automationEnabled: automationService.automations.get()[0].enabled,
		}, {
			enabledMenuActions: ['sessions.automations.disable', 'sessions.automations.duplicate', 'sessions.automations.export', 'sessions.automations.delete'],
			disabledMenuActions: ['sessions.automations.enable', 'sessions.automations.duplicate', 'sessions.automations.export', 'sessions.automations.delete'],
			updateCalls: [
				{ id: source.id, patch: { enabled: false }, expected: source },
				{ id: source.id, patch: { enabled: true }, expected: disabledAutomation },
			],
			automationEnabled: true,
		});
	});

	test('Enable confirms removal of an expired end date and respects cancellation', async () => {
		const { automationService, dialogService, instantiationService } = setup();
		const source = automation({
			enabled: false,
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: '2000-01-01T00:00:00Z' }],
		});
		automationService.setAutomations([source]);
		const command = CommandsRegistry.getCommand('sessions.automations.enable')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		assert.deepStrictEqual({
			message: dialogService.confirmations[0].message,
			detail: dialogService.confirmations[0].detail,
			primaryButton: dialogService.confirmations[0].primaryButton,
			updates: automationService.guardedUpdateCalls,
		}, {
			message: 'This automation has expired',
			detail: 'The expiration date has passed for this automation. Ask in chat to change the date, or remove it to reenable it.',
			primaryButton: 'Remove expiration and enable',
			updates: [],
		});
		dialogService.confirmResult = { confirmed: true };
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		assert.deepStrictEqual({
			updates: automationService.guardedUpdateCalls,
			enabled: automationService.getAutomation(source.id)?.enabled,
			conditions: automationService.getAutomation(source.id)?.disableConditions,
		}, {
			updates: [{ id: source.id, patch: { enabled: true, disableConditions: [] }, expected: source }],
			enabled: true,
			conditions: [],
		});
	});

	test('removing expiration preserves host-owned caps and announces the authoritative state', async () => {
		const { automationService, dialogService, instantiationService } = setup();
		const ariaHost = document.createElement('div');
		document.body.appendChild(ariaHost);
		disposables.add(toDisposable(() => ariaHost.remove()));
		setARIAContainer(ariaHost);
		const source = automation({
			enabled: false,
			disableConditions: [
				{ kind: AutomationDisableConditionKind.AfterRuns, max: 5 },
				{ kind: AutomationDisableConditionKind.AfterDate, date: '2000-01-01T00:00:00Z' },
			],
		});
		automationService.setAutomations([source]);
		const retainedConditions = [{ kind: AutomationDisableConditionKind.AfterRuns, max: 5 }] as const;
		automationService.updateResult = { kind: 'updated', automation: { ...source, disableConditions: retainedConditions } };
		dialogService.confirmResult = { confirmed: true };
		const command = CommandsRegistry.getCommand('sessions.automations.enable')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		assert.deepStrictEqual({
			status: ariaHost.textContent,
			enabled: automationService.getAutomation(source.id)?.enabled,
			updates: automationService.guardedUpdateCalls,
		}, {
			status: `Automation ${source.name} remains disabled.`, enabled: false,
			updates: [{ id: source.id, patch: { enabled: true, disableConditions: retainedConditions }, expected: source }],
		});
	});

	test('removing expiration and enabling rejects stale state without changing the automation', async () => {
		const { automationService, dialogService, instantiationService } = setup();
		const source = automation({
			enabled: false,
			disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate, date: '2000-01-01T00:00:00Z' }],
		});
		const current = { ...source, prompt: 'Updated by another client' };
		automationService.setAutomations([current]);
		automationService.updateResult = { kind: 'conflict', current };
		dialogService.confirmResult = { confirmed: true };
		const command = CommandsRegistry.getCommand('sessions.automations.enable')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		assert.deepStrictEqual({
			automation: automationService.getAutomation(source.id),
			errors: dialogService.errors,
		}, {
			automation: current,
			errors: [{
				message: 'Failed to enable automation.',
				detail: 'This automation changed before it could be enabled. Try again.',
			}],
		});
	});

	test('Remove end date visibility follows saved conditions, feature enablement and update capability', () => {
		const { automationService, contextKeyService, contextMenuService, instantiationService, widget } = setup();
		const cap = { kind: AutomationDisableConditionKind.AfterRuns as const, max: 5 };
		const date = { kind: AutomationDisableConditionKind.AfterDate as const, date: '2000-01-01T00:00:00Z' };
		const states = [
			{ conditions: undefined, enabled: true, canUpdate: true, aiEnabled: true },
			{ conditions: [], enabled: true, canUpdate: true, aiEnabled: true },
			{ conditions: [cap], enabled: true, canUpdate: true, aiEnabled: true },
			{ conditions: [date], enabled: false, canUpdate: true, aiEnabled: true },
			{ conditions: [cap, date], enabled: false, canUpdate: false, aiEnabled: true },
			{ conditions: [date], enabled: true, canUpdate: true, aiEnabled: false },
		];
		const actions = states.map(state => {
			automationService.canUpdate = state.canUpdate;
			ChatContextKeys.enabled.bindTo(contextKeyService).set(state.aiEnabled);
			automationService.setAutomations([automation({ enabled: state.enabled, disableConditions: state.conditions })]);
			const delegate = openAutomationCardMenu(widget, contextMenuService);
			const action = instantiationService.get(IMenuService).getMenuActions(
				AgentsWindowMenus.AutomationCardContext, delegate.contextKeyService ?? contextKeyService, delegate.menuActionOptions,
			).flatMap(([, items]) => items).find(item => item.id === 'sessions.automations.removeLimits');
			delegate.onHide?.(false);
			return action ? { label: action.label, enabled: action.enabled } : undefined;
		});
		assert.deepStrictEqual(actions, [undefined, undefined, undefined, { label: 'Remove end date', enabled: true }, { label: 'Remove end date', enabled: false }, undefined]);
	});

	for (const enabled of [true, false]) {
		test(`Remove end date clears the end date without changing enabled=${enabled} or other fields`, async () => {
			const { automationService, instantiationService, widget, contextMenuService, contextKeyService } = setup();
			const source = automation({
				enabled,
				modelId: 'test-model',
				mode: 'agent',
				permissionLevel: 'default',
				disableConditions: [
					{ kind: AutomationDisableConditionKind.AfterRuns, max: 5 },
					{ kind: AutomationDisableConditionKind.AfterDate, date: '2000-01-01T00:00:00Z' },
				],
			});
			automationService.setAutomations([source]);
			const delegate = openAutomationCardMenu(widget, contextMenuService);
			const action = instantiationService.get(IMenuService).getMenuActions(
				AgentsWindowMenus.AutomationCardContext, delegate.contextKeyService ?? contextKeyService, delegate.menuActionOptions,
			).flatMap(([, items]) => items).find(item => item.id === 'sessions.automations.removeLimits')!;
			assert.ok(action.enabled);
			const command = CommandsRegistry.getCommand(action.id)!;
			await instantiationService.invokeFunction(accessor => command.handler(accessor, delegate.menuActionOptions?.arg));
			const updated = automationService.getAutomation(source.id)!;
			assert.deepStrictEqual({
				label: action.label,
				mutations: automationService.guardedUpdateCalls,
				definition: { ...updated, updatedAt: source.updatedAt },
				scheduleHasEndDate: widget.element.querySelector<HTMLElement>('.automations-card-schedule')?.textContent?.includes('until') === true,
			}, {
				label: 'Remove end date',
				mutations: [{ id: source.id, patch: { disableConditions: [{ kind: AutomationDisableConditionKind.AfterRuns, max: 5 }] }, expected: source }],
				definition: { ...source, disableConditions: [{ kind: AutomationDisableConditionKind.AfterRuns, max: 5 }] },
				scheduleHasEndDate: false,
			});
		});
	}

	test('Remove end date reports stale state and unavailable features without clearing conditions', async () => {
		const { automationService, configurationService, instantiationService, dialogService, logService } = setup();
		const source = automation({ disableConditions: [{ kind: AutomationDisableConditionKind.AfterDate as const, date: '2099-01-01T00:00:00Z' }] });
		automationService.setAutomations([source]);
		const command = CommandsRegistry.getCommand('sessions.automations.removeLimits')!;
		automationService.updateResult = { kind: 'conflict', current: source };
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		const mutationsAfterConflict = automationService.guardedUpdateCalls.length;
		automationService.canUpdate = false;
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		automationService.canUpdate = true;
		await configurationService.setUserConfiguration(CHAT_AUTOMATIONS_ENABLED_SETTING, false);
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		assert.deepStrictEqual({
			mutationsAfterConflict, finalMutations: automationService.guardedUpdateCalls.length,
			errorCount: dialogService.errors.length, loggedCount: logService.errors.length,
			conditions: automationService.getAutomation(source.id)?.disableConditions,
			featureWarnings: dialogService.infos.length,
		}, {
			mutationsAfterConflict: 1, finalMutations: 1, errorCount: 1, loggedCount: 1,
			conditions: source.disableConditions, featureWarnings: 1,
		});
	});

	test('Enable and Disable are unavailable when updates are unsupported', async () => {
		const { automationService, contextKeyService, contextMenuService, instantiationService, widget } = setup();
		automationService.canUpdate = false;
		const enabledAutomation = automation();
		const disabledAutomation = automation({ enabled: false });
		const getFirstAction = () => {
			const delegate = openAutomationCardMenu(widget, contextMenuService);
			return instantiationService.get(IMenuService).getMenuActions(
				AgentsWindowMenus.AutomationCardContext,
				delegate.contextKeyService ?? contextKeyService,
				delegate.menuActionOptions,
			).flatMap(([, actions]) => actions)[0];
		};
		automationService.setAutomations([enabledAutomation]);
		const disableAction = getFirstAction();
		automationService.setAutomations([disabledAutomation]);
		const enableAction = getFirstAction();
		const disableCommand = CommandsRegistry.getCommand('sessions.automations.disable');
		const enableCommand = CommandsRegistry.getCommand('sessions.automations.enable');
		assert.ok(disableCommand);
		assert.ok(enableCommand);
		await instantiationService.invokeFunction(accessor => disableCommand.handler(accessor, enabledAutomation));
		await instantiationService.invokeFunction(accessor => enableCommand.handler(accessor, disabledAutomation));

		assert.deepStrictEqual({
			disableAction: { id: disableAction?.id, enabled: disableAction?.enabled },
			enableAction: { id: enableAction?.id, enabled: enableAction?.enabled },
			updateCalls: automationService.guardedUpdateCalls,
		}, {
			disableAction: { id: 'sessions.automations.disable', enabled: false },
			enableAction: { id: 'sessions.automations.enable', enabled: false },
			updateCalls: [],
		});
	});

	test('disabling a shared automation warns that the change affects other users', async () => {
		const { automationService, dialogService, instantiationService } = setup();
		const source = automation({ ownership: 'repository' });
		automationService.setAutomations([source]);
		const command = CommandsRegistry.getCommand('sessions.automations.disable');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		dialogService.confirmResult = { confirmed: true };
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));

		assert.deepStrictEqual({
			confirmations: dialogService.confirmations,
			updateCalls: automationService.guardedUpdateCalls,
		}, {
			confirmations: [{
				type: 'warning',
				message: 'Disable automation "Daily review"?',
				detail: 'WARNING: This is a shared automation, this will disable it for everyone in this repository.',
				primaryButton: 'Disable',
			}, {
				type: 'warning',
				message: 'Disable automation "Daily review"?',
				detail: 'WARNING: This is a shared automation, this will disable it for everyone in this repository.',
				primaryButton: 'Disable',
			}],
			updateCalls: [{ id: source.id, patch: { enabled: false }, expected: source }],
		});

	});

	test('keeping a scheduled chat at the cancellation prompt leaves delivery enabled', async () => {
		const { automationService, dialogService, instantiationService } = setup();
		const source = automation({ purpose: 'scheduledChat', schedule: { interval: 'once', runAt: '2027-01-01T10:00:00Z', scheduleDay: 0, scheduleHour: 0, scheduleMinute: 0 } });
		automationService.setAutomations([source]);
		const command = CommandsRegistry.getCommand('sessions.automations.disable')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		assert.deepStrictEqual({
			keep: dialogService.confirmations[0]?.cancelButton,
			updates: automationService.guardedUpdateCalls,
		}, { keep: 'Keep Scheduled', updates: [] });
	});

	test('disable conflicts are logged and reported to the user', async () => {
		const { automationService, dialogService, instantiationService, logService } = setup();
		const source = automation();
		automationService.setAutomations([source]);
		automationService.updateResult = { kind: 'conflict', current: automation({ prompt: 'Changed' }) };
		const command = CommandsRegistry.getCommand('sessions.automations.disable');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		await dialogService.errorCalled.p;

		assert.deepStrictEqual({
			automationEnabled: automationService.automations.get()[0].enabled,
			loggedErrors: logService.errors.map(entry => entry.message),
			dialogErrors: dialogService.errors,
		}, {
			automationEnabled: true,
			loggedErrors: ['[Automations] Failed to disable automation'],
			dialogErrors: [{
				message: 'Failed to disable automation.',
				detail: 'This automation changed before it could be disabled. Try again.',
			}],
		});
	});

	test('disable reports when the automation was deleted concurrently', async () => {
		const { automationService, dialogService, instantiationService } = setup();
		const source = automation();
		automationService.setAutomations([source]);
		automationService.updateResult = { kind: 'conflict', current: undefined };
		const command = CommandsRegistry.getCommand('sessions.automations.disable');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		await dialogService.errorCalled.p;

		assert.deepStrictEqual(dialogService.errors, [{
			message: 'Failed to disable automation.',
			detail: 'This automation was deleted before it could be disabled.',
		}]);
	});

	test('capable providers always delete all history without offering a choice', async () => {
		const { automationService, dialogService, instantiationService } = setup();
		const source = automation();
		automationService.setAutomations([source]);
		automationService.setRuns([run({ automationId: source.id })]);
		automationService.historyChoice = true;
		dialogService.confirmResult = { confirmed: true, checkboxChecked: false };
		const command = CommandsRegistry.getCommand('sessions.automations.delete');
		assert.ok(command);
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		assert.deepStrictEqual({
			confirmation: dialogService.confirmations[0],
			options: automationService.deleteOptions,
			runs: automationService.runs.get().length,
		}, {
			confirmation: {
				type: 'warning',
				message: 'Delete automation "Daily review"?',
				detail: 'This will permanently delete the automation, its run history, and the associated sessions. This cannot be undone.',
				primaryButton: 'Delete',
			},
			options: [{ deleteHistory: true }],
			runs: 0,
		});
	});

	test('previously retained history keeps its accessible owner and deletion guidance', () => {
		const { automationService } = setup();
		automationService.setRuns([run()]);
		const accessible = buildAutomationsAccessibleContent([], automationService.runs.get(), 'ready', [], [], 'ready', [], () => 'Daily review', () => 'retained', () => true);
		assert.deepStrictEqual({
			owner: accessible.includes('Daily review,'),
			retained: accessible.includes('Run history for Daily review is retained. Use the run context menu to delete it.'),
			runs: automationService.runs.get().length,
			deleteCalls: automationService.deleteCalls,
		}, { owner: true, retained: true, runs: 1, deleteCalls: [] });
	});

	test('delete context menu action confirms before deleting the automation and its history', async () => {
		const { automationService, contextMenuService, dialogService, instantiationService, widget } = setup();
		const source = automation();
		automationService.setAutomations([source]);
		automationService.setRuns([run({ automationId: source.id })]);
		openAutomationCardMenu(widget, contextMenuService);
		const command = CommandsRegistry.getCommand('sessions.automations.delete');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		dialogService.confirmResult = { confirmed: true };
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));

		assert.deepStrictEqual({
			confirmations: dialogService.confirmations,
			deleteCalls: automationService.deleteCalls,
			automations: automationService.automations.get(),
			runs: automationService.runs.get(),
		}, {
			confirmations: [{
				type: 'warning',
				message: 'Delete automation "Daily review"?',
				detail: 'This will permanently delete the automation, its run history, and the associated sessions. This cannot be undone.',
				primaryButton: 'Delete',
			}, {
				type: 'warning',
				message: 'Delete automation "Daily review"?',
				detail: 'This will permanently delete the automation, its run history, and the associated sessions. This cannot be undone.',
				primaryButton: 'Delete',
			}],
			deleteCalls: [source.id],
			automations: [],
			runs: [],
		});
	});

	test('deleting a shared automation warns that the change affects other users', async () => {
		const { automationService, dialogService, instantiationService } = setup();
		const source = automation({ ownership: 'repository' });
		automationService.setAutomations([source]);
		dialogService.confirmResult = { confirmed: true };
		const command = CommandsRegistry.getCommand('sessions.automations.delete');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));

		assert.deepStrictEqual({
			confirmation: dialogService.confirmations[0],
			deleteCalls: automationService.deleteCalls,
		}, {
			confirmation: {
				type: 'warning',
				message: 'Delete automation "Daily review"?',
				detail: 'WARNING: This is a shared automation, this will delete it for everyone in this repository.\n\nThis will permanently delete the automation, its run history, and the associated sessions. This cannot be undone.',
				primaryButton: 'Delete',
			},
			deleteCalls: [source.id],
		});
	});

	test('delete context menu action is disabled when deletion is unsupported', async () => {
		const { automationService, contextKeyService, contextMenuService, dialogService, instantiationService, widget } = setup();
		automationService.canDelete = false;
		const source = automation();
		automationService.setAutomations([source]);
		const delegate = openAutomationCardMenu(widget, contextMenuService);
		const menuActions = instantiationService.get(IMenuService).getMenuActions(
			AgentsWindowMenus.AutomationCardContext,
			delegate.contextKeyService ?? contextKeyService,
			delegate.menuActionOptions,
		).flatMap(([, actions]) => actions);
		const command = CommandsRegistry.getCommand('sessions.automations.delete');
		assert.ok(command);
		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));

		assert.deepStrictEqual({
			actions: menuActions.map(action => ({ id: action.id, enabled: action.enabled })),
			confirmations: dialogService.confirmations.length,
			deleteCalls: automationService.deleteCalls,
		}, {
			actions: [
				{ id: 'sessions.automations.disable', enabled: true },
				{ id: 'sessions.automations.duplicate', enabled: true },
				{ id: 'sessions.automations.export', enabled: true },
				{ id: 'sessions.automations.delete', enabled: false },
			],
			confirmations: 0,
			deleteCalls: [],
		});
	});

	test('delete context menu failures are logged and reported to the user', async () => {
		const { automationService, dialogService, instantiationService, logService } = setup();
		const source = automation();
		const error = new Error('delete failed');
		automationService.deleteError = error;
		automationService.setAutomations([source]);
		dialogService.confirmResult = { confirmed: true };
		const command = CommandsRegistry.getCommand('sessions.automations.delete');
		assert.ok(command);

		await instantiationService.invokeFunction(accessor => command.handler(accessor, source));
		await dialogService.errorCalled.p;

		assert.deepStrictEqual({
			deleteCalls: automationService.deleteCalls,
			automations: automationService.automations.get(),
			loggedErrors: logService.errors,
			dialogErrors: dialogService.errors,
		}, {
			deleteCalls: [source.id],
			automations: [source],
			loggedErrors: [{
				message: '[AutomationsCards] Failed to delete automation',
				args: [error],
			}],
			dialogErrors: [{
				message: 'Failed to delete automation.',
				detail: 'delete failed',
			}],
		});
	});

	test('automation action buttons support arrow navigation and accessible keyboard activation', async () => {
		const { automationService, contextMenuService, runner, widget } = setup();
		automationService.setAutomations([automation()]);
		const buttons = widget.element.querySelectorAll<HTMLElement>('.automations-card-action-button');
		const runButton = buttons.item(0);
		const moreActionsButton = buttons.item(1);
		const actionLabels = [...buttons].map(button => button.getAttribute('aria-label'));

		runButton.focus();
		dispatchKeydown(runButton, { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 });
		const movedToMoreActions = document.activeElement === moreActionsButton;
		dispatchKeydown(moreActionsButton, { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 });
		const movedLeft = document.activeElement === runButton;
		dispatchKeydown(runButton, { key: 'Enter', code: 'Enter', keyCode: 13 });
		dispatchKeydown(runButton, { key: ' ', code: 'Space', keyCode: 32 });
		moreActionsButton.focus();
		dispatchKeydown(moreActionsButton, { key: 'Enter', code: 'Enter', keyCode: 13 });
		dispatchKeydown(moreActionsButton, { key: ' ', code: 'Space', keyCode: 32 });
		await Promise.resolve();

		assert.deepStrictEqual({
			movedToMoreActions,
			movedLeft,
			runCalls: runner.runCalls,
			actionLabels,
			moreActionsAriaLabel: moreActionsButton.getAttribute('aria-label'),
			moreActionsRole: moreActionsButton.getAttribute('role'),
			moreActionsHasPopup: moreActionsButton.getAttribute('aria-haspopup'),
			moreActionsUsesVerticalIcon: !!moreActionsButton.querySelector('.codicon-kebab-vertical'),
			keyboardMenuIds: contextMenuService.menuDelegates.map(delegate => delegate.menuId),
		}, {
			movedToMoreActions: true,
			movedLeft: true,
			runCalls: 1,
			actionLabels: ['Run now', 'More Actions for Daily review'],
			moreActionsAriaLabel: 'More Actions for Daily review',
			moreActionsRole: 'button',
			moreActionsHasPopup: 'menu',
			moreActionsUsesVerticalIcon: true,
			keyboardMenuIds: [AgentsWindowMenus.AutomationCardContext, AgentsWindowMenus.AutomationCardContext],
		});
	});

	test('tapping the card opens edit without intercepting action taps', async () => {
		const { automationDialogService, automationService, runner, widget } = setup();
		const item = automation();
		automationService.setAutomations([item]);
		const card = widget.element.querySelector<HTMLElement>('.automations-card');
		const actionButton = widget.element.querySelector<HTMLButtonElement>('.automations-card-action-button');
		assert.ok(card);
		assert.ok(actionButton);

		const tapEvent = new MouseEvent(TouchEventType.Tap, { cancelable: true }) as GestureEvent;
		tapEvent.initialTarget = actionButton;
		actionButton.dispatchEvent(tapEvent);
		card.dispatchEvent(tapEvent);
		await Promise.resolve();

		const cardTapEvent = new MouseEvent(TouchEventType.Tap, { cancelable: true }) as GestureEvent;
		cardTapEvent.initialTarget = card;
		card.dispatchEvent(cardTapEvent);
		await Promise.resolve();

		assert.deepStrictEqual({
			showCalls: automationDialogService.showCalls,
			existing: automationDialogService.lastOptions?.existing,
			runCalls: runner.runCalls,
		}, {
			showCalls: 1,
			existing: item,
			runCalls: 1,
		});
	});

	test('session row opens and becomes read only after open succeeds', async () => {
		const { automationService, sessionsManagementService, sessionsService, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([run()]);
		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .monaco-list-row');

		assert.ok(row);
		row.click();
		await sessionsService.openStarted.p;
		assert.deepStrictEqual({
			openCalls: sessionsService.openCalls,
			readBeforeOpen: sessionsManagementService.isRead.get(),
		}, {
			openCalls: 1,
			readBeforeOpen: false,
		});

		sessionsService.openGate.complete();
		await sessionsService.openGate.p;
		await Promise.resolve();

		assert.deepStrictEqual({
			isRead: sessionsManagementService.isRead.get(),
			unreadClass: widget.element.querySelector('.automations-run-session-list .session-item')?.classList.contains('unread'),
		}, {
			isRead: true,
			unreadClass: false,
		});
	});

	test('run remains unread when opening its session fails', async () => {
		const { automationService, dialogService, sessionsManagementService, sessionsService, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([run()]);
		sessionsService.error = new Error('open failed');
		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .monaco-list-row');
		assert.ok(row);

		row.click();
		sessionsService.openGate.complete();
		await dialogService.errorCalled.p;

		assert.deepStrictEqual({
			isRead: sessionsManagementService.isRead.get(),
			unreadClass: widget.element.querySelector('.automations-run-session-list .session-item')?.classList.contains('unread'),
			error: dialogService.errors,
		}, {
			isRead: false,
			unreadClass: true,
			error: [{ message: 'Failed to open automation run.', detail: 'open failed' }],
		});
	});

	test('session read state reactively updates run history', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([run()]);

		const unreadClass = widget.element.querySelector('.automations-run-session-list .session-item')?.classList.contains('unread');
		sessionsManagementService.setRead(true);
		const readClass = widget.element.querySelector('.automations-run-session-list .session-item')?.classList.contains('unread');

		assert.deepStrictEqual({
			unreadClass,
			readClass,
			markAllVisible: isMarkAllReadVisible(widget),
		}, {
			unreadClass: true,
			readClass: false,
			markAllVisible: false,
		});
	});

	test('mark all as read delegates to session management', async () => {
		const { automationService, sessionsManagementService, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([run(), run({ id: 'run-2' })]);

		widget.element.querySelector<HTMLButtonElement>('.automations-mark-all-read')?.click();
		await sessionsManagementService.markAllReadCompleted.p;
		await Promise.resolve();

		assert.deepStrictEqual({
			isRead: sessionsManagementService.isRead.get(),
			markAllReadCalls: sessionsManagementService.markAllReadCalls,
			markAllReadSessionCount: sessionsManagementService.markAllReadSessionCount,
			markAllVisible: isMarkAllReadVisible(widget),
		}, {
			isRead: true,
			markAllReadCalls: 1,
			markAllReadSessionCount: 1,
			markAllVisible: false,
		});
	});

	test('mark all as read selects only eligible automation sessions without a view and reports failures', async () => {
		const instantiationService = disposables.add(new TestInstantiationService());
		const automationService = new FakeAutomationService();
		const dialogService = new FakeDialogService();
		const logService = new TestLogService();
		const cases = [
			['local-completed', SessionStatus.Completed, 'completed', false],
			['local-failed', SessionStatus.Error, 'running', false],
			['local-running', SessionStatus.InProgress, 'completed', false],
			['local-needs-input', SessionStatus.NeedsInput, 'completed', false],
			['already-read', SessionStatus.Completed, 'completed', false],
			['cloud-completed', SessionStatus.InProgress, 'completed', true],
			['cloud-failed', SessionStatus.Completed, 'failed', true],
			['cloud-running', SessionStatus.Completed, 'running', true],
			['cloud-pending', SessionStatus.Completed, 'pending', true],
			['cloud-follow-up', SessionStatus.Completed, 'completed', true],
			['cloud-needs-input', SessionStatus.Completed, 'failed', true],
		] as const;
		const sessions = cases.map(([id, status]) => upcastPartial<ISession>({
			sessionId: id, resource: SESSION_RESOURCE.with({ path: `/${id}` }),
			status: constObservable(status), isRead: constObservable(id === 'already-read'),
		}));
		automationService.setRuns([
			...cases.map(([id, , status, cloud], index) => run({
				id, status,
				sessionResource: index === 1 ? sessions[index].resource.with({ path: '/LOCAL-FAILED' }) : sessions[index].resource,
				externalResource: cloud ? URI.parse('https://github.com/owner/private/tasks/exact') : undefined,
			})),
			run({ id: 'duplicate', sessionResource: sessions[0].resource.with({ path: '/LOCAL-COMPLETED' }) }),
			run({ id: 'missing', sessionResource: SESSION_RESOURCE.with({ path: '/missing' }) }),
			run({ id: 'sessionless', sessionResource: undefined }),
		]);
		const models = sessions.slice(-2).map((session, index) => upcastPartial<IChatModel>({
			sessionResource: session.resource,
			requestInProgress: constObservable(index === 0),
			requestNeedsInput: constObservable(index === 1 ? { title: 'Approval' } : undefined),
			lastRequestObs: constObservable(undefined),
		}));
		const selected: ISession[][] = [];
		const failure = new Error('mark read failed');
		instantiationService.stub(IAutomationService, automationService);
		instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
			override getSessions(): ISession[] { return [...sessions, upcastPartial<ISession>({ ...sessions[0], resource: SESSION_RESOURCE })]; }
			override async markAllRead(sessions: readonly ISession[]): Promise<void> {
				if (selected.length) {
					throw failure;
				}
				selected.push([...sessions]);
			}
		});
		instantiationService.stub(IUriIdentityService, new class extends mock<IUriIdentityService>() {
			override readonly extUri = new ExtUri(() => true);
		});
		instantiationService.stub(IChatService, new class extends mock<IChatService>() {
			override readonly chatModels = constObservable(models);
		});
		instantiationService.stub(IDialogService, dialogService);
		instantiationService.stub(ILogService, logService);
		instantiationService.stub(IConfigurationService, new TestConfigurationService());
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		const command = CommandsRegistry.getCommand('sessions.automations.markAllRead')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		assert.deepStrictEqual({
			selected: selected[0],
			loggedErrors: logService.errors.map(error => error.args),
			dialogErrors: dialogService.errors.length,
		}, {
			selected: [sessions[0], sessions[1], sessions[5], sessions[6]],
			loggedErrors: [[failure]],
			dialogErrors: 1,
		});
	});

	test('mark all as read leaves hidden shared automation sessions unread', async () => {
		const { automationService, sessionsManagementService, instantiationService } = setup();
		automationService.setAutomations([
			automation(),
			automation({ id: 'other', ownership: 'repository', isCreatedByCurrentUser: false }),
		]);
		automationService.setRuns([
			run(),
			run({ id: 'other-run', automationId: 'other', sessionResource: SECOND_SESSION_RESOURCE }),
		]);
		const command = CommandsRegistry.getCommand('sessions.automations.markAllRead')!;
		await instantiationService.invokeFunction(accessor => command.handler(accessor));
		assert.deepStrictEqual({
			ownRead: sessionsManagementService.isRead.get(),
			otherRead: sessionsManagementService.secondIsRead.get(),
			marked: sessionsManagementService.markAllReadSessionCount,
		}, { ownRead: true, otherRead: false, marked: 1 });
	});

	for (const sendLaterEnabled of [false, true]) {
		test(`mark all as read respects Send Later visibility (enabled: ${sendLaterEnabled})`, async () => {
			const { automationService, sessionsManagementService, instantiationService, configurationService } = setup();
			await configurationService.setUserConfiguration(SESSIONS_SEND_LATER_ENABLED_SETTING, sendLaterEnabled);
			automationService.setAutomations([automation(), automation({ id: 'scheduled', purpose: 'scheduledChat' })]);
			automationService.setRuns([
				run(),
				run({ id: 'scheduled-run', automationId: 'scheduled', sessionResource: SECOND_SESSION_RESOURCE }),
			]);
			const command = CommandsRegistry.getCommand('sessions.automations.markAllRead')!;
			await instantiationService.invokeFunction(accessor => command.handler(accessor));
			assert.deepStrictEqual({
				ordinaryRead: sessionsManagementService.isRead.get(),
				scheduledRead: sessionsManagementService.secondIsRead.get(),
				marked: sessionsManagementService.markAllReadSessionCount,
			}, { ordinaryRead: true, scheduledRead: !sendLaterEnabled, marked: sendLaterEnabled ? 1 : 2 });
		});
	}

	test('mark all as read coalesces history rendering', async () => {
		const { automationService, sessionsManagementService, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([
			run(),
			run({ id: 'run-2', sessionResource: SECOND_SESSION_RESOURCE }),
		]);

		const markAllButton = widget.element.querySelector<HTMLButtonElement>('.automations-mark-all-read');
		assert.ok(markAllButton);
		markAllButton.click();
		const disabledWhileMarking = markAllButton.getAttribute('aria-disabled');
		await sessionsManagementService.markAllReadCompleted.p;
		await Promise.resolve();

		assert.deepStrictEqual({
			disabledWhileMarking,
			firstIsRead: sessionsManagementService.isRead.get(),
			secondIsRead: sessionsManagementService.secondIsRead.get(),
		}, {
			disabledWhileMarking: 'true',
			firstIsRead: true,
			secondIsRead: true,
		});
	});

	test('omits runs without a resolvable session from run history', () => {
		const { automationService, widget } = setup();
		automationService.setAutomations([automation(), automation({ id: 'second', name: 'Second daily review' })]);
		automationService.setRuns([
			run({ id: 'run-sessionless', sessionResource: undefined }),
			run({ id: 'run-stale', sessionResource: URI.parse('vscode-chat-session://test/stale') }),
		]);
		const hiddenWithoutSessions = widget.element.querySelector<HTMLElement>('.automations-history')?.style.display === 'none';
		const emptyGroups = widget.element.querySelectorAll('.automations-history-group').length;

		automationService.setRuns([
			run(),
			run({ id: 'run-sessionless', sessionResource: undefined }),
			run({ id: 'run-stale', sessionResource: URI.parse('vscode-chat-session://test/stale') }),
			run({ id: 'run-b', automationId: 'second', sessionResource: SECOND_SESSION_RESOURCE }),
		]);

		const titles = [...widget.element.querySelectorAll('.automations-run-session-list .monaco-highlighted-label')]
			.map(element => element.textContent)
			.sort();

		assert.deepStrictEqual({
			hiddenWithoutSessions,
			emptyGroups,
			lists: widget.element.querySelectorAll('.automations-run-session-list').length,
			rows: widget.element.querySelectorAll('.automations-run-session-list .session-item').length,
			fallbackRows: widget.element.querySelectorAll('.automations-run-card').length,
			titles,
		}, {
			hiddenWithoutSessions: true,
			emptyGroups: 0,
			lists: 1,
			rows: 2,
			fallbackRows: 0,
			titles: ['Daily review', 'Second daily review'],
		});
	});

	test('does not expose session deletion for an active run', async () => {
		const { automationService, sessionsManagementService, widget } = setup();
		sessionsManagementService.sessionStatus.set(SessionStatus.InProgress, undefined);
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ status: 'running' })]);
		await waitForSessionActions();

		assert.deepStrictEqual({
			deleteVisible: !!getSessionAction(widget, 'Delete'),
			stopVisible: !!getSessionAction(widget, 'Stop'),
		}, {
			deleteVisible: false,
			stopVisible: true,
		});
	});

	test('history context menu shows state-specific actions and forwards the session', async () => {
		const { automationService, commandService, contextMenuService, sessionsManagementService, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([run()]);
		await waitForSessionActions();
		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(row);

		dispatchContextMenu(row);
		const unreadDelegate = contextMenuService.delegate;
		const unreadActions = unreadDelegate?.getActions() ?? [];
		const archiveLabel = unreadActions.find(action => action.id === 'sessionsViewPane.archiveSession')?.label;
		const markReadAction = unreadActions.find(action => action.id === MARK_SESSION_READ_COMMAND_ID);
		assert.ok(markReadAction);
		await unreadDelegate?.actionRunner?.run(markReadAction, unreadDelegate.getActionsContext?.());
		unreadDelegate?.onHide?.(false);

		sessionsManagementService.setRead(true);
		dispatchContextMenu(row);
		const readDelegate = contextMenuService.delegate;
		const readActionIds = (readDelegate?.getActions() ?? []).map(action => action.id);
		readDelegate?.onHide?.(false);

		assert.deepStrictEqual({
			unreadActionIds: unreadActions.map(action => action.id),
			archiveLabel,
			readActionIds,
			commandCalls: commandService.calls.map(call => ({
				commandId: call.commandId,
				argCount: call.args.length,
				hasExpectedSessions: Array.isArray(call.args[0]) && call.args[0].length === 1 && call.args[0][0] === sessionsManagementService.session,
			})),
		}, {
			unreadActionIds: [
				MARK_SESSION_READ_COMMAND_ID,
				'sessionsViewPane.archiveSession',
				'vs.actions.separator',
				'sessionsViewPane.renameSession',
			],
			archiveLabel: 'Archive',
			readActionIds: [
				MARK_SESSION_UNREAD_COMMAND_ID,
				'sessionsViewPane.archiveSession',
				'vs.actions.separator',
				'sessionsViewPane.renameSession',
			],
			commandCalls: [{
				commandId: MARK_SESSION_READ_COMMAND_ID,
				argCount: 1,
				hasExpectedSessions: true,
			}],
		});
	});

	test('history context menu shows an automation run in the Sessions list or hides it again', async () => {
		const { automationService, commandService, contextMenuService, sessionsManagementService, shownAutomationSessionIds, widget } = setup();
		sessionsManagementService.isAutomation.set(true, undefined);
		sessionsManagementService.setRead(true);
		automationService.setAutomations([automation()]);
		automationService.setRuns([run()]);
		await waitForSessionActions();
		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(row);
		const openContextMenu = () => {
			dispatchContextMenu(row);
			const delegate = contextMenuService.delegate;
			assert.ok(delegate);
			return { delegate, actions: delegate.getActions() };
		};

		const unlisted = openContextMenu();
		const show = unlisted.actions.find(action => action.id === SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID);
		assert.ok(show);
		await unlisted.delegate.actionRunner?.run(show, unlisted.delegate.getActionsContext?.());
		unlisted.delegate.onHide?.(false);
		shownAutomationSessionIds.add(sessionsManagementService.session.sessionId);
		const listed = openContextMenu();
		listed.delegate.onHide?.(false);

		assert.deepStrictEqual({
			unlisted: unlisted.actions.map(action => action.id),
			listed: listed.actions.map(action => action.id),
			commandCalls: commandService.calls.map(call => ({
				commandId: call.commandId,
				forwardsSession: Array.isArray(call.args[0]) && call.args[0].length === 1 && call.args[0][0] === sessionsManagementService.session,
			})),
		}, {
			unlisted: [MARK_SESSION_UNREAD_COMMAND_ID, 'sessionsViewPane.archiveSession', 'vs.actions.separator', SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID, 'vs.actions.separator', 'sessionsViewPane.renameSession'],
			listed: [MARK_SESSION_UNREAD_COMMAND_ID, 'sessionsViewPane.archiveSession', 'vs.actions.separator', HIDE_AUTOMATION_SESSION_FROM_LIST_COMMAND_ID, 'vs.actions.separator', 'sessionsViewPane.renameSession'],
			commandCalls: [{ commandId: SHOW_AUTOMATION_SESSION_IN_LIST_COMMAND_ID, forwardsSession: true }],
		});
	});

	test('history context menu only shows keybindings valid for the row context', async () => {
		const { automationService, contextMenuService, keybindingService, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([run()]);
		await waitForSessionActions();
		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(row);

		dispatchContextMenu(row);
		const delegate = contextMenuService.delegate;
		const renameAction = delegate?.getActions().find(action => action.id === 'sessionsViewPane.renameSession');
		assert.ok(renameAction);
		keybindingService.lookupCalls.length = 0;
		delegate?.getKeyBinding?.(renameAction);
		delegate?.onHide?.(false);

		assert.deepStrictEqual(keybindingService.lookupCalls.map(call => ({
			commandId: call.commandId,
			hasContext: !!call.context,
			enforceContextCheck: call.enforceContextCheck,
		})), [{
			commandId: 'sessionsViewPane.renameSession',
			hasContext: true,
			enforceContextCheck: true,
		}]);
	});

	test('history context menu gates actions by session state and capabilities', async () => {
		const { automationService, contextMenuService, sessionsManagementService, widget } = setup();
		sessionsManagementService.sessionStatus.set(SessionStatus.InProgress, undefined);
		sessionsManagementService.setCapabilities(false, false);
		sessionsManagementService.isArchived.set(true, undefined);
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ status: 'running' })]);
		await waitForSessionActions();
		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(row);

		dispatchContextMenu(row);
		const delegate = contextMenuService.delegate;
		const actionIds = (delegate?.getActions() ?? []).map(action => action.id);
		delegate?.onHide?.(false);

		assert.deepStrictEqual(actionIds, [UNARCHIVE_SESSION_COMMAND_ID]);
	});

	test('history context menu follows Mark as Done archive wording', async () => {
		const { automationService, contextMenuService, sessionsManagementService, widget } = setup('done');
		automationService.setAutomations([automation()]);
		automationService.setRuns([run()]);
		await waitForSessionActions();
		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(row);

		dispatchContextMenu(row);
		const activeActions = contextMenuService.delegate?.getActions() ?? [];
		const markAsDoneLabel = activeActions.find(action => action.id === 'sessionsViewPane.archiveSession')?.label;
		contextMenuService.delegate?.onHide?.(false);

		sessionsManagementService.isArchived.set(true, undefined);
		dispatchContextMenu(row);
		const archivedActions = contextMenuService.delegate?.getActions() ?? [];
		const restoreLabel = archivedActions.find(action => action.id === UNARCHIVE_SESSION_COMMAND_ID)?.label;
		contextMenuService.delegate?.onHide?.(false);

		assert.deepStrictEqual({ markAsDoneLabel, restoreLabel }, {
			markAsDoneLabel: 'Mark as Done',
			restoreLabel: 'Restore',
		});
	});

	test('stops an active run without opening its session', async () => {
		const { automationService, sessionsManagementService, sessionsService, widget } = setup();
		sessionsManagementService.sessionStatus.set(SessionStatus.InProgress, undefined);
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ status: 'running' })]);
		await waitForSessionActions();

		const stopButton = getSessionAction(widget, 'Stop');
		assert.ok(stopButton);
		stopButton.click();
		await Promise.resolve();

		assert.deepStrictEqual({
			label: stopButton.getAttribute('aria-label') ?? stopButton.title,
			cancelCurrentRequestCalls: sessionsManagementService.cancelCurrentRequestCalls,
			openCalls: sessionsService.openCalls,
			deleteButtonVisible: !!getSessionAction(widget, 'Delete'),
		}, {
			label: 'Stop',
			cancelCurrentRequestCalls: 1,
			openCalls: 0,
			deleteButtonVisible: false,
		});
	});

	test('re-enables Stop when cancellation fails', async () => {
		const { automationService, dialogService, sessionsManagementService, widget } = setup();
		sessionsManagementService.sessionStatus.set(SessionStatus.InProgress, undefined);
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ status: 'running' })]);
		sessionsManagementService.cancelError = new Error('stop failed');
		await waitForSessionActions();

		const stopButton = getSessionAction(widget, 'Stop');
		assert.ok(stopButton);
		stopButton.click();
		await dialogService.errorCalled.p;

		assert.deepStrictEqual({
			enabled: !stopButton.classList.contains('disabled'),
			error: dialogService.errors,
		}, {
			enabled: true,
			error: [{ message: 'Failed to stop the automation run session.', detail: 'stop failed' }],
		});
	});

	test('archives a run session without opening it and hides the action', async () => {
		const { automationService, sessionsManagementService, sessionsService, widget } = setup();
		automationService.setAutomations([automation()]);
		automationService.setRuns([run()]);
		await waitForSessionActions();

		const archiveButton = getSessionAction(widget, 'Archive');
		assert.ok(archiveButton);
		archiveButton.click();
		await waitForSessionActions();

		assert.deepStrictEqual({
			archived: sessionsManagementService.archived.map(session => session.sessionId),
			openCalls: sessionsService.openCalls,
			archiveButtonVisible: !!getSessionAction(widget, 'Archive'),
		}, {
			archived: ['test/session-1'],
			openCalls: 0,
			archiveButtonVisible: false,
		});
	});

	test('retained history exposes deletion, progress, and interrupted retry states', async () => {
		const { automationService, contextMenuService, dialogService, widget } = setup();
		automationService.historyStates.set('automation-1', 'retained');
		automationService.setRuns([run()]);
		await waitForSessionActions();

		assert.strictEqual(getSessionAction(widget, 'Delete'), undefined, 'delete absent from toolbar');

		const row = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(row);
		dispatchContextMenu(row);
		const delegate = contextMenuService.delegate;
		const actions = delegate?.getActions() ?? [];
		const deleteAction = actions.find(action => action.id === 'sessions.automations.deleteHistory');
		assert.ok(deleteAction);
		dialogService.confirmResult = { confirmed: true };
		await delegate?.actionRunner?.run(deleteAction, delegate.getActionsContext?.());
		delegate?.onHide?.(false);

		automationService.historyStates.set('automation-1', 'deleting');
		automationService.canDeleteHistory = false;
		automationService.setRuns([run()]);
		await waitForSessionActions();
		const deletingContent = buildAutomationsAccessibleContent(
			[], automationService.runs.get(), 'ready', [], [], 'ready', [],
			() => 'Daily review', () => 'deleting', () => false,
		);

		automationService.historyStates.set('automation-1', 'interrupted');
		automationService.canDeleteHistory = true;
		automationService.setRuns([run()]);
		await waitForSessionActions();
		const interruptedRow = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(interruptedRow);
		dispatchContextMenu(interruptedRow);
		const retryAction = (contextMenuService.delegate?.getActions() ?? []).find(action => action.id === 'sessions.automations.retryDeleteHistory');
		assert.ok(retryAction);
		contextMenuService.delegate?.onHide?.(false);

		assert.deepStrictEqual({
			confirmation: dialogService.confirmations[0],
			deleteHistoryCalls: automationService.deleteHistoryCalls,
			deleting: deletingContent.includes('Deleting run history for Daily review.'),
			retry: { label: retryAction.label, enabled: retryAction.enabled },
			accessible: buildAutomationsAccessibleContent(
				[], automationService.runs.get(), 'ready', [], [], 'ready', [],
				() => 'Daily review', () => 'interrupted', () => true,
			).includes('Run history deletion for Daily review was interrupted. Use the run context menu to retry.'),
		}, {
			confirmation: {
				message: 'Delete run history for "Daily review"?',
				detail: 'This permanently deletes every retained run for this automation.',
				primaryButton: 'Delete',
			},
			deleteHistoryCalls: ['automation-1'],
			deleting: true,
			retry: { label: 'Retry Delete Run History...', enabled: true },
			accessible: true,
		});
	});

	test('retained history remains manageable without a surviving session row', async () => {
		const { automationService, dialogService, widget } = setup();
		automationService.historyStates.set('automation-1', 'retained');
		automationService.setRuns([run({ sessionResource: undefined })]);
		dialogService.confirmResult = { confirmed: true };
		await timeout(0);

		const owner = widget.element.querySelector<HTMLElement>('.automations-history-owner');
		const button = owner?.querySelector<HTMLElement>('.monaco-button');
		assert.ok(owner && button);
		const title = owner.querySelector<HTMLElement>('.session-title')!;
		const description = owner.querySelector<HTMLElement>('.session-description')!;
		const ownerContent = {
			title: title.textContent,
			description: description.textContent,
			descriptionBelowTitle: title.getBoundingClientRect().height > 0 && description.getBoundingClientRect().top >= title.getBoundingClientRect().bottom,
		};
		button.focus();
		button.click();
		await timeout(0);
		const focusAfterDelete = document.activeElement === widget.element;

		automationService.historyStates.set('automation-1', 'deleting');
		automationService.canDeleteHistory = false;
		automationService.setRuns([run({ sessionResource: undefined })]);
		await timeout(0);
		const deletingButton = widget.element.querySelector<HTMLElement>('.automations-history-owner .monaco-button');
		const deleting = { label: deletingButton?.textContent, disabled: deletingButton?.classList.contains('disabled') };

		automationService.historyStates.set('automation-1', 'interrupted');
		automationService.canDeleteHistory = true;
		automationService.setRuns([run({ sessionResource: undefined })]);
		await timeout(0);
		const retry = widget.element.querySelector<HTMLElement>('.automations-history-owner .monaco-button');

		assert.deepStrictEqual({
			ownerContent,
			ownerLabel: owner.getAttribute('aria-label'),
			deleteHistoryCalls: automationService.deleteHistoryCalls,
			focusAfterDelete,
			deleting,
			retry: { label: retry?.textContent, disabled: retry?.classList.contains('disabled') },
			sessionRows: widget.element.querySelectorAll('.automations-run-session-list .session-item').length,
		}, {
			ownerContent: { title: 'Daily review', description: 'Run history is retained.', descriptionBelowTitle: true },
			ownerLabel: 'Daily review, Run history is retained.',
			deleteHistoryCalls: ['automation-1'],
			focusAfterDelete: true,
			deleting: { label: 'Deleting...', disabled: true },
			retry: { label: 'Retry Delete Run History', disabled: false },
			sessionRows: 0,
		});
	});

	test('edit conflict stays in the automation dialog', async () => {
		const { automationDialogService, automationService, dialogService, widget } = setup();
		const item = automation();
		automationService.setAutomations([item]);
		automationService.updateResult = { kind: 'conflict', current: automation({ name: 'Changed elsewhere' }) };
		automationDialogService.result = { kind: 'update', id: item.id, value: { name: 'Edited' } };

		widget.element.querySelector<HTMLButtonElement>('.automations-card-main')?.click();
		await automationDialogService.commitFailed.p;

		assert.deepStrictEqual({
			dialogErrors: dialogService.errors,
			inlineErrors: automationDialogService.commitErrors,
		}, {
			dialogErrors: [],
			inlineErrors: ['This automation changed while the dialog was open. Reopen it to review the latest values.'],
		});
	});

	test('edit dialog failures are logged and reported to the user', async () => {
		const { automationDialogService, automationService, dialogService, logService, widget } = setup();
		const item = automation();
		automationService.setAutomations([item]);
		const error = new Error('dialog failed');
		automationDialogService.error = error;

		widget.element.querySelector<HTMLButtonElement>('.automations-card-main')?.click();
		await dialogService.errorCalled.p;

		assert.deepStrictEqual({
			loggedErrors: logService.errors,
			dialogErrors: dialogService.errors,
		}, {
			loggedErrors: [{
				message: '[AutomationsCards] Failed to update automation',
				args: [error],
			}],
			dialogErrors: [{
				message: 'Failed to update automation.',
				detail: 'dialog failed',
			}],
		});
	});

	test('run failures are reported to the user', async () => {
		const { automationService, dialogService, runner, widget } = setup();
		automationService.setAutomations([automation()]);
		runner.whenDispatched = Promise.reject(new Error('runner failed'));

		widget.element.querySelector<HTMLButtonElement>('.automations-card-action-button')?.click();
		await dialogService.errorCalled.p;

		assert.deepStrictEqual(dialogService.errors, [{
			message: 'Failed to run automation.',
			detail: 'runner failed',
		}]);
	});

	test('disabling automations while the dialog is open prevents the update', async () => {
		const { automationDialogService, automationService, configurationService, dialogService, widget } = setup();
		const item = automation();
		automationService.setAutomations([item]);
		automationDialogService.result = { kind: 'update', id: item.id, value: { name: 'Edited' } };
		automationDialogService.beforeReturn = () => configurationService.setUserConfiguration('chat.automations.enabled', false);

		widget.element.querySelector<HTMLButtonElement>('.automations-card-main')?.click();
		await automationDialogService.commitFailed.p;

		assert.deepStrictEqual({
			info: dialogService.infos,
			inlineErrors: automationDialogService.commitErrors,
			updateCalls: automationService.updateCalls,
		}, {
			info: [],
			inlineErrors: ['Automations were disabled before the change could be saved.'],
			updateCalls: 0,
		});
	});

	test('Issue cards and accessible views describe events rather than custom schedules', () => {
		const { widget, automationService } = setup();
		const issue = automation({ schedule: { ...hourly(), interval: 'custom', timeZone: 'UTC' }, cloudTrigger: { triggers: { issue_labeled: { types: ['labeled'], labels: ['bug'] } } } });
		automationService.setAutomations([issue]);
		assert.deepStrictEqual({
			badge: widget.element.querySelector('.automations-card-schedule .automations-card-meta-label')?.textContent,
			label: widget.element.querySelector('.automations-card')?.getAttribute('aria-label'),
			content: buildAutomationsAccessibleContent([issue], [], 'ready').includes('Triggers: Issue labeled'),
			custom: buildAutomationsAccessibleContent([issue], [], 'ready').includes('Custom schedule'),
		}, { badge: 'Issue labeled', label: 'Daily review — Issue labeled', content: true, custom: false });
	});

	test('PR cards use Multiple while their accessible summary includes each event', () => {
		const { widget, automationService } = setup();
		const pr = automation({ schedule: { ...hourly(), interval: 'custom', timeZone: 'UTC' }, cloudTrigger: { triggers: { pull_request_opened: { types: ['opened'] }, pull_request_comment: { types: ['timeline_comment', 'review_comment'] } } } });
		automationService.setAutomations([pr]);
		assert.deepStrictEqual({
			badge: widget.element.querySelector('.automations-card-schedule .automations-card-meta-label')?.textContent,
			label: widget.element.querySelector('.automations-card')?.getAttribute('aria-label'),
			content: buildAutomationsAccessibleContent([pr], [], 'ready').includes('Triggers: Pull request opened, Timeline comment, Review comment'),
		}, { badge: 'Multiple', label: 'Daily review — Pull request opened, Timeline comment, Review comment', content: true });
	});

	test('accessible view includes automation and run content', () => {
		assert.strictEqual(
			buildAutomationsAccessibleContent([automation()], [run({ status: 'failed', errorMessage: 'boom' })], 'ready').includes('Daily review, Failed'),
			true,
		);
	});

	test('accessible view reports unresolved local startup on the card without a history row', () => {
		const { automationService, sessionsManagementService, instantiationService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const accessibleView = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view');
		if (!accessibleView) {
			throw new Error('Expected the sessions automations accessible view');
		}
		const accessibleProvider = instantiationService.invokeFunction(accessor => accessibleView.getProvider(accessor));
		if (!accessibleProvider) {
			throw new Error('Expected the sessions automations accessible view provider');
		}
		disposables.add(accessibleProvider);
		automationService.setAutomations([
			automation(),
			automation({ id: 'disabled', name: 'Disabled review', enabled: false }),
		]);
		automationService.setRuns([
			run({ status: 'pending', sessionResource: undefined }),
			run({ id: 'disabled-run', automationId: 'disabled', status: 'pending', sessionResource: undefined }),
		]);
		let sessionCatalogReads = 0;
		sessionsManagementService.onGetSessions = () => sessionCatalogReads++;

		const content = accessibleProvider.provideContent();

		assert.deepStrictEqual({
			enabledCardRunning: content.includes('Daily review, enabled, Running'),
			disabledCardRunning: content.includes('Disabled review, disabled, Running'),
			historyRun: content.includes('Daily review, Pending, started'),
			sessionCatalogReads,
		}, {
			enabledCardRunning: true,
			disabledCardRunning: true,
			historyRun: false,
			sessionCatalogReads: 1,
		});
	});

	test('accessible view preserves retained history while its completed session is not cataloged', () => {
		const { automationService, sessionsManagementService, instantiationService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const accessibleView = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view');
		if (!accessibleView) {
			throw new Error('Expected the sessions automations accessible view');
		}
		const accessibleProvider = instantiationService.invokeFunction(accessor => accessibleView.getProvider(accessor));
		if (!accessibleProvider) {
			throw new Error('Expected the sessions automations accessible view provider');
		}
		disposables.add(accessibleProvider);
		automationService.historyStates.set('automation-1', 'retained');
		automationService.setAutomations([]);
		automationService.setRuns([run({ status: 'completed', sessionResource: SESSION_RESOURCE })]);
		sessionsManagementService.setFirstSessionCataloged(false);

		const content = accessibleProvider.provideContent();

		assert.deepStrictEqual({
			owner: content.includes('Daily review, Completed, started'),
			guidance: content.includes('Run history for Daily review is retained. Use the run context menu to delete it.'),
		}, {
			owner: true,
			guidance: true,
		});
	});

	test('accessible local progress clears stale descriptions only while active', () => {
		const external = run({
			status: 'failed', updatedAt: '2026-01-01T00:00:00Z',
			errorMessage: 'old failure', statusDescription: 'Old remote status',
			externalResource: URI.parse('https://github.com/owner/private/tasks/exact'),
		});
		const running = observableValue('running', true);
		const needsInput = observableValue<{ title: string } | undefined>('needsInput', undefined);
		const lastRequest = observableValue<IChatRequestModel | undefined>('lastRequest', undefined);
		const model = upcastPartial<IChatModel>({
			sessionResource: SESSION_RESOURCE, requestInProgress: running, requestNeedsInput: needsInput, lastRequestObs: lastRequest,
		});
		const content = () => buildAutomationsAccessibleContent([automation()], [external], 'ready', [], [], 'ready', [model]);
		const active = content();
		needsInput.set({ title: 'Permission needed' }, undefined);
		const waiting = content();
		lastRequest.set(upcastPartial<IChatRequestModel>({
			timestamp: Date.parse('2026-01-01T12:00:00Z'),
			response: upcastPartial<IChatResponseModel>({
				isComplete: true, isCanceled: false, completionTimestamp: Date.parse('2026-01-02T00:00:00Z'),
				result: { errorDetails: { message: 'New local failure' } },
			}),
		}), undefined);
		running.set(false, undefined);
		needsInput.set(undefined, undefined);
		const failed = content();
		assert.deepStrictEqual({
			running: active.includes('Daily review, Running, started'),
			needsInput: waiting.includes('Daily review, Needs input, started'),
			remoteStatus: failed.includes('Daily review, Old remote status, started'),
			error: failed.includes('Error: old failure'),
			staleWhileActive: [active, waiting].some(value => value.includes('old failure') || value.includes('Old remote status')),
		}, { running: true, needsInput: true, remoteStatus: true, error: true, staleWhileActive: false });
	});

	for (const remoteStatus of ['failed', 'running'] as const) {
		test(`a normally completed local stream cannot change authoritative ${remoteStatus} history into success`, () => {
			const { widget, automationService, chatModels } = setup();
			const history = run({
				status: remoteStatus, updatedAt: '2026-01-01T00:00:00Z',
				...(remoteStatus === 'failed' ? { errorMessage: 'Failed to launch agent', completedAt: '2026-01-01T00:00:00Z' } : {}),
				externalResource: URI.parse('https://github.com/owner/private/tasks/exact'),
			});
			const model = upcastPartial<IChatModel>({
				sessionResource: SESSION_RESOURCE, requestInProgress: constObservable(false), requestNeedsInput: constObservable(undefined),
				lastRequestObs: constObservable(upcastPartial<IChatRequestModel>({
					response: upcastPartial<IChatResponseModel>({
						isComplete: true, isCanceled: false, completionTimestamp: Date.parse('2026-01-01T00:00:02Z'),
						result: {},
					}),
				})),
				onDidChange: Event.None, getRequests: () => [],
			});
			chatModels.set([model], undefined);
			automationService.setAutomations([automation()]);
			automationService.setRuns([history]);
			const content = buildAutomationsAccessibleContent([automation()], [history], 'ready', [], [], 'ready', [model]);
			const row = widget.element.querySelector('.automations-run-session-list .session-item')!;
			assert.deepStrictEqual({
				projectionUnchanged: automationRunWithLocalProgress(history, [model]) === history,
				visualStatus: row.textContent?.replace(/\s/g, ' ').includes(remoteStatus === 'failed' ? 'Failed' : 'Running on GitHub'),
				accessibleStatus: content.includes(`Daily review, ${remoteStatus === 'failed' ? 'Failed' : 'Running'}, started`),
				accessibleError: content.includes('Error: Failed to launch agent'),
				falseSuccess: content.includes('Daily review, Completed, started'),
			}, {
				projectionUnchanged: true,
				visualStatus: true,
				accessibleStatus: true, accessibleError: remoteStatus === 'failed', falseSuccess: false,
			});
		});
	}

	test('accessible history ignores cancelled, older, unrelated and non-cloud local progress', () => {
		const external = run({
			status: 'completed', updatedAt: '2026-01-02T00:00:00Z', statusDescription: 'Authoritative remote status',
			externalResource: URI.parse('https://github.com/owner/private/tasks/exact'),
		});
		const cases = [
			{ run: external, resource: SESSION_RESOURCE, running: false, cancelled: true, completedAt: '2026-01-03T00:00:00Z' },
			{ run: external, resource: SESSION_RESOURCE, running: false, cancelled: false, completedAt: '2026-01-01T00:00:00Z' },
			{ run: external, resource: SECOND_SESSION_RESOURCE, running: true, cancelled: false },
			{ run: { ...external, externalResource: undefined }, resource: SESSION_RESOURCE, running: true, cancelled: false },
		];
		assert.deepStrictEqual(cases.map(value => {
			const model = upcastPartial<IChatModel>({
				sessionResource: value.resource, requestInProgress: constObservable(value.running), requestNeedsInput: constObservable(undefined),
				lastRequestObs: constObservable(upcastPartial<IChatRequestModel>({
					response: upcastPartial<IChatResponseModel>({
						isComplete: true, isCanceled: value.cancelled,
						completionTimestamp: value.completedAt ? Date.parse(value.completedAt) : undefined,
					}),
				})),
			});
			return buildAutomationsAccessibleContent([automation()], [value.run], 'ready', [], [], 'ready', [model])
				.includes('Daily review, Authoritative remote status, started');
		}), [true, true, true, true]);
	});

	test('accessible view summarizes templates without reading full prompts', () => {
		const template = AUTOMATION_TEMPLATES[0];
		const content = buildAutomationsAccessibleContent([], [], 'ready');
		assert.deepStrictEqual({
			includesTemplateSummary: content.includes(`${template.name}, Daily at 9:00 AM. ${template.description}`),
			includesFullPrompts: AUTOMATION_TEMPLATES.some(template => content.includes(template.prompt)),
		}, {
			includesTemplateSummary: true,
			includesFullPrompts: false,
		});
	});

	test('accessible view describes the end date without run-count usage', () => {
		const content = buildAutomationsAccessibleContent([automation({
			disableConditions: [
				{ kind: AutomationDisableConditionKind.AfterDate, date: '2099-01-01T00:00:00Z' },
			],
		})], [], 'ready');
		assert.deepStrictEqual([
			content.includes('Scheduled run limit: 3, 2 used'),
			content.includes('Final date: 2099-01-01T00:00:00Z'),
			content.includes('Scheduling stops when either condition is met.'),
		], [false, true, false]);
	});

	test('accessible view shows only plugin templates with saved personal automations', () => {
		const pluginTemplate = {
			...AUTOMATION_TEMPLATES[0],
			id: 'plugin-template',
			name: 'Plugin review',
			source: { label: 'Review plugin', uri: URI.file('/plugins/review/automations/review.automation.md') },
			enabled: false,
		};
		const content = buildAutomationsAccessibleContent([automation()], [], 'ready', [...AUTOMATION_TEMPLATES, pluginTemplate]);

		assert.deepStrictEqual({
			includesPluginSection: content.includes('Templates from Plugins'),
			includesPluginTemplate: content.includes('Plugin review') && content.includes('From Review plugin.'),
			includesBuiltInSection: content.includes('\nBuilt-in Templates\n'),
			includesBuiltInTemplate: content.includes(AUTOMATION_TEMPLATES[1].name),
		}, {
			includesPluginSection: true,
			includesPluginTemplate: true,
			includesBuiltInSection: false,
			includesBuiltInTemplate: false,
		});
	});

	for (const sendLaterEnabled of [false, true]) {
		test(`accessible template visibility matches the widget with Send Later enabled=${sendLaterEnabled}`, async () => {
			const { automationService, configurationService, instantiationService, widget } = setup();
			await configurationService.setUserConfiguration(SESSIONS_SEND_LATER_ENABLED_SETTING, sendLaterEnabled);
			instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
			stubSessionsHostLayout(instantiationService);
			const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-help')!;
			const view = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-view')!;
			const schedule: IAutomationSchedule = { interval: 'once', runAt: '2027-01-01T10:00:00.000Z', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 };
			const pending = automation({ id: 'pending', name: 'Pending scheduled chat', purpose: 'scheduledChat', schedule });
			const hiddenShared = automation({ id: 'hidden-shared', ownership: 'repository', isCreatedByCurrentUser: false });
			const catalogues = [
				[pending],
				[{ ...pending, oneTimeDispatchedAt: '2027-01-01T10:00:00.000Z' }],
				[automation({ schedule })],
				[pending, automation({ id: 'shared', ownership: 'repository' })],
				[hiddenShared],
				[{ ...hiddenShared, enabled: false }],
				[pending, hiddenShared],
			];

			assert.deepStrictEqual(catalogues.map(items => {
				automationService.setAutomations(items);
				const helpProvider = disposables.add(instantiationService.invokeFunction(accessor => help.getProvider(accessor))!);
				const viewProvider = disposables.add(instantiationService.invokeFunction(accessor => view.getProvider(accessor))!);
				return {
					widget: widget.element.querySelector<HTMLElement>('.automations-built-in-templates')!.checkVisibility(),
					help: helpProvider.provideContent().includes('Built-in Templates section'),
					view: viewProvider.provideContent().includes('\nBuilt-in Templates\n'),
				};
			}), [
				{ widget: sendLaterEnabled, help: sendLaterEnabled, view: sendLaterEnabled },
				{ widget: sendLaterEnabled, help: sendLaterEnabled, view: sendLaterEnabled },
				{ widget: false, help: false, view: false },
				{ widget: sendLaterEnabled, help: sendLaterEnabled, view: sendLaterEnabled },
				{ widget: true, help: true, view: true },
				{ widget: true, help: true, view: true },
				{ widget: sendLaterEnabled, help: sendLaterEnabled, view: sendLaterEnabled },
			]);
		});
	}

	test('accessibility help describes visible templates independently of catalogue completeness', () => {
		const { automationService, instantiationService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-help');
		assert.ok(help);
		const describesBuiltInTemplates = () => {
			const provider = disposables.add(instantiationService.invokeFunction(accessor => help.getProvider(accessor))!);
			assert.ok(provider);
			disposables.add(provider);
			return provider.provideContent().includes('Built-in Templates section');
		};
		const states: readonly AutomationCatalogueState[] = ['loading', 'unavailable', 'error', 'ready'];
		const emptyCatalogueHelp = states.map(state => {
			automationService.setCatalogueState(state);
			return describesBuiltInTemplates();
		});
		automationService.setAutomations([automation()]);

		assert.deepStrictEqual({
			emptyCatalogueHelp,
			populatedCatalogueHelp: describesBuiltInTemplates(),
		}, {
			emptyCatalogueHelp: [true, true, true, true],
			populatedCatalogueHelp: false,
		});
	});

	test('accessibility help explains prompt-only automation creation', () => {
		const { instantiationService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-help');
		assert.ok(help);
		const provider = instantiationService.invokeFunction(accessor => help.getProvider(accessor));
		assert.ok(provider);
		disposables.add(provider);
		assert.ok(provider.provideContent().includes('When creating an automation, you only need to enter a prompt. An empty name is derived from the prompt, and the target defaults to No workspace unless one is already supplied. An available Agent Host that supports the target is still required.'));
		assert.deepStrictEqual(provider.provideContent().split('\n').filter(line => line.startsWith('Create with Agent')), [
			'Create with Agent opens a new session with /automate prefilled and the input focused. It is the only creation button in the empty state. When automation cards are visible, Create with Agent appears in the view header and is followed by a secondary Create Manually split button. Activate Create Manually to open the automation dialog, or use its adjacent More Actions dropdown to import an automation. Use Left Arrow and Right Arrow to move between header actions and the parts of the split button. Press Enter or Space to activate a control. Create Manually remains available while chat is not ready.',
		]);
		assert.ok(provider.provideContent().includes('Activate Got It or the highlighted button to continue to the new session draft, or press Escape to dismiss it and stay in Automations.'));
		assert.ok(provider.provideContent().includes('Existing attachments are kept. Choose View Draft to return to the new session page without changing the draft, or Cancel to stay in Automations.'));
	});

	for (const panelAvailable of [true, false]) {
		test(`accessibility help ${panelAvailable ? 'explains' : 'omits'} Terminal and Output access when the custom view ${panelAvailable ? 'keeps' : 'does not keep'} the panel`, () => {
			const { instantiationService } = setup();
			instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
			stubSessionsHostLayout(instantiationService);
			CustomViewAllowsPanelContext.bindTo(instantiationService.get(IContextKeyService)).set(panelAvailable);
			const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-help');
			assert.ok(help);
			const provider = disposables.add(instantiationService.invokeFunction(accessor => help.getProvider(accessor))!);

			assert.strictEqual(provider.provideContent().includes('New local terminals start in your user profile because this view has no active session workspace.'), panelAvailable);
		});
	}

	test('accessibility help explains the disconnected remote management link', () => {
		const { instantiationService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-help')!;
		const provider = disposables.add(instantiationService.invokeFunction(accessor => help.getProvider(accessor))!);
		assert.ok(provider.provideContent().includes('the remote status shows how many dev tunnels are detected followed by Manage Remotes. Tab to this link and press Enter or Space to open Remote Environments, where you can manage dev tunnels. GitHub Environments do not appear in this count.'));
	});

	test('accessibility help explains showing run sessions in the Sessions list', () => {
		const { instantiationService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-help');
		assert.ok(help);
		const provider = instantiationService.invokeFunction(accessor => help.getProvider(accessor));
		assert.ok(provider);
		disposables.add(provider);
		assert.deepStrictEqual(provider.provideContent().split('\n').filter(line => line.includes('Show in Sessions List')), [
			'Run sessions are listed here rather than in the Sessions list. Open a run\'s context menu and choose Show in Sessions List to also list its session there, or Hide from Sessions List to list it only here again, even after later messages. The sessions.list.showAutomationSessions setting controls when run sessions automatically also appear in the Sessions list: always, after you send a message in one, or never.',
		]);
	});

	test('accessibility help explains the unified Trigger picker and local weekdays', () => {
		const { instantiationService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-help');
		assert.ok(help);
		const provider = instantiationService.invokeFunction(accessor => help.getProvider(accessor));
		assert.ok(provider);
		disposables.add(provider);
		const content = provider.provideContent();
		assert.deepStrictEqual({
			localWeekdays: content.includes('Monday through Friday at the same local time, without choosing a day of the week'),
			cloudRestriction: content.includes('Weekdays is not available for Cloud automations'),
			unifiedTrigger: content.includes('Trigger picker combines Weekly, Daily, Hourly, Issue, Pull Request, and Manual in one control'),
			eventControls: content.includes('Issue uses one Event. For Pull Request, activate the Event button to open a searchable checklist'),
			preservation: content.includes('editing other fields keeps the saved triggers'),
			eventColumn: content.includes('Event appears to the right of Trigger'),
			advancedFilters: content.includes('Expand Advanced Settings below them to configure optional filters'),
			requiredFields: content.includes('Required event fields appear directly below the Trigger and Event row'),
			requiredHover: content.includes('Create remains unavailable until they are completed, and its hover explains what is missing'),
			sharedFilters: content.includes('it appears once and applies to each of those events'),
			eventDuplication: content.includes('is unavailable for event-triggered automations'),
			cloudExport: content.includes('Cloud automations do not currently offer Export'),
			sharedOwnership: content.includes('Your automations and Shared automations sections'),
		}, { localWeekdays: true, cloudRestriction: true, unifiedTrigger: true, eventControls: true, preservation: true, eventColumn: true, advancedFilters: true, requiredFields: true, requiredHover: true, sharedFilters: true, eventDuplication: true, cloudExport: true, sharedOwnership: true });
	});

	test('accessibility help describes the cloud switch whenever cloud automations are enabled', () => {
		const { automationService, instantiationService, sessionsManagementService } = setup();
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() { });
		stubSessionsHostLayout(instantiationService);
		const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'sessions-automations-help');
		assert.ok(help);
		const content = () => {
			const provider = instantiationService.invokeFunction(accessor => help.getProvider(accessor));
			assert.ok(provider);
			disposables.add(provider);
			return provider.provideContent();
		};
		const disabled = content().includes('a Run in the cloud switch, described as Preview, follows the Name field');
		sessionsManagementService.providerSessionTypes = [{ providerId: 'cloud', sessionType: { id: 'cloud-agent', label: 'Cloud', icon: Codicon.cloud, authRequirement: SessionTypeAuthRequirement.None } }];
		automationService.getProviderConfiguration = id => id === 'cloud' ? upcastPartial<IAutomationProviderConfiguration>({ sessionTypes: ['cloud-agent'] }) : undefined;
		const enabled = content();
		assert.deepStrictEqual({
			disabled,
			enabledBeforeCreation: enabled.includes('When creating an automation and cloud automations are enabled, a Run in the cloud switch, described as Preview, follows the Name field'),
			triggerPlacement: enabled.includes('Trigger follows the tools controls'),
		}, { disabled: false, enabledBeforeCreation: true, triggerPlacement: true });
	});

	test('accessible view distinguishes loading, unavailable, and error from confirmed empty', () => {
		assert.deepStrictEqual({
			loading: buildAutomationsAccessibleContent([], [], 'loading').split('\n').slice(0, 2),
			unavailable: buildAutomationsAccessibleContent([], [], 'unavailable', undefined, [{ id: 'remote-build-host', label: 'Remote build host' }]).split('\n').slice(0, 2),
			error: buildAutomationsAccessibleContent([], [], 'error').split('\n').slice(0, 2),
		}, {
			loading: ['Automations', 'Loading automations.'],
			unavailable: ['Automations', 'Automations are unavailable on Remote build host.'],
			error: ['Automations', 'Unable to load automations.'],
		});
	});

	test('accessible view explains incompatible host upgrade requirements', () => {
		const reason = 'Update this Agent Host to support autonomous automations.';
		const providers = [{ id: 'remote', label: 'Remote host', unavailableReason: reason }];
		const content = buildAutomationsAccessibleContent([], [], 'unavailable', [], providers);
		assert.deepStrictEqual(content.split('\n').slice(0, 2), [
			'Automations', `Automations are unavailable on Remote host. ${reason}`,
		]);
	});

	test('accessible view offers templates without claiming an incomplete catalogue is empty', () => {
		const states: readonly AutomationCatalogueState[] = ['loading', 'unavailable', 'error', 'ready'];
		const contents = states.map(state => {
			const content = buildAutomationsAccessibleContent([], [], state);
			return {
				state,
				claimsEmpty: content.includes('No automations.'),
				templatesIncluded: AUTOMATION_TEMPLATES.every(template => content.includes(template.name) && content.includes(template.description)),
			};
		});

		assert.deepStrictEqual(contents, [
			{ state: 'loading', claimsEmpty: false, templatesIncluded: true },
			{ state: 'unavailable', claimsEmpty: false, templatesIncluded: true },
			{ state: 'error', claimsEmpty: false, templatesIncluded: true },
			{ state: 'ready', claimsEmpty: true, templatesIncluded: true },
		]);
	});

	test('accessible view reports partial catalogue state with saved automations', () => {
		const loadingContent = buildAutomationsAccessibleContent([automation()], [], 'loading');
		const content = buildAutomationsAccessibleContent([automation()], [], 'unavailable', undefined, [{ id: 'remote-build-host', label: 'Remote build host' }]);
		const errorContent = buildAutomationsAccessibleContent([automation()], [], 'error');
		assert.deepStrictEqual({
			loadingIncluded: loadingContent.includes('Additional automations are loading.'),
			loadingAfterAutomation: loadingContent.indexOf('Daily review, enabled') < loadingContent.indexOf('Additional automations are loading.'),
			unavailableIncluded: content.includes('Automations are unavailable on Remote build host.'),
			unavailableAfterAutomation: content.indexOf('Daily review, enabled') < content.indexOf('Automations are unavailable on Remote build host.'),
			errorIncluded: errorContent.includes('Some automations could not be loaded.'),
			errorAfterAutomation: errorContent.indexOf('Daily review, enabled') < errorContent.indexOf('Some automations could not be loaded.'),
		}, {
			loadingIncluded: true,
			loadingAfterAutomation: true,
			unavailableIncluded: true,
			unavailableAfterAutomation: true,
			errorIncluded: true,
			errorAfterAutomation: true,
		});
	});

	test('running run shows needs-input indicator when session status transitions to NeedsInput', async () => {
		const { automationService, sessionsManagementService, widget } = setup();
		sessionsManagementService.sessionStatus.set(SessionStatus.InProgress, undefined);
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ status: 'running' })]);

		const card = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(card);
		assert.strictEqual(card.classList.contains('needs-input'), false);

		sessionsManagementService.sessionStatus.set(SessionStatus.NeedsInput, undefined);
		await waitForSessionActions();

		const updatedCard = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(updatedCard);
		assert.strictEqual(updatedCard.classList.contains('needs-input'), true);
		assert.ok(getSessionAction(widget, 'Stop'));
	});

	test('needs-input indicator reverts when session status returns to InProgress', () => {
		const { automationService, sessionsManagementService, widget } = setup();
		sessionsManagementService.sessionStatus.set(SessionStatus.InProgress, undefined);
		automationService.setAutomations([automation()]);
		automationService.setRuns([run({ status: 'running' })]);
		sessionsManagementService.sessionStatus.set(SessionStatus.NeedsInput, undefined);

		assert.strictEqual(widget.element.querySelector('.automations-run-session-list .session-item')?.classList.contains('needs-input'), true);

		sessionsManagementService.sessionStatus.set(SessionStatus.InProgress, undefined);

		const card = widget.element.querySelector<HTMLElement>('.automations-run-session-list .session-item');
		assert.ok(card);
		assert.strictEqual(card.classList.contains('needs-input'), false);
	});
});

suite('AutomationsCustomViewContribution — context key', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(automationsEnabled = true, modal?: boolean, configuredEnabled = automationsEnabled) {
		const automationService = new FakeAutomationService();
		const contextKeyService = new MockContextKeyService();
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(automationsEnabled);
		let restore: boolean | undefined;
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAutomationService, automationService);
		const configurationService = new TestConfigurationService({ [CHAT_AUTOMATIONS_ENABLED_SETTING]: configuredEnabled, [AUTOMATIONS_MODAL_SETTING]: modal });
		instantiationService.stub(IConfigurationService, configurationService);
		let registrations = 0;
		let unregisters = 0;
		instantiationService.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(ICustomViewService, new class extends mock<ICustomViewService>() {
			override readonly activeCustomView = constObservable(undefined);
			override registerCustomView(_descriptor: ICustomViewDescriptor, options?: { readonly restore?: boolean }) {
				registrations++;
				restore = options?.restore;
				return toDisposable(() => unregisters++);
			}
			override hideCustomView() { }
		}());
		instantiationService.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() {
			override register() { return { dispose() { } }; }
		}());
		const contribution = disposables.add(instantiationService.createInstance(AutomationsCustomViewContribution));
		return { automationService, contextKeyService, contribution, restore, configurationService, get registrations() { return registrations; }, get unregisters() { return unregisters; } };
	}

	test('AutomationsHasItemsContext follows the automations observable (empty → non-empty → empty)', () => {
		const { automationService, contextKeyService } = setup();

		assert.strictEqual(contextKeyService.getContextKeyValue(AutomationsHasItemsContext.key), false, 'initially false');

		automationService.setAutomations([automation()]);
		assert.strictEqual(contextKeyService.getContextKeyValue(AutomationsHasItemsContext.key), true, 'true when non-empty');

		automationService.setAutomations([]);
		assert.strictEqual(contextKeyService.getContextKeyValue(AutomationsHasItemsContext.key), false, 'false when empty again');
	});

	test('restores the Automations view only when the feature is enabled', () => {
		assert.deepStrictEqual({
			enabled: setup(true).restore,
			disabled: setup(false).restore,
			configuredButUnavailable: setup(false, false, true).restore,
		}, {
			enabled: true,
			disabled: false,
			configuredButUnavailable: false,
		});
	});

	test('absent and OFF preserve registration; ON and live transitions release the cards view', async () => {
		const absent = setup();
		const off = setup(true, false);
		const on = setup(true, true);
		const before = [absent.registrations, off.registrations, on.registrations];
		await off.configurationService.setUserConfiguration(AUTOMATIONS_MODAL_SETTING, true);
		off.configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === AUTOMATIONS_MODAL_SETTING,
			affectedKeys: new Set([AUTOMATIONS_MODAL_SETTING]),
			change: { keys: [AUTOMATIONS_MODAL_SETTING], overrides: [] },
			source: ConfigurationTarget.USER,
		});
		assert.deepStrictEqual({ before, unregisters: off.unregisters, refreshes: off.automationService.refreshCalls }, {
			before: [1, 1, 0], unregisters: 1, refreshes: 0,
		});
	});

	/** The cards view's contribution and Manage Automations, with Automations on and the modal setting as given. */
	function contributionServices(modal: boolean, { activeView, desiredView, aiDisabled = false, configured = true }: { activeView?: string; desiredView?: string; aiDisabled?: boolean; configured?: boolean } = {}) {
		const calls: string[] = [];
		const services = disposables.add(new TestInstantiationService());
		const telemetryService = new TestExperimentTriggerTelemetryService();
		services.stub(ITelemetryService, telemetryService);
		// Unless the user chose it, the modal setting's value is its default, as an experiment sets it.
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				const value = this.getValue(key) as T;
				return key === AUTOMATIONS_MODAL_SETTING && !configured ? { value, defaultValue: value } : super.inspect<T>(key);
			}
		}({ [CHAT_AUTOMATIONS_ENABLED_SETTING]: true, [AUTOMATIONS_MODAL_SETTING]: modal, [ChatAIDisabledSettingId]: aiDisabled });
		services.stub(IConfigurationService, configurationService);
		const contextKeyService = new MockContextKeyService();
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(true);
		services.stub(IContextKeyService, contextKeyService);
		const automationService = new FakeAutomationService();
		services.stub(IAutomationService, automationService);
		services.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		services.stub(IActionViewItemService, new class extends mock<IActionViewItemService>() {
			override register() { return { dispose() { } }; }
		}());
		services.stub(ICustomViewService, new class extends mock<ICustomViewService>() {
			override readonly activeCustomView = constObservable<ICustomViewDescriptor | undefined>(activeView ? upcastPartial<ICustomViewDescriptor>({ id: activeView }) : undefined);
			override readonly desiredCustomViewId = desiredView;
			override registerCustomView() { return toDisposable(() => { }); }
			override showCustomView() { }
			override hideCustomView() { calls.push('hide'); }
		}());
		services.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string): Promise<T> {
				// The modal takes the hand-off as it opens, which skips its first refresh.
				registerAutomationCatalogueRefresh(disposables.add(new DisposableStore()), automationService, new NullLogService(), undefined, 'modal');
				calls.push(automationService.refreshCalls === 0 ? `${id} keeping the catalogue` : id);
				return undefined as T;
			}
		}());
		services.stub(IEditorService, new class extends mock<IEditorService>() {
			override async openEditor() { return undefined; }
		}());
		return { services, configurationService, calls, automationService, triggers: telemetryService.triggers };
	}

	test('turning the modal on while the cards view shows opens the modal in its place and keeps the catalogue', async () => {
		const turnOn = async (activeView: string | undefined, aiDisabled = false) => {
			const { services, configurationService, calls, automationService } = contributionServices(false, { activeView, aiDisabled });
			disposables.add(services.createInstance(AutomationsCustomViewContribution));
			await configurationService.setUserConfiguration(AUTOMATIONS_MODAL_SETTING, true);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: key => key === AUTOMATIONS_MODAL_SETTING,
				affectedKeys: new Set([AUTOMATIONS_MODAL_SETTING]),
				change: { keys: [AUTOMATIONS_MODAL_SETTING], overrides: [] },
				source: ConfigurationTarget.USER,
			});
			await timeout(0);
			registerAutomationCatalogueRefresh(disposables.add(new DisposableStore()), automationService, new NullLogService(), undefined, 'modal');
			return { calls, leftOver: automationService.refreshCalls };
		};
		assert.deepStrictEqual({
			showing: await turnOn(AUTOMATIONS_CUSTOM_VIEW_ID),
			elsewhere: await turnOn(undefined),
			aiDisabled: await turnOn(AUTOMATIONS_CUSTOM_VIEW_ID, true),
		}, {
			showing: { calls: ['hide', 'sessionsView.manageAutomations keeping the catalogue'], leftOver: 1 },
			elsewhere: { calls: [], leftOver: 1 },
			aiDisabled: { calls: ['hide'], leftOver: 1 },
		});
	});

	test('manage command opts into a required singleton modal only for ON', async () => {
		const results: string[] = [];
		const services = disposables.add(new TestInstantiationService());
		const configurationService = new TestConfigurationService({ [CHAT_AUTOMATIONS_ENABLED_SETTING]: true });
		services.stub(IConfigurationService, configurationService);
		services.stub(ITelemetryService, NullTelemetryService);
		services.stub(ICustomViewService, new class extends mock<ICustomViewService>() {
			override showCustomView() { results.push('cards'); }
			override hideCustomView() { results.push('hide'); }
		}());
		services.stub(IEditorService, new class extends mock<IEditorService>() {
			override async openEditor() {
				results.push('modal');
				return undefined;
			}
		}());
		const command = CommandsRegistry.getCommand('sessionsView.manageAutomations');
		assert.ok(command);
		for (const value of [undefined, false, true]) {
			await configurationService.setUserConfiguration(AUTOMATIONS_MODAL_SETTING, value);
			await services.invokeFunction(accessor => command.handler(accessor));
		}
		const input = disposables.add(AutomationsEditorInput.getOrCreate());
		assert.deepStrictEqual({
			results,
			requiresModal: !!(input.capabilities & EditorInputCapabilities.RequiresModal),
			singleton: !!(input.capabilities & EditorInputCapabilities.Singleton),
		}, { results: ['cards', 'cards', 'hide', 'modal'], requiresModal: true, singleton: true });
	});

	test('opening Automations and bringing it back at startup log the modal experiment trigger in every arm, unless the setting is the user\'s own', async () => {
		const triggers = async (modal: boolean, configured: boolean, open: (services: TestInstantiationService) => unknown) => {
			// The window closed with Automations open.
			const fixture = contributionServices(modal, { desiredView: AUTOMATIONS_CUSTOM_VIEW_ID, configured });
			await open(fixture.services);
			return fixture.triggers;
		};
		const restore = (services: TestInstantiationService) => disposables.add(services.createInstance(AutomationsCustomViewContribution));
		const command = (services: TestInstantiationService) => services.invokeFunction(accessor => CommandsRegistry.getCommand('sessionsView.manageAutomations')!.handler(accessor));
		const result = {
			restore: { cards: await triggers(false, false, restore), modal: await triggers(true, false, restore), configured: await triggers(true, true, restore) },
			command: { cards: await triggers(false, false, command), modal: await triggers(true, false, command), configured: await triggers(true, true, command) },
		};
		disposables.add(AutomationsEditorInput.getOrCreate());
		const trigger = ['config.chat.automations.modal'];
		assert.deepStrictEqual(result, {
			restore: { cards: trigger, modal: trigger, configured: [] },
			command: { cards: trigger, modal: trigger, configured: [] },
		});
	});
});
