/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ITableContextMenuEvent } from '../../../../base/browser/ui/table/table.js';
import { DomScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { IVerticalSashLayoutProvider, Orientation, Sash, SashState } from '../../../../base/browser/ui/sash/sash.js';
import { Switch } from '../../../../base/browser/ui/toggle/switch.js';
import { ActionRunner } from '../../../../base/common/actions.js';
import { disposableTimeout, IntervalTimer, RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { autorun, IReader, observableSignal, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/resources.js';
import { ScrollbarVisibility } from '../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IExtensionRemoteAgentHostsService } from '../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { IMissionControlEnvironmentService } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { agentHostAuthority } from '../../../../platform/agentHost/common/agentHostUri.js';
import { getEntryAddress, IRemoteAgentHostService, readSSHRemoteAgentHostEntries, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IWSLRemoteAgentHostService, WSL_ADDRESS_PREFIX } from '../../../../platform/agentHost/common/wslRemoteAgentHost.js';
import { BrowserViewCommandId } from '../../../../platform/browserView/common/browserView.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ResultKind } from '../../../../platform/keybinding/common/keybindingResolver.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { RawWorkbenchListFocusContextKey, WorkbenchTable, WorkbenchTreeFindOpen, WorkbenchTreeStickyScrollFocused } from '../../../../platform/list/browser/listService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { IAutomationDescriptor, IAutomationRun } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { IAutomationDialogService } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { IAutomationService, IAutomationProviderDescriptor } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { observableShowSharedAutomationsByOthers } from '../../../../workbench/contrib/chat/common/automations/automationViewState.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { hasAutomationEventTrigger } from '../../../../workbench/contrib/chat/common/automations/automationTriggers.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING, CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING } from '../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAgentPluginService } from '../../../../workbench/contrib/chat/common/plugins/agentPluginService.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING } from '../../../../workbench/contrib/sessions/common/chatConstants.js';
import { OPEN_REMOTES_EDITOR_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { AgentsWindowMenus } from '../../../browser/agentsWindowMenus.js';
import { ShowSharedAutomationsByOthersContext } from '../../../common/agentsWindowContextKeys.js';
import { formatSchedule, getAutomationsViewContent, getAutomationRemoteStatusPresentation, getConnectedAutomationRemoteCount, getUnavailableAutomationsReasons } from '../../sessions/browser/views/automationCataloguePresentation.js';
import { automationRunWithLocalProgress, isLocalAutomationRunStarting } from '../../sessions/browser/views/automationRunProgress.js';
import { IAutomationTemplate, readAutomationTemplates } from '../../sessions/browser/views/automationTemplates.js';
import { AutomationCommands } from './automationCommands.js';
import { AutomationImportDropTarget } from './automationImportDropTarget.js';
import { setAutomationDialogInlineHost } from './automationDialogService.js';
import { withAutomationDialogPersistenceTelemetry } from './automationTelemetry.js';
import { IAutomationRunDispatch } from '../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { getAutomationAfterDate } from '../../../../platform/agentHost/common/automationDisableConditions.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionArtifactKind, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';
import { AutomationModalRowCloudContext, AutomationModalRowEventContext, AutomationModalRowExternalContext, AutomationModalRowHasLimitsContext, AutomationModalRowCanDeleteContext, AutomationModalRowCanRunContext, AutomationModalRowCanUpdateContext, AutomationModalRowEnabledContext, AutomationModalMenuInPanelContext, AutomationsModalContext, AutomationsModalHasOthersContext, AutomationsModalPanelOpenContext, createAutomationsModalActionViewItem, IAutomationsModalActionContext } from './automationsModalActions.js';
import { AUTOMATION_TABLE_ROW_HEIGHT, AutomationCategory, AutomationCellRenderer, AutomationColumn, AutomationRow, AutomationRunState, automationTableColumns, formatAutomationRunTime, getAutomationEnablementText, getAutomationRunStatePresentation, renderAutomationRunStateIcon } from './automationsTableRenderers.js';
import { AutomationsModalHistory, IAutomationsModalHistoryRecovery, IAutomationsModalRerun } from './automationsModalHistory.js';
import { IAutomationSampleResult, readAutomationSampleResults } from './automationsModalSampleResults.js';
import { compareAutomationSortItems, formatAutomationFullDateTime, getAutomationActivity, getAutomationDefaultSortDescending, getAutomationEnablement, getAutomationRerunState, getAutomationScheduleSummary } from './automationsModalPresentation.js';
import './media/automationsModal.css';

type AutomationsModalPage = 'automations' | 'runs' | 'templates';

/** Enabled shows automations that are on and haven't ended, Disabled those that are off, ended or already ran once. */
type AutomationStateFilter = 'enabled' | 'disabled' | 'all';

interface IAutomationsModalStatusItem {
	readonly severity: 'progress' | 'info' | 'warning' | 'error';
	readonly text: string;
	/** What happened and what to do about it, for the hover and accessible text. */
	readonly details: string;
}

const PANEL_WIDTH_STORAGE_KEY = 'sessions.automations.modal.panelWidth';
/** The narrowest the details panel can be dragged. */
const PANEL_MIN_WIDTH = 320;
/** How much of the table always shows to the left of the panel, so it reads as a panel over the table. */
const PANEL_TABLE_STRIP = 200;
/** Edit and create forms need more room than details. */
const PANEL_FORM_WIDTH = 580;
const NARROW_WIDTH = 760;
const CLOSE_MODAL_EDITOR_COMMAND_ID = 'workbench.action.closeModalEditor';
const CLOSE_PANEL_COMMAND_ID = 'sessions.automations.modal.closePanel';

const liveWidgets = new Set<AutomationsModalWidget>();

/** Borderless icon buttons for panel headers; CSS supplies hover and focus. */
const iconButtonStyles = { ...defaultButtonStyles, secondary: true, buttonSecondaryBorder: undefined, buttonSecondaryBackground: undefined, buttonSecondaryHoverBackground: undefined, buttonSecondaryForeground: undefined };

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CLOSE_PANEL_COMMAND_ID,
			title: localize2('automations.modal.closePanel', "Close Automation Panel"),
			precondition: AutomationsModalPanelOpenContext,
			// One step above each Close Modal Editor binding, yielding to the same widgets it yields to.
			keybinding: [{
				primary: KeyCode.Escape,
				weight: KeybindingWeight.WorkbenchContrib + 11,
				when: ContextKeyExpr.and(AutomationsModalPanelOpenContext, EditorContextKeys.focus.toNegated(), RawWorkbenchListFocusContextKey.negate()),
			}, {
				primary: KeyCode.Escape,
				weight: KeybindingWeight.EditorContrib,
				when: ContextKeyExpr.and(AutomationsModalPanelOpenContext, EditorContextKeys.focus),
			}, {
				primary: KeyCode.Escape,
				weight: KeybindingWeight.WorkbenchContrib + 2,
				when: ContextKeyExpr.and(AutomationsModalPanelOpenContext, RawWorkbenchListFocusContextKey, WorkbenchTreeFindOpen.negate(), WorkbenchTreeStickyScrollFocused.negate()),
			}],
		});
	}

	run(): void {
		const active = dom.getActiveElement();
		const widgets = [...liveWidgets];
		(widgets.find(widget => !!active && widget.domNode.contains(active)) ?? widgets.at(-1))?.closeTopLayer();
	}
});

interface IOpenForm {
	readonly cancellation: CancellationTokenSource;
	/** Automations that existed when the form opened, to find the one it creates. */
	readonly knownIds: ReadonlySet<string>;
}

interface IResultLink {
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly description: string;
	/** Opens in the integrated browser rather than in the session. */
	readonly web?: boolean;
	readonly open: () => Promise<void>;
}

export class AutomationsModalWidget extends Disposable implements IVerticalSashLayoutProvider {
	readonly domNode: HTMLElement;
	protected readonly table: WorkbenchTable<AutomationRow>;
	private readonly search: InputBox;
	private readonly main: HTMLElement;
	private readonly topbar: HTMLElement;
	private readonly content: HTMLElement;
	private readonly tableContainer: HTMLElement;
	private readonly tableInner: HTMLElement;
	private readonly tableScrollable: DomScrollableElement;
	private readonly tableMinWidth: number;
	private readonly toggleRenderer: AutomationCellRenderer;
	private readonly message: HTMLElement;
	private readonly statusContainer: HTMLElement;
	private readonly statusItems: HTMLElement;
	private readonly manageRemotesButton: Button;
	private readonly refreshButton: Button;
	private statusText = '';
	private renderedStatus = '';
	/** A refresh the person asked for, so a second request waits for it instead of repeating it. */
	private userRefresh: Promise<void> | undefined;
	private readonly refreshing = observableValue(this, false);
	private readonly refreshError = observableValue<string | undefined>(this, undefined);
	/** Remote management is on and a remote that Remote Environments can reconnect is disconnected or unavailable. */
	private readonly canManageRemotes = observableValue(this, false);
	/** The Sessions lists recover with the top bar's guarded Refresh and Manage Remotes, which a page or the panel can hide. */
	private readonly historyRecovery: IAutomationsModalHistoryRecovery = {
		refreshing: this.refreshing,
		canManageRemotes: this.canManageRemotes,
		refresh: () => this.refreshNow(),
		manageRemotes: () => this.openRemotes(),
	};
	/** Recomputes what depends on the clock, such as computed next runs and passed end dates. */
	private readonly clock = observableSignal(this);
	private remoteStatus: {
		readonly managementEnabled: boolean;
		readonly tunnels: number;
		readonly connected: number;
		readonly unavailable: readonly IAutomationProviderDescriptor[];
		readonly remoteUnavailable: boolean;
		readonly cloudDisabled: boolean;
	} = { managementEnabled: false, tunnels: 0, connected: 0, unavailable: [], remoteUnavailable: false, cloudDisabled: false };
	private readonly description: HTMLElement;
	private readonly runsPage: HTMLElement;
	private readonly templatesPage: HTMLElement;
	private readonly runsHistory = this._register(new MutableDisposable<AutomationsModalHistory>());
	private readonly templateDisposables = this._register(new DisposableStore());
	private templateRows: HTMLElement[] = [];
	private readonly detail: HTMLElement;
	private readonly detailLayer: HTMLElement;
	private readonly detailIcon: HTMLElement;
	private readonly detailTitle: HTMLElement;
	private readonly detailState: HTMLElement;
	private readonly detailSwitch: Switch;
	/** The state and switch in the panel header, which explain themselves on hover. */
	private readonly detailEnablement: HTMLElement;
	private detailEnablementText = '';
	private readonly detailContent: HTMLElement;
	private readonly detailPrompt: HTMLElement;
	private readonly detailActions: HTMLElement;
	private readonly detailStatus: HTMLElement;
	private readonly detailResults: HTMLElement;
	private readonly historyHost: HTMLElement;
	private readonly detailFacts: HTMLElement;
	private readonly detailRender = this._register(new DisposableStore());
	private readonly promptRender = this._register(new DisposableStore());
	private readonly closeDetailButton: Button;
	private readonly formLayer: HTMLElement;
	private readonly formTitle: HTMLElement;
	private readonly formHost: HTMLElement;
	private form: IOpenForm | undefined;
	private readonly pendingFocus = this._register(new MutableDisposable());
	private pendingCreation: { readonly knownIds: ReadonlySet<string>; readonly until: number } | undefined;
	private readonly sash: Sash;
	private panelWidth: number | undefined;
	private sashStartWidth = 0;
	private readonly panelOpenContext: IContextKey<boolean>;
	private readonly scopedContext: IContextKeyService;
	private readonly history = this._register(new MutableDisposable<AutomationsModalHistory>());
	private readonly scopedInstantiationService: IInstantiationService;
	private readonly heading: HTMLElement;
	private readonly categories = new Map<AutomationCategory, { readonly element: HTMLButtonElement; readonly count: HTMLElement }>();
	private readonly pageButtons = new Map<Exclude<AutomationsModalPage, 'automations'>, HTMLButtonElement>();
	private readonly stateSegments: { readonly filter: AutomationStateFilter; readonly element: HTMLButtonElement; readonly count: HTMLElement }[] = [];
	private readonly sortHeaders: { readonly column: AutomationColumn; readonly header: HTMLElement; readonly button: HTMLButtonElement; readonly icon: HTMLElement }[] = [];
	private readonly segmentsContainer: HTMLElement;
	private readonly searchContainer: HTMLElement;
	private rows: AutomationRow[] = [];
	private allRows: AutomationRow[] = [];
	private readonly latestRuns = new Map<string, IAutomationRun>();
	/** The newest finished run per automation, whose result stays in view while a new run is going. */
	private readonly latestFinishedRuns = new Map<string, IAutomationRun>();
	/** The details' focusable controls by key, so a re-render can give focus to the replacement. */
	private readonly detailFocusTargets = new Map<string, HTMLElement>();
	private sampleResults: ReadonlyMap<string, IAutomationSampleResult> = new Map();
	private category: AutomationCategory = 'all';
	private page: AutomationsModalPage = 'automations';
	private stateFilter: AutomationStateFilter = 'enabled';
	/** Automations the person opened or acted on stay in view until the filter or category changes, so a row or its open details don't disappear when its state changes. */
	private readonly keptRows = new Set<string>();
	private sort: AutomationColumn = 'name';
	private descending = false;
	private selectedId: string | undefined;
	private expandedPrompt: string | undefined;
	private readonly pending = new Set<string>();
	private readonly startingRuns = observableValue<ReadonlyMap<string, ReadonlySet<string>>>(this, new Map());
	private readonly actionContext: IAutomationsModalActionContext;
	private readonly actionRunner: ActionRunner;

	constructor(
		container: HTMLElement,
		openWithAgent: () => Promise<void>,
		private readonly openRunSession: (resource: URI) => Promise<void>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAutomationService private readonly automationService: IAutomationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextViewService contextViewService: IContextViewService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ICommandService private readonly commandService: ICommandService,
		@IHoverService private readonly hoverService: IHoverService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IRemoteAgentHostService remoteAgentHostService: IRemoteAgentHostService,
		@IMissionControlEnvironmentService missionControlEnvironmentService: IMissionControlEnvironmentService,
		@IExtensionRemoteAgentHostsService extensionRemoteAgentHostsService: IExtensionRemoteAgentHostsService,
		@IWSLRemoteAgentHostService wslRemoteAgentHostService: IWSLRemoteAgentHostService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IChatService chatService: IChatService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();
		this.domNode = dom.append(container, dom.$('.automations-modal-widget'));
		this._register(toDisposable(() => this.domNode.remove()));
		liveWidgets.add(this);
		this._register(toDisposable(() => liveWidgets.delete(this)));
		this._register(toDisposable(() => this.form?.cancellation.cancel()));
		// Focused buttons swallow Escape, so take the close-panel keybinding before they see it, as the modal part does for its own.
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			const resolved = keybindingService.softDispatch(keyboardEvent, keyboardEvent.target);
			if (resolved.kind === ResultKind.KbFound && resolved.commandId === CLOSE_PANEL_COMMAND_ID && !resolved.isBubble) {
				const shouldPreventDefault = keybindingService.dispatchEvent(keyboardEvent, keyboardEvent.target);
				keyboardEvent.stopPropagation();
				if (shouldPreventDefault) {
					keyboardEvent.preventDefault();
				}
			}
		}, true));
		const scopedContext = this.scopedContext = this._register(contextKeyService.createScoped(this.domNode));
		const scopedInstantiationService = this.scopedInstantiationService = this._register(instantiationService.createChild(new ServiceCollection([IContextKeyService, scopedContext])));
		AutomationsModalContext.bindTo(scopedContext).set(true);
		this.panelOpenContext = AutomationsModalPanelOpenContext.bindTo(scopedContext);
		const hasOthersContext = AutomationsModalHasOthersContext.bindTo(scopedContext);
		const showOthersContext = ShowSharedAutomationsByOthersContext.bindTo(scopedContext);
		const showSharedByOthers = observableShowSharedAutomationsByOthers(this, storageService, this._store);
		const storedWidth = storageService.getNumber(PANEL_WIDTH_STORAGE_KEY, StorageScope.PROFILE);
		this.panelWidth = storedWidth && storedWidth >= PANEL_MIN_WIDTH ? storedWidth : undefined;
		const actionContext: IAutomationsModalActionContext = this.actionContext = { openWithAgent, runAutomation: automation => this.runAutomation(automation) };
		const actionRunner = this.actionRunner = this._register(new ActionRunner());
		this._register(actionRunner.onDidRun(event => {
			if (event.error) {
				this.reportError(event.error);
			}
		}));

		// Sidebar: the catalogue's filters, then pages for the sessions automations started and for templates.
		const navigation = dom.append(this.domNode, dom.$('nav.automations-modal-categories', { 'aria-label': localize('automations.modal.categories', "Automation categories") }));
		const categoryIcons: Record<AutomationCategory, ThemeIcon> = { all: Codicon.calendar, personal: Codicon.account, cloud: Codicon.cloud, repository: Codicon.repo };
		for (const category of ['all', 'personal', 'cloud', 'repository'] as const) {
			const element = this.createNavItem(navigation, categoryIcons[category], this.categoryLabel(category));
			element.dataset.category = category;
			const count = dom.append(element, dom.$('span.automations-modal-nav-count'));
			this.categories.set(category, { element, count });
			this._register(dom.addDisposableListener(element, dom.EventType.CLICK, () => {
				this.category = category;
				this.keptRows.clear();
				this.showPage('automations');
			}));
		}
		dom.append(navigation, dom.$('.automations-modal-nav-separator', { role: 'separator' }));
		for (const [page, icon, label] of [
			['runs', Codicon.history, localize('automations.modal.sessionsPage', "Sessions")],
			['templates', Codicon.library, localize('automations.modal.templatesPage', "Templates")],
		] as const) {
			const element = this.createNavItem(navigation, icon, label);
			element.dataset.page = page;
			this.pageButtons.set(page, element);
			this._register(dom.addDisposableListener(element, dom.EventType.CLICK, () => this.showPage(page)));
		}

		// Main column: state filters, connection status, refresh and search, the page, and the details panel over it.
		this.main = dom.append(this.domNode, dom.$('.automations-modal-main'));
		this.topbar = dom.append(this.main, dom.$('.automations-modal-topbar', { role: 'toolbar', 'aria-label': localize('automations.modal.filters', "Automation filters") }));
		this.segmentsContainer = dom.append(this.topbar, dom.$('.automations-modal-segments', { role: 'radiogroup', 'aria-label': localize('automations.modal.filter', "Filter automations by state") }));
		const segments: readonly [AutomationStateFilter, string, string][] = [
			['enabled', localize('automations.modal.onlyEnabled', "Enabled"), localize('automations.modal.onlyEnabledDescription', "Automations that are on and haven't ended, including ones on a host VS Code can't reach right now")],
			['disabled', localize('automations.modal.onlyDisabled', "Disabled"), localize('automations.modal.onlyDisabledDescription', "Automations that are off, have ended, or ran once and won't run again")],
			['all', localize('automations.modal.anyState', "All"), localize('automations.modal.anyStateDescription', "Every automation")],
		];
		for (const [index, [filter, label, description]] of segments.entries()) {
			const element = dom.append(this.segmentsContainer, dom.$<HTMLButtonElement>('button.automations-modal-segment', { type: 'button', role: 'radio' }));
			element.dataset.filter = filter;
			element.setAttribute('aria-description', description);
			dom.append(element, dom.$('span.automations-modal-segment-label')).textContent = label;
			const count = dom.append(element, dom.$('span.automations-modal-segment-count'));
			this.stateSegments.push({ filter, element, count });
			this._register(this.hoverService.setupDelayedHover(element, { content: description }));
			this._register(dom.addDisposableListener(element, dom.EventType.CLICK, () => this.setStateFilter(filter)));
			this._register(dom.addDisposableListener(element, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				const step = keyboardEvent.keyCode === KeyCode.RightArrow ? 1 : keyboardEvent.keyCode === KeyCode.LeftArrow ? -1 : 0;
				if (step) {
					dom.EventHelper.stop(event, true);
					const next = this.stateSegments[(index + step + this.stateSegments.length) % this.stateSegments.length];
					this.setStateFilter(next.filter);
					next.element.focus();
				}
			}));
		}
		// Connection and catalogue problems, each with the way to recover, in the space the Sort control used.
		this.statusContainer = dom.append(this.topbar, dom.$('.automations-modal-topbar-status'));
		this.statusItems = dom.append(this.statusContainer, dom.$('.automations-modal-topbar-status-items', { role: 'status', 'aria-live': 'polite' }));
		this._register(this.hoverService.setupDelayedHover(this.statusItems, () => ({ content: this.statusText })));
		this.manageRemotesButton = this._register(new Button(this.statusContainer, { ...iconButtonStyles, ariaLabel: localize('automations.modal.manageRemotes', "Manage Remotes") }));
		this.manageRemotesButton.element.classList.add('automations-modal-topbar-status-link');
		this.manageRemotesButton.label = localize('automations.modal.manageRemotes', "Manage Remotes");
		this._register(this.manageRemotesButton.onDidClick(() => void this.openRemotes()));
		this.refreshButton = this._register(new Button(this.topbar, { ...iconButtonStyles, supportIcons: true, ariaLabel: localize('automations.modal.refresh', "Refresh Automations") }));
		this.refreshButton.element.classList.add('automations-modal-icon-button', 'automations-modal-refresh');
		this.refreshButton.label = `$(${Codicon.refresh.id})`;
		this._register(this.hoverService.setupDelayedHover(this.refreshButton.element, { content: localize('automations.modal.refresh', "Refresh Automations") }));
		this._register(this.refreshButton.onDidClick(() => void this.refreshNow()));
		this.searchContainer = dom.append(this.topbar, dom.$('.automations-modal-search'));
		this.search = this._register(new InputBox(this.searchContainer, contextViewService, {
			placeholder: localize('automations.modal.search', "Search automations"),
			ariaLabel: localize('automations.modal.search', "Search automations"),
			inputBoxStyles: defaultInputBoxStyles,
		}));
		this._register(this.search.onDidChange(() => this.renderRows()));

		this.content = dom.append(this.main, dom.$('.automations-modal-content'));
		const pageHeader = dom.append(this.content, dom.$('.automations-modal-page-header'));
		const titles = dom.append(pageHeader, dom.$('.automations-modal-page-titles'));
		this.heading = dom.append(titles, dom.$('h2'));
		this.description = dom.append(titles, dom.$('p.automations-modal-description'));
		this._register(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, dom.append(pageHeader, dom.$('.automations-modal-actions')), AgentsWindowMenus.AutomationsModalToolbar, {
			ariaLabel: localize('automations.modal.actions', "Automation actions"),
			actionRunner,
			menuOptions: { arg: actionContext },
			actionViewItemProvider: (action, options) => createAutomationsModalActionViewItem(action, options, scopedInstantiationService, actionRunner),
		}));
		// The visible status lives in the top bar; this announces the count and catalogue state to screen readers.
		this.message = dom.append(this.content, dom.$('.automations-modal-message.count-only', { role: 'status' }));
		this.tableContainer = dom.append(this.content, dom.$('.automations-modal-table'));
		const viewport = dom.$('.automations-modal-table-viewport');
		this.tableInner = dom.append(viewport, dom.$('.automations-modal-table-inner'));
		this.tableScrollable = this._register(new DomScrollableElement(viewport, {
			horizontal: ScrollbarVisibility.Auto,
			vertical: ScrollbarVisibility.Hidden,
			useShadows: false,
			scrollYToX: true,
			horizontalScrollbarSize: 10,
		}));
		this.tableContainer.appendChild(this.tableScrollable.getDomNode());
		this.runsPage = dom.append(this.content, dom.$('.automations-modal-runs-page'));
		this.runsPage.hidden = true;
		this.templatesPage = dom.append(this.content, dom.$('.automations-modal-templates-page', { role: 'group', 'aria-label': localize('automations.modal.templates', "Templates") }));
		this.templatesPage.hidden = true;
		let ariaLabel = localize('automations.modal.table', "Automations. Columns: Name, Schedule, Runs on, Last run, On.");
		const help = keybindingService.lookupKeybinding('editor.action.accessibilityHelp')?.getAriaLabel();
		if (configurationService.getValue<boolean>(AccessibilityVerbositySettingId.Automations) && help) {
			ariaLabel = localize('automations.modal.tableWithHelp', "{0} Use {1} for accessibility help.", ariaLabel, help);
		}
		const toggle = (automation: IAutomationDescriptor) => { void this.toggle(automation); };
		this.toggleRenderer = new AutomationCellRenderer('enabled', toggle, hoverService);
		const renderers = automationTableColumns.map(column => column.id === 'enabled' ? this.toggleRenderer : new AutomationCellRenderer(column.id, toggle, hoverService));
		const columns = automationTableColumns.map((column, index) => ({
			id: column.id, label: column.label, weight: column.weight, minimumWidth: column.minimumWidth,
			templateId: renderers[index].templateId, project: (row: AutomationRow) => row,
		}));
		this.tableMinWidth = columns.reduce((width, column) => width + column.minimumWidth, 0);
		this.table = this._register(scopedInstantiationService.createInstance(WorkbenchTable<AutomationRow>, 'AutomationsTable', this.tableInner, {
			headerRowHeight: 28, getHeight: () => AUTOMATION_TABLE_ROW_HEIGHT,
		}, columns, renderers, {
			identityProvider: { getId: row => row.automation.id },
			accessibilityProvider: { getWidgetAriaLabel: () => ariaLabel, getAriaLabel: row => this.rowSummary(row) },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: row => row.name },
			multipleSelectionSupport: false,
			openOnSingleClick: true,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
		}));
		this.createSortHeaders();

		// Details panel: lies over the table instead of narrowing it, with forms stacked on top.
		this.detail = dom.append(this.main, dom.$('section.automations-modal-detail', { 'aria-label': localize('automations.modal.details', "Automation details") }));
		this.detail.hidden = true;
		this.detailLayer = dom.append(this.detail, dom.$('.automations-modal-panel-layer.details'));
		const detailHeader = dom.append(this.detailLayer, dom.$('.automations-modal-panel-header'));
		this.detailIcon = dom.append(detailHeader, dom.$('span.automations-modal-panel-icon'));
		this.detailTitle = dom.append(detailHeader, dom.$('h3.automations-modal-panel-title'));
		this.detailEnablement = dom.append(detailHeader, dom.$('.automations-modal-panel-enablement'));
		this._register(this.hoverService.setupDelayedHover(this.detailEnablement, () => ({ content: this.detailEnablementText })));
		this.detailState = dom.append(this.detailEnablement, dom.$('span.automations-modal-panel-state'));
		this.detailState.setAttribute('aria-hidden', 'true');
		this.detailSwitch = this._register(new Switch({ ariaLabel: localize('automations.modal.panelSwitch', "On"), title: false }));
		this.detailEnablement.appendChild(this.detailSwitch.domNode);
		this._register(this.detailSwitch.onChange(() => {
			const automation = this.selectedId ? this.automationService.getAutomation(this.selectedId) : undefined;
			if (automation) {
				this.detailSwitch.checked = automation.enabled;
				void this.toggle(automation);
			}
		}));
		this.closeDetailButton = this._register(new Button(detailHeader, { ...iconButtonStyles, supportIcons: true, ariaLabel: localize('automations.modal.closeDetails', "Close Details") }));
		this.closeDetailButton.element.classList.add('automations-modal-icon-button');
		this.closeDetailButton.label = `$(${Codicon.close.id})`;
		this._register(this.hoverService.setupDelayedHover(this.closeDetailButton.element, { content: localize('automations.modal.closeDetails', "Close Details") }));
		this._register(this.closeDetailButton.onDidClick(() => this.closeDetails()));
		this.detailContent = dom.append(this.detailLayer, dom.$('.automations-modal-detail-content'));
		this.detailPrompt = dom.append(this.detailContent, dom.$('.automations-modal-detail-prompt'));
		this.detailActions = dom.append(this.detailContent, dom.$('.automations-modal-detail-actions'));
		this.detailStatus = dom.append(this.detailContent, dom.$('section.automations-modal-section'));
		this.detailResults = dom.append(this.detailContent, dom.$('section.automations-modal-section'));
		this.historyHost = dom.append(this.detailContent, dom.$('.automations-modal-history-host'));
		this.detailFacts = dom.append(this.detailContent, dom.$('section.automations-modal-section'));
		this.formLayer = dom.append(this.detail, dom.$('.automations-modal-panel-layer.form'));
		const formHeader = dom.append(this.formLayer, dom.$('.automations-modal-panel-header'));
		dom.append(formHeader, renderIcon(Codicon.edit)).classList.add('automations-modal-panel-icon');
		this.formTitle = dom.append(formHeader, dom.$('h3.automations-modal-panel-title'));
		const cancelForm = this._register(new Button(formHeader, { ...iconButtonStyles, supportIcons: true, ariaLabel: localize('automations.modal.cancelForm', "Cancel") }));
		cancelForm.element.classList.add('automations-modal-icon-button');
		cancelForm.label = `$(${Codicon.close.id})`;
		this._register(cancelForm.onDidClick(() => this.form?.cancellation.cancel()));
		this.formHost = dom.append(this.formLayer, dom.$('.automations-modal-form-host'));
		this.sash = this._register(new Sash(this.main, this, { orientation: Orientation.VERTICAL }));
		this.sash.state = SashState.Disabled;
		this._register(this.sash.onDidStart(() => { this.sashStartWidth = this.currentPanelWidth(); }));
		this._register(this.sash.onDidChange(event => {
			this.panelWidth = this.clampPanelWidth(this.sashStartWidth + event.startX - event.currentX);
			this.layoutPanel();
		}));
		this._register(this.sash.onDidEnd(() => {
			if (this.panelWidth !== undefined) {
				this.storageService.store(PANEL_WIDTH_STORAGE_KEY, this.panelWidth, StorageScope.PROFILE, StorageTarget.USER);
			}
		}));
		this._register(this.sash.onDidReset(() => {
			this.panelWidth = undefined;
			this.storageService.remove(PANEL_WIDTH_STORAGE_KEY, StorageScope.PROFILE);
			this.layoutPanel();
		}));
		this._register(setAutomationDialogInlineHost({ acquire: title => this.openForm(title) }));

		this._register(this.table.onDidOpen(event => {
			if (event.element) {
				this.showDetails(event.element.automation);
			}
		}));
		this._register(this.table.onContextMenu(event => {
			const automation = event.element && this.automationService.getAutomation(event.element.automation.id);
			if (!automation) {
				return;
			}
			const index = this.rows.findIndex(row => row.automation.id === automation.id);
			this.table.setFocus([index]);
			this.table.setSelection([index]);
			this.showRowMenu(automation, event.anchor, () => this.table.domFocus());
		}));
		this._register(dom.addDisposableListener(this.search.inputElement, dom.EventType.KEY_DOWN, event => {
			if (new StandardKeyboardEvent(event).keyCode === KeyCode.DownArrow) {
				dom.EventHelper.stop(event, true);
				this.table.domFocus();
				this.table.focusFirst();
			}
		}));
		const resizeObserver = this._register(new dom.DisposableResizeObserver('AutomationsTable', () => this.layout(), dom.getWindow(this.domNode)));
		this._register(resizeObserver.observe(this.domNode));
		this._register(scopedInstantiationService.createInstance(AutomationImportDropTarget, this.domNode));
		const configurationChanged = observableSignalFromEvent(this, configurationService.onDidChangeConfiguration);
		const remotesChanged = observableSignalFromEvent(this, Event.any(remoteAgentHostService.onDidChangeConfiguredEntries, remoteAgentHostService.onDidChangeConnections));
		const sessionsChanged = observableSignalFromEvent(this, sessionsManagementService.onDidChangeSessions);
		this._register(autorun(reader => {
			configurationChanged.read(reader);
			remotesChanged.read(reader);
			sessionsChanged.read(reader);
			showOthersContext.set(showSharedByOthers.read(reader));
			hasOthersContext.set(automationService.automations.read(reader).some(automation => automation.ownership === 'repository' && automation.isCreatedByCurrentUser !== true));
			const { automations, runs } = getAutomationsViewContent(
				automationService.automations.read(reader),
				automationService.runs.read(reader),
				showSharedByOthers.read(reader),
				configurationService.getValue<boolean>(SESSIONS_SEND_LATER_ENABLED_SETTING) === true,
			);
			const providers = [...automationService.availableProviders.read(reader), ...automationService.unavailableProviders.read(reader)];
			const unavailableProviders = automationService.unavailableProviders.read(reader);
			const catalogueState = automationService.catalogueState.read(reader);
			const historyState = automationService.historyState?.read(reader) ?? catalogueState;
			this.clock.read(reader);
			const now = Date.now();
			const starting = this.startingRuns.read(reader);
			for (const [id, previousRuns] of starting) {
				if (!automations.some(automation => automation.id === id)
					|| runs.some(run => run.automationId === id && !previousRuns.has(run.id)
						&& !isLocalAutomationRunStarting(run, resource => this.sessionsManagementService.getSession(resource) !== undefined, resource => this.sessionsManagementService.getSession(resource) !== undefined))
					|| catalogueState === 'error' || historyState === 'error'
					|| catalogueState === 'unavailable' && !automationService.canRunAutomation(id)) {
					this.clearStartingRun(id);
				}
			}
			const chatModels = [...chatService.chatModels.read(reader)];
			this.sampleResults = readAutomationSampleResults(configurationService);
			this.latestRuns.clear();
			this.latestFinishedRuns.clear();
			for (const run of runs) {
				const previous = this.latestRuns.get(run.automationId);
				if (!previous || run.startedAt > previous.startedAt) {
					this.latestRuns.set(run.automationId, run);
				}
				const previousFinished = this.latestFinishedRuns.get(run.automationId);
				if ((run.status === 'completed' || run.status === 'failed') && (!previousFinished || run.startedAt > previousFinished.startedAt)) {
					this.latestFinishedRuns.set(run.automationId, run);
				}
			}
			this.allRows = automations.map(automation => {
				const provider = providers.find(provider => provider.id === automation.target.providerId);
				const last = this.latestRuns.get(automation.id);
				const progressed = last && automationRunWithLocalProgress(last, chatModels, reader);
				const time = last?.startedAt ?? automation.lastRunAt ?? '';
				const requesting = this.startingRuns.read(reader).has(automation.id);
				const settled = historyState === 'ready' && catalogueState === 'ready';
				const sample = this.sampleResults.get(automation.name.toLocaleLowerCase());
				// A run's own state can lag its session's: the session says when it is waiting for input.
				const waitingSession = progressed?.status === 'running' && last?.sessionResource
					? this.sessionsManagementService.getSession(last.sessionResource)?.status.read(reader) === SessionStatus.NeedsInput : false;
				let runState: AutomationRunState = requesting ? 'starting' : !progressed ? (settled && !time ? 'none' : 'unknown')
					: progressed.needsInput || waitingSession ? 'needsInput'
						: progressed.status === 'pending' ? 'starting'
							: progressed.status === 'running' ? 'running'
								: progressed.status === 'completed' ? 'succeeded' : 'failed';
				if (sample?.outcome && progressed && (runState === 'succeeded' || runState === 'failed')) {
					runState = sample.outcome;
				}
				const label = progressed ? (sample?.outcome && runState === sample.outcome ? undefined : progressed.statusDescription) ?? getAutomationRunStatePresentation(runState).label : '';
				const canUpdate = automationService.canUpdateAutomation(automation.id);
				const oneTimeRun = automation.oneTimeRunId !== undefined ? runs.find(run => run.id === automation.oneTimeRunId) : undefined;
				const schedule = getAutomationScheduleSummary(automation, oneTimeRun, now);
				const enablement = getAutomationEnablement(automation, {
					canUpdate, catalogueState, oneTimeRun, now,
					unavailableProvider: unavailableProviders.find(candidate => candidate.id === automation.target.providerId),
				});
				return {
					automation,
					category: automation.ownership === 'repository' ? 'repository' : automationService.getProviderConfiguration?.(automation.target.providerId) ? 'cloud' : 'personal',
					name: automation.name,
					schedule: schedule.label,
					scheduleDetails: schedule.details,
					nextRunTime: schedule.nextRun,
					target: automation.targetDisplay?.label ?? provider?.label ?? (automation.target.kind === 'workspace' ? basename(automation.target.folderUri) : localize('automations.modal.chat', "Chat")),
					lastRun: requesting ? localize('automations.modal.starting', "Starting run...") : time ? localize('automations.modal.runAt', "{0} {1}", label, new Date(time).toLocaleString()).trim()
						: settled ? localize('automations.modal.never', "Never") : localize('automations.modal.unknownRun', "Unknown"),
					lastRunTime: time,
					enabled: enablement.state,
					activity: enablement.activity,
					locked: enablement.locked,
					enablementReason: enablement.reason,
					canUpdate,
					runState,
				} satisfies AutomationRow;
			});
			this.revealPendingCreation();
			const managementEnabled = !!configurationService.getValue<boolean>(RemoteAgentHostsEnabledSettingId)
				&& !!configurationService.getValue<boolean>(ENVIRONMENT_PICKER_SETTING)
				&& !!configurationService.getValue<boolean>(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING);
			const remoteStatus = getAutomationRemoteStatusPresentation(unavailableProviders, remoteAgentHostService.configuredEntries, missionControlEnvironmentService.hosts.read(reader).map(host => host.id), managementEnabled);
			// Remote Environments reconnects tunnels, SSH, WSL, extension hosts and dev containers, but doesn't list hosts
			// added by address in chat.remoteAgentHosts, so Manage Remotes isn't offered for those. An SSH host, WSL
			// distribution or extension host the user disconnected there keeps its provider without a configured entry,
			// so the lists Remote Environments shows them from count as well.
			const remoteAddresses = [
				...remoteAgentHostService.configuredEntries.filter(entry => entry.connection.type !== RemoteAgentHostEntryType.WebSocket).map(entry => getEntryAddress(entry)),
				...readSSHRemoteAgentHostEntries(this.storageService).map(entry => getEntryAddress(entry)),
				...wslRemoteAgentHostService.getCachedDistros().map(({ distro }) => `${WSL_ADDRESS_PREFIX}${distro}`),
				...extensionRemoteAgentHostsService.hosts.read(reader).map(host => host.address),
			];
			const remoteProviderIds = new Set(remoteAddresses.map(address => `agenthost-${agentHostAuthority(address)}`));
			this.remoteStatus = {
				managementEnabled,
				tunnels: remoteStatus.tunnelEntries.length,
				connected: getConnectedAutomationRemoteCount(remoteStatus.tunnelEntries, remoteAgentHostService.connections),
				unavailable: remoteStatus.visibleUnavailableProviders,
				remoteUnavailable: remoteStatus.visibleUnavailableProviders.some(provider => remoteProviderIds.has(provider.id)),
				cloudDisabled: configurationService.getValue<boolean>(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING) === false,
			};
			const { tunnels, connected, remoteUnavailable } = this.remoteStatus;
			this.canManageRemotes.set(managementEnabled && (connected < tunnels || remoteUnavailable), undefined);
			this.renderRows();
		}));
		this._register(autorun(reader => {
			this.refreshError.read(reader);
			this.refreshing.read(reader);
			this.renderTopbarStatus();
		}));
		this._register(autorun(reader => {
			const plugins = this.readPluginTemplates(reader);
			if (this.page === 'templates') {
				this.renderTemplates(plugins);
			}
		}));
		const refreshScheduler = this._register(new RunOnceScheduler(() => void refresh(), 60_000));
		const refresh = async (): Promise<void> => {
			refreshScheduler.cancel();
			await this.refresh();
			if (!this._store.isDisposed && !this.automationService.isRefreshing?.get()) {
				refreshScheduler.schedule();
			}
		};
		this._register(autorun(reader => {
			if (this.automationService.isRefreshing?.read(reader)) {
				refreshScheduler.cancel();
			} else {
				refreshScheduler.schedule();
			}
		}));
		// The clock keeps the same cadence on its own, so end dates pass on time even while a refresh is stuck.
		this._register(new IntervalTimer()).cancelAndSet(() => this.clock.trigger(undefined), 60_000, dom.getWindow(this.domNode));
		this.showPage('automations');
		void refresh();
	}

	private createNavItem(parent: HTMLElement, icon: ThemeIcon, label: string): HTMLButtonElement {
		const element = dom.append(parent, dom.$<HTMLButtonElement>('button.automations-modal-nav-item', { type: 'button' }));
		dom.append(element, renderIcon(icon)).setAttribute('aria-hidden', 'true');
		dom.append(element, dom.$('span.automations-modal-nav-label')).textContent = label;
		return element;
	}

	private categoryLabel(category: AutomationCategory): string {
		switch (category) {
			case 'all': return localize('automations.modal.all', "All automations");
			case 'personal': return localize('automations.modal.personal', "Personal");
			case 'cloud': return localize('automations.modal.cloud', "Cloud");
			case 'repository': return localize('automations.modal.repository', "Repository");
		}
	}

	private pageDescription(): string {
		switch (this.page) {
			case 'runs': return localize('automations.modal.sessionsDescription', "Sessions your automations started, newest first.");
			case 'templates': return localize('automations.modal.templatesDescription', "Start from a template. You can change anything before you save it.");
		}
		switch (this.category) {
			case 'all': return localize('automations.modal.description', "Automations start agent sessions on a schedule or when something happens.");
			case 'personal': return localize('automations.modal.personalDescription', "Automations that run on this computer or on your remote hosts.");
			case 'cloud': return localize('automations.modal.cloudDescription', "Your automations that run on GitHub, even when VS Code is closed.");
			case 'repository': return localize('automations.modal.repositoryDescription', "Automations shared with everyone who can see the repository.");
		}
	}

	private pageHeading(): string {
		return this.page === 'runs' ? localize('automations.modal.sessionsPage', "Sessions") : this.page === 'templates' ? localize('automations.modal.templatesPage', "Templates") : this.categoryLabel(this.category);
	}

	private showPage(page: AutomationsModalPage): void {
		const changed = this.page !== page;
		this.page = page;
		if (this.selectedId) {
			this.selectedId = undefined;
			this.history.clear();
		}
		this.form?.cancellation.cancel();
		this.heading.textContent = this.pageHeading();
		this.description.textContent = this.pageDescription();
		this.domNode.dataset.page = page;
		this.tableContainer.hidden = page !== 'automations';
		this.message.hidden = page !== 'automations';
		this.topbar.hidden = page !== 'automations';
		this.runsPage.hidden = page !== 'runs';
		this.templatesPage.hidden = page !== 'templates';
		for (const [candidate, element] of this.pageButtons) {
			element.setAttribute('aria-pressed', String(candidate === page));
		}
		if (page === 'runs') {
			if (!this.runsHistory.value) {
				this.runsHistory.value = this.scopedInstantiationService.createInstance(AutomationsModalHistory, this.runsPage, this.search.inputElement, this.openRunSession, this.rerun, this.historyRecovery);
			}
			this.runsHistory.value.showAllAutomations();
		} else {
			this.runsHistory.clear();
		}
		if (page === 'templates') {
			this.renderTemplates(this.readPluginTemplates(undefined));
		} else {
			this.templateDisposables.clear();
			dom.clearNode(this.templatesPage);
			this.templateRows = [];
		}
		this.renderRows();
		if (changed) {
			status(this.heading.textContent);
		}
	}

	private readPluginTemplates(reader: IReader | undefined): readonly IAutomationTemplate[] {
		let pluginService: IAgentPluginService | undefined;
		try {
			pluginService = this.scopedInstantiationService.invokeFunction(accessor => accessor.get(IAgentPluginService));
		} catch {
			pluginService = undefined;
		}
		const plugins = pluginService ? (reader ? pluginService.plugins.read(reader) : pluginService.plugins.get()) : [];
		return readAutomationTemplates(plugins, reader);
	}

	private renderTemplates(templates: readonly IAutomationTemplate[]): void {
		this.templateDisposables.clear();
		dom.clearNode(this.templatesPage);
		this.templateRows = [];
		for (const template of templates) {
			const row = dom.append(this.templatesPage, dom.$<HTMLButtonElement>('button.automations-modal-template', { type: 'button' }));
			this.templateRows.push(row);
			dom.append(row, renderIcon(Codicon.library)).setAttribute('aria-hidden', 'true');
			const text = dom.append(row, dom.$('.automations-modal-template-text'));
			dom.append(text, dom.$('span.automations-modal-template-name')).textContent = template.name;
			dom.append(text, dom.$('span.automations-modal-template-description')).textContent = template.description;
			dom.append(row, dom.$('span.automations-modal-template-schedule')).textContent = formatSchedule(template.schedule);
			if (template.source) {
				dom.append(row, dom.$('span.automations-modal-template-source')).textContent = localize('automations.modal.templateSource', "From {0}", template.source.label);
			}
			dom.append(row, renderIcon(Codicon.chevronRight)).setAttribute('aria-hidden', 'true');
			row.setAttribute('aria-label', localize('automations.modal.templateRow', "{0}. {1}. {2}.", template.name, template.description, formatSchedule(template.schedule)));
			this.templateDisposables.add(this.hoverService.setupDelayedHover(row, { content: template.prompt }));
			this.templateDisposables.add(dom.addDisposableListener(row, dom.EventType.CLICK, () => void this.createFromTemplate(template)));
		}
	}

	private async createFromTemplate(template: IAutomationTemplate): Promise<void> {
		if (this.configurationService.getValue<boolean>(CHAT_AUTOMATIONS_ENABLED_SETTING) !== true) {
			return;
		}
		try {
			const [dialogService, telemetryService] = this.scopedInstantiationService.invokeFunction(accessor => [accessor.get(IAutomationDialogService), accessor.get(ITelemetryService)] as const);
			await dialogService.showAutomationDialog({
				initialValues: {
					name: template.name,
					prompt: template.prompt,
					schedule: template.schedule,
					...(template.disableConditions !== undefined ? { disableConditions: template.disableConditions } : {}),
					...(template.enabled !== undefined ? { enabled: template.enabled } : {}),
				},
				commit: async result => {
					if (result.kind === 'create') {
						await withAutomationDialogPersistenceTelemetry(telemetryService, 'create', () =>
							this.automationService.createAutomation(result.value, () => {
								if (this.configurationService.getValue<boolean>(CHAT_AUTOMATIONS_ENABLED_SETTING) !== true) {
									throw new Error(localize('automations.modal.disabledBeforeSave', "Automations were disabled before the change could be saved."));
								}
							}));
					}
				},
			});
		} catch (error) {
			this.reportError(error);
		}
	}

	/** Shows the newly created automation in all automations, with its details open. */
	/** Reveals the automation a form just created, whether it arrived before or after the form closed. */
	private revealPendingCreation(): void {
		if (!this.pendingCreation || this.form) {
			return;
		}
		const created = this.allRows.find(row => !this.pendingCreation!.knownIds.has(row.automation.id));
		if (created) {
			this.pendingCreation = undefined;
			this.revealCreated(created.automation);
		} else if (Date.now() > this.pendingCreation.until) {
			this.pendingCreation = undefined;
		}
	}

	private revealCreated(automation: IAutomationDescriptor): void {
		const created = this.allRows.find(row => row.automation.id === automation.id);
		const filtered = !!created && !this.matchesStateFilter(created);
		if (this.page !== 'automations' || this.category !== 'all' || filtered || this.search.value) {
			this.category = 'all';
			if (filtered) {
				this.stateFilter = 'all';
			}
			this.search.value = '';
			this.showPage('automations');
		}
		this.showDetails(automation);
		const index = this.rows.findIndex(row => row.automation.id === automation.id);
		if (index >= 0) {
			this.table.setFocus([index]);
			this.table.setSelection([index]);
			this.table.reveal(index);
		}
		// Switching pages can hide the focused element (a template row); keep focus with the new row.
		const active = dom.getActiveElement();
		if (!active || active === active.ownerDocument.body || dom.isHTMLElement(active) && !active.offsetParent) {
			this.table.domFocus();
		}
	}

	private matchesStateFilter(row: AutomationRow): boolean {
		return this.stateFilter === 'all' || this.keptRows.has(row.automation.id) || (row.activity === 'active') === (this.stateFilter === 'enabled');
	}

	private setStateFilter(filter: AutomationStateFilter): void {
		this.stateFilter = filter;
		this.keptRows.clear();
		this.renderRows();
	}

	/** Turns the base table's column headers into buttons that sort by that column. */
	private createSortHeaders(): void {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- The base table renders its header cells and exposes no API for them.
		const headers = this.table.getHTMLElement().querySelectorAll<HTMLElement>('.monaco-table-th');
		// The rows are a list, so the header row gets its own table semantics for the column headers' sort state.
		const headerRow = headers[0]?.closest<HTMLElement>('.split-view-container');
		const headerTable = headers[0]?.closest<HTMLElement>('.monaco-split-view2');
		if (headerRow && headerTable) {
			headerTable.setAttribute('role', 'table');
			headerTable.setAttribute('aria-label', localize('automations.modal.columnHeaders', "Automation columns"));
			headerRow.setAttribute('role', 'row');
		}
		for (const [index, header] of [...headers].entries()) {
			const column = automationTableColumns[index];
			if (!column) {
				continue;
			}
			dom.clearNode(header);
			header.setAttribute('role', 'columnheader');
			const button = dom.append(header, dom.$<HTMLButtonElement>('button.automations-modal-sort-header', { type: 'button' }));
			dom.append(button, dom.$('span.automations-modal-sort-label')).textContent = column.label;
			const icon = dom.append(button, dom.$('span.automations-modal-sort-icon'));
			icon.setAttribute('aria-hidden', 'true');
			const entry = { column: column.id, header, button, icon };
			this.sortHeaders.push(entry);
			this._register(this.hoverService.setupDelayedHover(button, () => ({ content: this.sortHeaderDescription(column.id) })));
			this._register(dom.addDisposableListener(button, dom.EventType.CLICK, () => this.sortBy(column.id)));
			this._register(dom.addDisposableListener(button, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				const position = this.sortHeaders.indexOf(entry);
				const target = keyboardEvent.keyCode === KeyCode.RightArrow ? position + 1
					: keyboardEvent.keyCode === KeyCode.LeftArrow ? position - 1
						: keyboardEvent.keyCode === KeyCode.Home ? 0
							: keyboardEvent.keyCode === KeyCode.End ? this.sortHeaders.length - 1 : undefined;
				if (target !== undefined) {
					dom.EventHelper.stop(event, true);
					this.sortHeaders[(target + this.sortHeaders.length) % this.sortHeaders.length].button.focus();
				} else if (keyboardEvent.keyCode === KeyCode.Enter || keyboardEvent.keyCode === KeyCode.Space) {
					// The table's list keybindings would otherwise take Enter and Space from its header.
					dom.EventHelper.stop(event, true);
					this.sortBy(column.id);
				} else if (keyboardEvent.keyCode === KeyCode.DownArrow) {
					dom.EventHelper.stop(event, true);
					this.table.domFocus();
					if (!this.table.getFocus().length) {
						this.table.focusFirst();
					}
				}
			}));
		}
		this.updateSortHeaders();
	}

	private sortDirectionLabel(column: AutomationColumn, descending: boolean): string {
		const definition = automationTableColumns.find(candidate => candidate.id === column)!;
		return descending ? definition.descendingLabel : definition.ascendingLabel;
	}

	private sortHeaderDescription(column: AutomationColumn): string {
		const label = automationTableColumns.find(candidate => candidate.id === column)!.label;
		return column === this.sort
			? localize('automations.modal.sortedBy', "Sorted by {0}, {1}. Select to sort {2}.", label, this.sortDirectionLabel(column, this.descending), this.sortDirectionLabel(column, !this.descending))
			: localize('automations.modal.sortBy', "Sort by {0}, {1}", label, this.sortDirectionLabel(column, getAutomationDefaultSortDescending(column)));
	}

	/** Sorts by a column in its natural direction first; choosing the same column again reverses it. */
	private sortBy(column: AutomationColumn): void {
		this.descending = this.sort === column ? !this.descending : getAutomationDefaultSortDescending(column);
		this.sort = column;
		this.renderRows();
		const label = automationTableColumns.find(candidate => candidate.id === column)!.label;
		status(localize('automations.modal.sortChanged', "Sorted by {0}, {1}.", label, this.sortDirectionLabel(column, this.descending)));
	}

	private updateSortHeaders(): void {
		for (const { column, header, button, icon } of this.sortHeaders) {
			const active = column === this.sort;
			header.classList.toggle('sorted', active);
			if (active) {
				header.setAttribute('aria-sort', this.descending ? 'descending' : 'ascending');
			} else {
				header.removeAttribute('aria-sort');
			}
			button.tabIndex = active ? 0 : -1;
			button.setAttribute('aria-description', this.sortHeaderDescription(column));
			icon.className = `automations-modal-sort-icon ${ThemeIcon.asClassName(active && this.descending ? Codicon.arrowDown : Codicon.arrowUp)}`;
		}
	}

	private shortProviderStatus(provider: IAutomationProviderDescriptor): string {
		switch (provider.unavailableReasonCode) {
			case 'disconnected': return localize('automations.modal.status.disconnected', "{0} is disconnected", provider.label);
			case 'initializing': return localize('automations.modal.status.connecting', "{0} is connecting", provider.label);
			case 'disabled': return localize('automations.modal.status.disabled', "Automations are off on {0}", provider.label);
			case 'unsupported': return localize('automations.modal.status.unsupported', "{0} doesn't support automations", provider.label);
			case 'incompatible': return localize('automations.modal.status.incompatible', "{0} needs an update", provider.label);
			default: return localize('automations.modal.status.unavailable', "{0} is unavailable", provider.label);
		}
	}

	/** Shows each catalogue or connection problem as its own item in the top bar, with how to recover. */
	private renderTopbarStatus(): void {
		const items: IAutomationsModalStatusItem[] = [];
		const state = this.automationService.catalogueState.get();
		const refreshError = this.refreshError.get();
		const { managementEnabled, tunnels, connected, unavailable, remoteUnavailable, cloudDisabled } = this.remoteStatus;
		let recover = localize('automations.modal.status.recover', "Select Refresh to check again.");
		if (managementEnabled && remoteUnavailable) {
			recover = unavailable.length === 1
				? localize('automations.modal.status.recoverRemote', "Reconnect it in Manage Remotes, or select Refresh to check again.")
				: localize('automations.modal.status.recoverRemotes', "Reconnect remotes in Manage Remotes, or select Refresh to check again.");
		}
		if (state === 'loading') {
			items.push({ severity: 'progress', text: localize('automations.modal.status.loading', "Loading automations..."), details: localize('automations.modal.status.loadingDetails', "Loading automations from your agent hosts and GitHub.") });
		}
		if (refreshError !== undefined) {
			items.push({ severity: 'error', text: localize('automations.modal.status.refreshFailed', "Couldn't refresh automations"), details: localize('automations.modal.status.refreshFailedDetails', "{0}\nCheck your connection, then select Refresh to try again.", refreshError) });
		} else if (state === 'error') {
			items.push({ severity: 'error', text: localize('automations.modal.status.error', "Some automations couldn't be loaded"), details: localize('automations.modal.status.errorDetails', "The automations catalogue could not be read completely. Select Refresh to try again.") });
		}
		if (unavailable.length) {
			const unreachable = unavailable.some(provider => provider.unavailableReasonCode === 'disconnected' || provider.unavailableReasonCode === 'initializing');
			items.push({
				severity: 'warning',
				text: unavailable.length === 1 ? this.shortProviderStatus(unavailable[0]) : localize('automations.modal.status.hosts', "{0} hosts are unavailable", unavailable.length),
				details: [
					...getUnavailableAutomationsReasons(unavailable),
					...(unreachable ? [localize('automations.modal.status.unreachable', "Enabled schedules can continue on a host VS Code can't reach, as long as the host is running. Reconnect to see their current state.")] : []),
					recover,
				].join('\n'),
			});
		}
		if (managementEnabled && tunnels > 0 && connected < tunnels) {
			items.push({
				severity: 'warning',
				text: localize('automations.modal.status.remotes', "{0}/{1} remotes connected", connected, tunnels),
				details: localize('automations.modal.status.remotesDetails', "Enabled automations on remotes that aren't connected can continue there while the remote is running. Reconnect them in Manage Remotes to see their current state and change them."),
			});
		}
		if (cloudDisabled && this.category === 'cloud') {
			items.push({ severity: 'info', text: localize('automations.modal.status.cloudOff', "Cloud automations are turned off"), details: localize('automations.modal.status.cloudOffDetails', "Turn on the {0} setting to see and manage cloud automations.", CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING) });
		}
		const manageRemotes = this.canManageRemotes.get();
		const busy = this.refreshing.get();
		this.refreshButton.enabled = !busy;
		this.refreshButton.label = busy ? `$(${ThemeIcon.modify(Codicon.loading, 'spin').id})` : `$(${Codicon.refresh.id})`;
		this.refreshButton.element.setAttribute('aria-busy', String(busy));
		this.refreshButton.element.setAttribute('aria-label', busy ? localize('automations.modal.refreshing', "Refreshing Automations") : localize('automations.modal.refresh', "Refresh Automations"));
		this.statusText = items.map(item => item.details).join('\n\n');
		const rendered = JSON.stringify([items.map(item => [item.severity, item.text]), manageRemotes]);
		if (rendered === this.renderedStatus) {
			return;
		}
		this.renderedStatus = rendered;
		dom.clearNode(this.statusItems);
		for (const item of items) {
			const element = dom.append(this.statusItems, dom.$(`span.automations-modal-topbar-status-item.${item.severity}`));
			const icon = item.severity === 'progress' ? ThemeIcon.modify(Codicon.loading, 'spin') : item.severity === 'error' ? Codicon.error : item.severity === 'warning' ? Codicon.warning : Codicon.info;
			dom.append(element, renderIcon(icon)).setAttribute('aria-hidden', 'true');
			dom.append(element, dom.$('span.automations-modal-topbar-status-text')).textContent = item.text;
		}
		this.manageRemotesButton.element.hidden = !manageRemotes;
		this.statusContainer.classList.toggle('empty', !items.length && !manageRemotes);
	}

	private async openRemotes(): Promise<void> {
		try {
			await this.commandService.executeCommand(CLOSE_MODAL_EDITOR_COMMAND_ID);
			await this.commandService.executeCommand(OPEN_REMOTES_EDITOR_COMMAND_ID);
		} catch (error) {
			this.reportError(error);
		}
	}

	private async refresh(): Promise<void> {
		if (this.userRefresh) {
			return;
		}
		try {
			await this.automationService.refresh?.({ background: true });
			this.refreshError.set(undefined, undefined);
		} catch (error) {
			this.logService.warn('[AutomationsTable] Failed to refresh automations', error);
			if (!this._store.isDisposed && !isCancellationError(error)) {
				this.refreshError.set(getErrorMessage(error), undefined);
			}
		}
	}

	/** A refresh the person asked for: one at a time, with progress, keeping a failure in view until one succeeds. */
	private refreshNow(): Promise<void> {
		if (!this.userRefresh) {
			this.refreshing.set(true, undefined);
			status(localize('automations.modal.refreshingStatus', "Refreshing automations..."));
			this.userRefresh = (async () => {
				try {
					await this.automationService.refresh?.();
					this.refreshError.set(undefined, undefined);
					status(localize('automations.modal.refreshedStatus', "Automations refreshed."));
				} catch (error) {
					if (!isCancellationError(error)) {
						this.logService.warn('[AutomationsTable] Failed to refresh automations', error);
						this.refreshError.set(getErrorMessage(error), undefined);
					}
				} finally {
					this.userRefresh = undefined;
					this.refreshing.set(false, undefined);
				}
			})();
		}
		return this.userRefresh;
	}

	/** Runs a failed session's automation again through the same guarded request as Run now. */
	private readonly rerun: IAutomationsModalRerun = {
		getState: (run, reader) => {
			if (run.status !== 'failed') {
				return undefined;
			}
			this.automationService.catalogueState.read(reader);
			const unavailable = this.automationService.unavailableProviders.read(reader);
			const automation = this.automationService.automations.read(reader).find(candidate => candidate.id === run.automationId);
			if (!automation) {
				return undefined;
			}
			return getAutomationRerunState(automation, {
				starting: this.startingRuns.read(reader).has(automation.id),
				canRun: this.automationService.canRunAutomation(automation.id),
				canUpdate: this.automationService.canUpdateAutomation(automation.id),
				hostUnavailable: unavailable.some(provider => provider.id === automation.target.providerId),
			});
		},
		rerun: async run => {
			const automation = this.automationService.getAutomation(run.automationId);
			// The menu reflects this, but a stale row must not ask a one-time automation to run again.
			if (automation && automation.schedule.interval !== 'once') {
				await this.runAutomation(automation);
			}
		},
	};

	private async execute(command: string, ...args: readonly unknown[]): Promise<void> {
		try {
			await this.commandService.executeCommand(command, ...args);
		} catch (error) {
			this.reportError(error);
		}
	}

	private clearStartingRun(id: string): void {
		const pending = new Map(this.startingRuns.get());
		pending.delete(id);
		this.startingRuns.set(pending, undefined);
	}

	/** Run now waits for a request already sent, and a one-time automation that already ran never runs again. */
	private canRun(automation: IAutomationDescriptor): boolean {
		return getAutomationActivity(automation) !== 'completed' && !this.startingRuns.get().has(automation.id) && this.automationService.canRunAutomation(automation.id);
	}

	private async runAutomation(automation: IAutomationDescriptor): Promise<void> {
		if (this.startingRuns.get().has(automation.id)) {
			return;
		}
		if (getAutomationActivity(automation) === 'completed') {
			// The host would only return the run it already admitted, so nothing would start.
			this.notificationService.info(localize('automations.modal.ranOnceNotice', "{0} already ran. One-time automations run only once.", automation.name));
			return;
		}
		this.startingRuns.set(new Map(this.startingRuns.get()).set(automation.id, new Set(this.automationService.runs.get().map(run => run.id))), undefined);
		// A one-time automation leaves the Enabled filter once its run is admitted; keep it in view to follow the run.
		this.keptRows.add(automation.id);
		let accepted = false;
		try {
			const result = await this.commandService.executeCommand<IAutomationRunDispatch | undefined>(AutomationCommands.run.id, automation);
			accepted = result?.kind === 'accepted';
		} finally {
			if (!accepted) {
				this.clearStartingRun(automation.id);
			}
		}
	}

	private reportError(error: unknown): void {
		this.logService.error('[AutomationsTable] Action failed', error);
		this.notificationService.error(error instanceof Error ? error : String(error));
	}

	private async toggle(automation: IAutomationDescriptor): Promise<void> {
		if (this.pending.has(automation.id) || !this.automationService.canUpdateAutomation(automation.id)) {
			return;
		}
		this.pending.add(automation.id);
		this.keptRows.add(automation.id);
		try {
			await this.execute(automation.enabled ? AutomationCommands.disable.id : AutomationCommands.enable.id, automation);
		} finally {
			this.pending.delete(automation.id);
			if (!this._store.isDisposed) {
				this.renderRows();
			}
		}
	}

	private showRowMenu(automation: IAutomationDescriptor, anchor: ITableContextMenuEvent<AutomationRow>['anchor'], onHide: () => void, inPanel = false): void {
		// Turn On, Turn Off and Run now from this menu can move the row out of the current filter.
		this.keptRows.add(automation.id);
		const rowContext = this.scopedContext.createOverlay([
			[AutomationModalMenuInPanelContext.key, inPanel],
			[AutomationModalRowEnabledContext.key, automation.enabled],
			[AutomationModalRowCanUpdateContext.key, this.automationService.canUpdateAutomation(automation.id)],
			[AutomationModalRowCanDeleteContext.key, this.automationService.canDeleteAutomation(automation.id)],
			[AutomationModalRowCanRunContext.key, this.canRun(automation)],
			[AutomationModalRowExternalContext.key, automation.externalResource !== undefined],
			[AutomationModalRowHasLimitsContext.key, getAutomationAfterDate(automation.disableConditions) !== undefined],
			[AutomationModalRowCloudContext.key, automation.cloudTrigger !== undefined || automation.ownership !== undefined],
			[AutomationModalRowEventContext.key, hasAutomationEventTrigger(automation.cloudTrigger?.triggers ?? {})],
		]);
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			menuId: AgentsWindowMenus.AutomationsModalRowContext,
			menuActionOptions: { arg: automation, shouldForwardArgs: true },
			getActionsContext: () => this.actionContext,
			contextKeyService: rowContext,
			actionRunner: this.actionRunner,
			onHide: () => {
				if (!this._store.isDisposed) {
					onHide();
				}
			},
		});
	}

	private renderRows(): void {
		const query = this.search.value.trim().toLocaleLowerCase();
		const activeElement = dom.getActiveElement();
		const inHeader = this.sortHeaders.some(header => header.button === activeElement);
		const hadFocus = !!activeElement && !inHeader && this.table.getHTMLElement().contains(activeElement);
		const toggleId = dom.isHTMLElement(activeElement) ? activeElement.dataset.automationId : undefined;
		const focusedId = toggleId ?? this.table.getFocusedElements()[0]?.automation.id;
		const inCategory = this.allRows.filter(row => this.category === 'all' || row.category === this.category);
		this.rows = inCategory.filter(row => this.matchesStateFilter(row)
			&& [row.name, row.automation.prompt, row.schedule, row.target].some(value => value.toLocaleLowerCase().includes(query)));
		const sortItem = (row: AutomationRow) => ({ id: row.automation.id, name: row.name, target: row.target, activity: row.activity, lastRunTime: row.lastRunTime, nextRunTime: row.nextRunTime });
		this.rows.sort((first, second) => compareAutomationSortItems(sortItem(first), sortItem(second), this.sort, this.descending));
		this.table.splice(0, this.table.length, this.rows);
		this.updateSortHeaders();
		const focus = this.rows.findIndex(row => row.automation.id === focusedId);
		if (focus >= 0) {
			this.table.setFocus([focus]);
		}
		const selected = this.rows.findIndex(row => row.automation.id === this.selectedId);
		this.table.setSelection(selected >= 0 ? [selected] : []);
		if (hadFocus) {
			const toggle = this.toggleRenderer.getToggle(toggleId);
			if (toggle && !toggle.hasAttribute('disabled')) {
				toggle.focus();
			} else if (this.rows.length) {
				this.table.domFocus();
				if (focus < 0) {
					this.table.focusFirst();
				}
			} else {
				this.search.focus();
			}
		}
		for (const [category, { element, count }] of this.categories) {
			const total = this.allRows.filter(row => category === 'all' || row.category === category).length;
			count.textContent = String(total);
			element.setAttribute('aria-pressed', String(this.page === 'automations' && category === this.category));
			element.setAttribute('aria-label', total === 1
				? localize('automations.modal.categoryOne', "{0}, 1 automation", this.categoryLabel(category))
				: localize('automations.modal.categoryMany', "{0}, {1} automations", this.categoryLabel(category), total));
		}
		const enabledCount = inCategory.filter(row => row.activity === 'active').length;
		const stateCounts: Record<AutomationStateFilter, number> = { enabled: enabledCount, disabled: inCategory.length - enabledCount, all: inCategory.length };
		for (const { filter, element, count } of this.stateSegments) {
			count.textContent = String(stateCounts[filter]);
			element.setAttribute('aria-checked', String(filter === this.stateFilter));
			element.tabIndex = filter === this.stateFilter ? 0 : -1;
		}
		this.heading.textContent = this.pageHeading();
		this.description.textContent = this.pageDescription();
		const state = this.automationService.catalogueState.get();
		// The top bar announces loading and catalogue problems; this adds the count once there is one.
		this.message.textContent = state === 'loading' ? '' : localize('automations.modal.count', "{0} automations found", this.rows.length);
		this.renderTopbarStatus();
		this.renderDetail();
	}

	private showDetails(automation: IAutomationDescriptor): void {
		if (this.selectedId !== automation.id) {
			this.history.clear();
			this.expandedPrompt = undefined;
		}
		this.selectedId = automation.id;
		this.keptRows.add(automation.id);
		this.renderDetail();
	}

	private closeDetails(): void {
		this.selectedId = undefined;
		this.renderDetail();
		this.table.domFocus();
	}

	/** Escape closes the form on top first, then the details. */
	closeTopLayer(): boolean {
		if (this.form) {
			this.form.cancellation.cancel();
			return true;
		}
		if (this.selectedId) {
			this.closeDetails();
			return true;
		}
		return false;
	}

	private openForm(title: string) {
		if (this._store.isDisposed || !this.domNode.isConnected) {
			return undefined;
		}
		this.form?.cancellation.cancel();
		this.pendingFocus.clear();
		const opener = dom.getActiveElement();
		const form: IOpenForm = { cancellation: new CancellationTokenSource(), knownIds: new Set(this.allRows.map(row => row.automation.id)) };
		this.form = form;
		this.formTitle.textContent = title;
		dom.clearNode(this.formHost);
		this.updatePanel();
		return {
			container: this.formHost,
			contextKeyService: this.scopedContext,
			token: form.cancellation.token,
			done: (saved: boolean) => {
				form.cancellation.dispose();
				if (this.form !== form || this._store.isDisposed) {
					return;
				}
				this.form = undefined;
				if (saved) {
					this.pendingCreation = { knownIds: form.knownIds, until: Date.now() + 15_000 };
				}
				this.updatePanel();
				this.revealPendingCreation();
				// The form finishes disposing after it reports done, which drops focus; return it to
				// whatever opened the form, or to the list when that is gone (a create replaces the details).
				this.pendingFocus.value = disposableTimeout(() => {
					if (dom.isHTMLElement(opener) && opener.isConnected && this.domNode.contains(opener) && !saved) {
						opener.focus();
					} else if (this.page === 'templates' && this.templateRows.length) {
						this.templateRows[0].focus();
					} else {
						this.table.domFocus();
					}
				}, 0);
			},
		};
	}

	private updatePanel(): void {
		const detailsOpen = !this.detail.hidden && this.detailLayer.classList.contains('visible');
		const formOpen = !!this.form;
		this.detail.hidden = !detailsOpen && !formOpen;
		this.detail.classList.toggle('stacked', detailsOpen && formOpen);
		this.detail.classList.toggle('form-only', !detailsOpen && formOpen);
		this.formLayer.hidden = !formOpen;
		this.detailLayer.setAttribute('aria-hidden', String(formOpen));
		this.detailLayer.toggleAttribute('inert', formOpen);
		this.panelOpenContext.set(!this.detail.hidden);
		this.layoutPanel();
	}

	/** The control in the details that has focus, so a re-render can give focus to its replacement. */
	private detailFocusKey(): string | undefined {
		const active = dom.getActiveElement();
		return dom.isHTMLElement(active) && this.detailLayer.contains(active) ? active.closest<HTMLElement>('[data-focus-key]')?.dataset.focusKey : undefined;
	}

	private trackDetailFocus(key: string, element: HTMLElement): void {
		element.dataset.focusKey = key;
		this.detailFocusTargets.set(key, element);
	}

	private restoreDetailFocus(key: string | undefined): void {
		if (!key || this.detailFocusKey() === key) {
			return;
		}
		const replacement = this.detailFocusTargets.get(key);
		// A button that is briefly disabled (Run now while starting) keeps focus, so it is back in place when enabled.
		if (replacement?.isConnected && !replacement.hasAttribute('disabled')) {
			replacement.focus();
		} else if (!dom.isAncestorOfActiveElement(this.detailLayer)) {
			this.closeDetailButton.focus();
		}
	}

	private renderDetail(): void {
		const row = this.page === 'automations' ? this.rows.find(row => row.automation.id === this.selectedId) : undefined;
		const hadDetailFocus = dom.isAncestorOfActiveElement(this.detailLayer);
		const focusKey = this.detailFocusKey();
		this.detailFocusTargets.clear();
		this.detailRender.clear();
		this.detailLayer.classList.toggle('visible', !!row);
		this.detail.hidden = !row && !this.form;
		if (!row) {
			const deleted = !!this.selectedId && this.page === 'automations' && !this.allRows.some(candidate => candidate.automation.id === this.selectedId);
			if (deleted) {
				this.selectedId = undefined;
			}
			this.history.clear();
			this.updatePanel();
			if (hadDetailFocus) {
				this.search.focus();
			} else if (deleted) {
				// The delete confirmation returns focus to the removed panel, so give it to the table instead.
				this.pendingFocus.value = disposableTimeout(() => {
					const active = dom.getActiveElement();
					if (!active || active === active.ownerDocument.body) {
						this.table.domFocus();
					}
				}, 50);
			}
			this.layout();
			return;
		}
		const automation = row.automation;
		dom.clearNode(this.detailIcon);
		dom.append(this.detailIcon, renderIcon(row.category === 'repository' ? Codicon.repo : row.category === 'cloud' ? Codicon.cloud : Codicon.calendar));
		this.detailTitle.textContent = row.name;
		this.detailState.textContent = row.enabled;
		this.detailEnablementText = getAutomationEnablementText(row);
		// A one-time automation that already ran has no state to switch.
		this.detailSwitch.domNode.hidden = row.activity === 'completed';
		this.detailSwitch.checked = automation.enabled;
		this.detailSwitch.disabled = row.locked || this.pending.has(automation.id);
		this.detailSwitch.setAriaLabel(row.locked
			? localize('automations.modal.panelSwitchLocked', "Automation {0}. {1}", row.name, this.detailEnablementText)
			: localize('automations.modal.panelSwitchNamed', "Turn on automation {0}", row.name));

		this.renderPrompt(automation);

		dom.clearNode(this.detailActions);
		const run = this.detailRender.add(new Button(this.detailActions, { ...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: localize('automations.modal.runNamed', "Run {0} now", row.name) }));
		this.trackDetailFocus('run', run.element);
		run.label = `$(${Codicon.play.id}) ${localize('automations.modal.runNow', "Run now")}`;
		run.enabled = this.canRun(automation);
		this.detailRender.add(run.onDidClick(() => void this.runAutomation(automation)));
		const edit = this.detailRender.add(new Button(this.detailActions, { ...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: localize('automations.modal.editNamed', "Edit {0}", row.name) }));
		this.trackDetailFocus('edit', edit.element);
		edit.label = `$(${Codicon.edit.id}) ${localize('automations.modal.edit', "Edit")}`;
		edit.enabled = row.canUpdate;
		this.detailRender.add(edit.onDidClick(() => void this.execute(AutomationCommands.edit.id, automation)));
		const more = this.detailRender.add(new Button(this.detailActions, { ...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: localize('automations.modal.moreActions', "More actions for {0}", row.name) }));
		more.element.classList.add('automations-modal-icon-button');
		this.trackDetailFocus('more', more.element);
		more.label = `$(${Codicon.ellipsis.id})`;
		this.detailRender.add(this.hoverService.setupDelayedHover(more.element, { content: localize('automations.modal.more', "More actions") }));
		this.detailRender.add(more.onDidClick(() => this.showRowMenu(automation, more.element, () => more.focus(), true)));

		const latest = this.latestRuns.get(automation.id);
		const finished = this.latestFinishedRuns.get(automation.id);
		const sample = this.sampleResults.get(row.name.toLocaleLowerCase());
		this.renderStatus(row, latest, sample);
		this.detailRender.add(autorun(reader => this.renderResults(finished, finished && sample, reader)));
		this.renderFacts(row);
		// The header and Next run already say a one-time automation ran; the note explains the other locks.
		const note = automation.readOnlyReason ?? (row.locked && row.activity !== 'completed' ? row.enablementReason : undefined);
		if (note) {
			dom.append(this.detailFacts, dom.$('p.automations-modal-detail-note')).textContent = note;
		}
		if (!this.history.value) {
			this.history.value = this.scopedInstantiationService.createInstance(AutomationsModalHistory, this.historyHost, this.search.inputElement, this.openRunSession, this.rerun, this.historyRecovery);
		}
		this.history.value.setAutomation(automation.id);
		this.updatePanel();
		this.layout();
		this.restoreDetailFocus(focusKey);
	}

	/**
	 * Shows the prompt, clamped to a few lines with Show more at the end of the last visible line, and
	 * Show less inline after the full text.
	 */
	private renderPrompt(automation: IAutomationDescriptor): void {
		const hadFocus = dom.isAncestorOfActiveElement(this.detailPrompt);
		this.promptRender.clear();
		dom.clearNode(this.detailPrompt);
		const prompt = dom.append(this.detailPrompt, dom.$('p', { id: 'automations-modal-detail-prompt-text' }));
		const long = automation.prompt.length > 240 || automation.prompt.split('\n').length > 4;
		if (!long) {
			prompt.textContent = automation.prompt;
			return;
		}
		const expanded = this.expandedPrompt === automation.id;
		const toggle = dom.$<HTMLButtonElement>('button.automations-modal-prompt-toggle', {
			type: 'button', 'aria-expanded': String(expanded), 'aria-controls': prompt.id,
		});
		toggle.textContent = expanded ? localize('automations.modal.showLess', "Show less") : localize('automations.modal.showMore', "Show more");
		this.trackDetailFocus('prompt', toggle);
		this.promptRender.add(dom.addDisposableListener(toggle, dom.EventType.CLICK, () => {
			this.expandedPrompt = expanded ? undefined : automation.id;
			this.renderDetail();
		}));
		if (expanded) {
			prompt.append(automation.prompt, ' ', toggle);
		} else {
			// The toggle comes first so CSS can float it to the end of the last visible line.
			prompt.classList.add('clamped');
			prompt.append(toggle, automation.prompt);
			// A prompt that fits in the clamped lines at this width needs no toggle.
			if (prompt.clientHeight > 0 && prompt.scrollHeight <= prompt.clientHeight + 1) {
				toggle.remove();
				prompt.classList.remove('clamped');
				this.detailFocusTargets.delete('prompt');
			}
		}
		if (hadFocus && toggle.isConnected) {
			toggle.focus();
		}
	}

	private appendSectionHead(section: HTMLElement, title: string): void {
		const head = dom.append(section, dom.$('.automations-modal-section-head'));
		dom.append(head, dom.$('h3')).textContent = title;
	}

	private renderStatus(row: AutomationRow, run: IAutomationRun | undefined, sample: IAutomationSampleResult | undefined): void {
		dom.clearNode(this.detailStatus);
		this.appendSectionHead(this.detailStatus, localize('automations.modal.status', "Status"));
		const state = row.runState ?? 'unknown';
		const presentation = getAutomationRunStatePresentation(state);
		const line = dom.append(this.detailStatus, dom.$<HTMLButtonElement>('button.automations-modal-status-row', { type: 'button' }));
		this.trackDetailFocus('status', line);
		renderAutomationRunStateIcon(line, state);
		const text = dom.append(line, dom.$('span.automations-modal-status-text'));
		const time = formatAutomationRunTime(row.lastRunTime);
		const duration = run?.completedAt && run.startedAt ? Math.max(0, Date.parse(run.completedAt) - Date.parse(run.startedAt)) : undefined;
		const inProgress = state === 'running' || state === 'needsInput';
		const justNow = !!row.lastRunTime && Date.now() - Date.parse(row.lastRunTime) < 60_000;
		text.textContent = state === 'none' ? localize('automations.modal.notRunYet', "Not run yet") : state === 'unknown' || state === 'starting' ? presentation.label
			: inProgress && row.lastRunTime ? (justNow ? localize('automations.modal.startedJustNow', "Started just now") : localize('automations.modal.startedAt', "Started {0}", time))
				: duration !== undefined ? (justNow ? localize('automations.modal.statusJustNowDuration', "Just now, took {0}", formatDuration(duration)) : localize('automations.modal.statusTimeDuration', "{0}, took {1}", time, formatDuration(duration)))
					: time || presentation.label;
		const detail = inProgress ? run?.statusDescription ?? (state === 'needsInput' ? localize('automations.modal.needsInputDetail', "Waiting for your answer. Open the session to reply.") : undefined)
			: sample?.summary ?? run?.errorMessage ?? run?.statusDescription;
		if (detail) {
			dom.append(this.detailStatus, dom.$('p.automations-modal-status-detail')).textContent = detail;
		}
		const resource = run?.sessionResource;
		line.setAttribute('aria-label', [presentation.label, time, detail].filter(Boolean).join('. '));
		this.detailRender.add(this.hoverService.setupDelayedHover(line, { content: row.lastRunTime ? `${presentation.label} · ${new Date(row.lastRunTime).toLocaleString()}` : presentation.label }));
		line.disabled = !resource;
		if (resource) {
			dom.append(line, renderIcon(Codicon.chevronRight)).classList.add('automations-modal-row-chevron');
			this.detailRender.add(dom.addDisposableListener(line, dom.EventType.CLICK, () => void this.openRunSession(resource)));
		}
	}

	private renderResults(run: IAutomationRun | undefined, sample: IAutomationSampleResult | undefined, reader: IReader): void {
		const focusKey = this.detailFocusKey();
		this.renderResultItems(run, sample, reader);
		this.restoreDetailFocus(focusKey);
	}

	private renderResultItems(run: IAutomationRun | undefined, sample: IAutomationSampleResult | undefined, reader: IReader): void {
		dom.clearNode(this.detailResults);
		this.appendSectionHead(this.detailResults, localize('automations.modal.latestResult', "Latest result"));
		const resource = run?.sessionResource;
		const session = resource ? this.sessionsManagementService.getSession(resource) : undefined;
		const links: IResultLink[] = [];
		const openSession = async () => { if (resource) { await this.openRunSession(resource); } };
		const openBeside = async (open: () => Promise<unknown>) => {
			if (resource) {
				await this.openRunSession(resource);
			} else {
				await this.commandService.executeCommand(CLOSE_MODAL_EDITOR_COMMAND_ID);
			}
			await open();
		};
		const openWeb = (url: URI) => openBeside(() => this.commandService.executeCommand(BrowserViewCommandId.Open, { url: url.toString(true), openToSide: true }));
		for (const artifact of session?.artifacts?.read(reader) ?? []) {
			if (!artifact.isArtifact) {
				continue;
			}
			const link = artifact.link;
			const uri = artifact.uri;
			switch (artifact.kind) {
				case SessionArtifactKind.PullRequest:
					if (link) { links.push({ icon: Codicon.gitPullRequest, label: artifact.label, description: localize('automations.modal.pullRequest', "Pull request"), web: true, open: () => openWeb(link) }); }
					break;
				case SessionArtifactKind.Website:
					if (link) { links.push({ icon: Codicon.globe, label: artifact.label, description: link.authority, web: true, open: () => openWeb(link) }); }
					break;
				case SessionArtifactKind.File:
				case SessionArtifactKind.Resource:
					if (uri) { links.push({ icon: Codicon.fileMedia, label: artifact.label, description: basename(uri), open: () => openBeside(() => this.commandService.executeCommand('vscode.open', uri)) }); }
					break;
			}
		}
		const changes = session?.changesSummary?.read(reader);
		const files = changes?.files || sample?.files?.count || 0;
		if (files > 0) {
			const additions = changes?.files ? changes.additions : sample?.files?.additions ?? 0;
			const deletions = changes?.files ? changes.deletions : sample?.files?.deletions ?? 0;
			links.push({
				icon: Codicon.diffMultiple,
				label: files === 1 ? localize('automations.modal.filesOne', "1 file changed") : localize('automations.modal.filesMany', "{0} files changed", files),
				description: `+${additions} \u2212${deletions}`,
				open: openSession,
			});
		}
		if (sample?.pullRequest) {
			const url = sample.pullRequest.url;
			links.push({ icon: Codicon.gitPullRequest, label: sample.pullRequest.title, description: localize('automations.modal.pullRequest', "Pull request"), web: true, open: () => openWeb(url) });
		}
		if (sample?.preview) {
			const url = sample.preview.url;
			links.push({ icon: Codicon.globe, label: sample.preview.title, description: url.authority, web: true, open: () => openWeb(url) });
		}
		if (sample?.media) {
			const media = sample.media.resource;
			links.push({ icon: Codicon.fileMedia, label: sample.media.title, description: localize('automations.modal.video', "Video"), open: () => openBeside(() => this.commandService.executeCommand('vscode.open', media)) });
		}
		if (!links.length) {
			// Nothing to open: the section stays out of the way until a result arrives.
			this.detailResults.hidden = true;
			return;
		}
		this.detailResults.hidden = false;
		const list = dom.append(this.detailResults, dom.$('.automations-modal-result-list'));
		for (const link of links) {
			const item = dom.append(list, dom.$<HTMLButtonElement>('button.automations-modal-result', { type: 'button' }));
			this.trackDetailFocus(`result:${link.label}`, item);
			dom.append(item, renderIcon(link.icon)).setAttribute('aria-hidden', 'true');
			dom.append(item, dom.$('span.automations-modal-result-label')).textContent = link.label;
			dom.append(item, dom.$('span.automations-modal-result-description')).textContent = link.description;
			dom.append(item, renderIcon(link.web ? Codicon.linkExternal : Codicon.chevronRight)).classList.add('automations-modal-row-chevron');
			item.setAttribute('aria-label', `${link.label}, ${link.description}`);
			this.detailRender.add(dom.addDisposableListener(item, dom.EventType.CLICK, () => {
				link.open().catch(error => this.reportError(error));
			}));
		}
	}

	private renderFacts(row: AutomationRow): void {
		dom.clearNode(this.detailFacts);
		this.appendSectionHead(this.detailFacts, localize('automations.modal.detailsSection', "Details"));
		const list = dom.append(this.detailFacts, dom.$('dl.automations-modal-facts'));
		const automation = row.automation;
		const endDate = getAutomationAfterDate(automation.disableConditions);
		const nextRun = row.activity === 'completed' ? localize('automations.modal.factRanOnce', "Already ran, so it won't run again")
			: row.activity === 'inactive' ? localize('automations.modal.factOff', "Off, so it won't run")
				: row.activity === 'ended' && automation.schedule.interval !== 'manual' ? localize('automations.modal.factEndedNoRuns', "Ended, so it won't run on its schedule")
					: row.nextRunTime !== undefined ? formatAutomationFullDateTime(row.nextRunTime)
						: automation.schedule.interval === 'manual' ? localize('automations.modal.factManual', "Only when you run it") : undefined;
		const facts: [string, string | undefined][] = [
			[localize('automations.modal.factSchedule', "Schedule"), row.schedule],
			[localize('automations.modal.factRunsOn', "Runs on"), row.target],
			[localize('automations.modal.factNextRun', "Next run"), nextRun],
			[row.activity === 'ended' ? localize('automations.modal.factEndedOn', "Ended") : localize('automations.modal.factEnds', "Turns off"), endDate ? new Date(endDate).toLocaleDateString() : undefined],
			[localize('automations.modal.factCreated', "Created"), automation.createdAt ? new Date(automation.createdAt).toLocaleDateString() : undefined],
		];
		for (const [index, [label, value]] of facts.entries()) {
			if (value) {
				dom.append(list, dom.$('dt')).textContent = label;
				const description = dom.append(list, dom.$('dd'));
				description.textContent = value;
				if (index === 0) {
					this.detailRender.add(this.hoverService.setupDelayedHover(description, { content: row.scheduleDetails }));
				}
			}
		}
	}

	private rowSummary(row: AutomationRow): string {
		const state = getAutomationEnablementText(row);
		return localize('automations.modal.rowSummary', "{0}. {1}. Runs on {2}. Last run: {3}. {4}", row.name, row.schedule, row.target, row.lastRun, /[.!?]$/.test(state) ? state : `${state}.`);
	}

	getAccessibilityContent(): string {
		if (this.page === 'runs') {
			return [this.heading.textContent, this.description.textContent, this.runsHistory.value?.getAccessibilityContent()].filter(Boolean).join('\n');
		}
		if (this.page === 'templates') {
			return [this.heading.textContent, this.description.textContent, ...this.templateRows.map(row => row.getAttribute('aria-label'))].filter(Boolean).join('\n');
		}
		const selected = this.rows.find(row => row.automation.id === this.selectedId);
		return [this.heading.textContent, this.statusText, this.message.textContent, ...this.rows.map(row => this.rowSummary(row)),
		...(!this.detail.hidden && selected ? [selected.automation.prompt, selected.scheduleDetails, selected.automation.readOnlyReason] : []),
		this.history.value?.getAccessibilityContent()].filter(Boolean).join('\n');
	}

	focus(): void {
		this.search.focus();
	}

	getVerticalSashLeft(): number {
		return this.main.clientWidth - this.currentPanelWidth();
	}

	getVerticalSashHeight(): number {
		return this.main.clientHeight;
	}

	private clampPanelWidth(width: number): number {
		const max = Math.max(PANEL_MIN_WIDTH, this.main.clientWidth - PANEL_TABLE_STRIP);
		return Math.round(Math.min(max, Math.max(PANEL_MIN_WIDTH, width)));
	}

	private currentPanelWidth(): number {
		const width = this.clampPanelWidth(this.panelWidth ?? this.main.clientWidth * 0.45);
		return this.form ? this.clampPanelWidth(Math.max(width, PANEL_FORM_WIDTH)) : width;
	}

	private layoutPanel(): void {
		const narrow = this.domNode.classList.contains('narrow');
		const width = narrow || this.detail.hidden ? '' : `${this.currentPanelWidth()}px`;
		const resized = this.detail.style.width !== width;
		this.detail.style.width = width;
		this.sash.state = narrow || this.detail.hidden ? SashState.Disabled : SashState.Enabled;
		this.sash.layout();
		this.history.value?.layout();
		// Whether a long prompt overflows its clamped lines depends on the panel's width.
		const automation = this.detailLayer.classList.contains('visible') && this.expandedPrompt !== this.selectedId && this.selectedId
			? this.automationService.getAutomation(this.selectedId) : undefined;
		if (resized && automation) {
			this.renderPrompt(automation);
		}
	}

	layout(): void {
		this.domNode.classList.toggle('narrow', this.domNode.clientWidth < NARROW_WIDTH);
		const width = Math.max(this.tableMinWidth, this.tableContainer.clientWidth);
		const height = Math.max(100, this.tableContainer.clientHeight - (width > this.tableContainer.clientWidth ? 10 : 0));
		dom.size(this.tableInner, width, height);
		this.table.layout(height, width);
		this.tableScrollable.scanDomNode();
		this.layoutPanel();
		this.runsHistory.value?.layout();
	}
}

function formatDuration(milliseconds: number): string {
	const minutes = Math.round(milliseconds / 60_000);
	if (minutes < 1) {
		return localize('automations.modal.durationSeconds', "{0} sec", Math.max(1, Math.round(milliseconds / 1000)));
	}
	if (minutes < 60) {
		return localize('automations.modal.durationMinutes', "{0} min", minutes);
	}
	return localize('automations.modal.durationHours', "{0} hr {1} min", Math.floor(minutes / 60), minutes % 60);
}
