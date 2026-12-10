/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ITableContextMenuEvent } from '../../../../base/browser/ui/table/table.js';
import { Switch } from '../../../../base/browser/ui/toggle/switch.js';
import { ActionRunner } from '../../../../base/common/actions.js';
import { IntervalTimer, RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { autorun, IReader, observableSignal, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { cloudSandboxAddress } from '../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IExtensionRemoteAgentHostsService } from '../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { IMissionControlEnvironmentService } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { agentHostAuthority } from '../../../../platform/agentHost/common/agentHostUri.js';
import { getEntryAddress, IRemoteAgentHostService, readSSHRemoteAgentHostEntries, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IWSLRemoteAgentHostService, WSL_ADDRESS_PREFIX } from '../../../../platform/agentHost/common/wslRemoteAgentHost.js';
import { BrowserViewCommandId } from '../../../../platform/browserView/common/browserView.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchTable } from '../../../../platform/list/browser/listService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createManagementModalIconButton, IManagementModalNotice, IManagementModalViewState, managementModalIconButtonStyles, ManagementModalRowControls, ManagementModalWidget } from '../../../../workbench/browser/managementModal/managementModal.js';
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
import { CONNECT_REMOTE_COMMAND_ID, OPEN_REMOTES_EDITOR_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { AgentsWindowMenus } from '../../../browser/agentsWindowMenus.js';
import { ShowSharedAutomationsByOthersContext } from '../../../common/agentsWindowContextKeys.js';
import { formatSchedule, getAutomationsViewContent, getAutomationRemoteStatusPresentation, getConnectedAutomationRemoteCount, getUnavailableAutomationsReasons } from '../../sessions/browser/views/automationCataloguePresentation.js';
import { automationRunWithLocalProgress, isLocalAutomationRunStarting } from '../../sessions/browser/views/automationRunProgress.js';
import { IAutomationTemplate, readAutomationTemplates } from '../../sessions/browser/views/automationTemplates.js';
import { AutomationCommands, takeAutomationCatalogueRefreshHandOff } from './automationCommands.js';
import { AutomationImportDropTarget } from './automationImportDropTarget.js';
import { IAutomationDialogInlineForm, IAutomationDialogInlineSlot, setAutomationDialogInlineHost } from './automationDialogService.js';
import { withAutomationDialogPersistenceTelemetry } from './automationTelemetry.js';
import { IAutomationRunDispatch } from '../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { getAutomationAfterDate } from '../../../../platform/agentHost/common/automationDisableConditions.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { GITHUB_REMOTE_FILE_SCHEME, SessionArtifactKind, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';
import { AutomationModalRowCloudContext, AutomationModalRowEventContext, AutomationModalRowExternalContext, AutomationModalRowHasLatestSessionContext, AutomationModalRowHasLimitsContext, AutomationModalRowCanDeleteContext, AutomationModalRowCanRunContext, AutomationModalRowCanUpdateContext, AutomationModalRowEnabledContext, AutomationModalMenuInPanelContext, AutomationsModalContext, AutomationsModalHasOthersContext, createAutomationsModalActionViewItem, IAutomationsModalActionContext } from './automationsModalActions.js';
import { AUTOMATION_ACTIONS_COLUMN_WIDTH, AUTOMATION_TABLE_ROW_HEIGHT, AutomationCategory, AutomationCellRenderer, AutomationRow, AutomationRunState, automationTableColumns, formatAutomationRunTime, getAutomationEnablementText, getAutomationRowActions, getAutomationRunStatePresentation, renderAutomationRunStateIcon } from './automationsTableRenderers.js';
import { AutomationsModalHistory, IAutomationsModalHistoryRecovery, IAutomationsModalRerun } from './automationsModalHistory.js';
import { compareAutomationSortItems, formatAutomationFullDateTime, getAutomationActivity, getAutomationEnablement, getAutomationRerunState, getAutomationScheduleSummary } from './automationsModalPresentation.js';
import './media/automationsModal.css';

type AutomationsModalPage = 'automations' | 'runs' | 'templates';

/** Enabled shows automations that are on and haven't ended, Disabled those that are off, ended or already ran once. */
type AutomationStateFilter = 'enabled' | 'disabled' | 'all';

const PANEL_WIDTH_STORAGE_KEY = 'sessions.automations.modal.panelWidth';
const CLOSE_MODAL_EDITOR_COMMAND_ID = 'workbench.action.closeModalEditor';

/** What the modal showed when it closed, so reopening it in the same window returns there. */
export interface IAutomationsModalViewState {
	readonly modal: IManagementModalViewState;
	/** The environment chosen in the environments popover. */
	readonly environment: string | undefined;
}

interface IAutomationEnvironment {
	/** The automation provider's id. */
	readonly id: string;
	readonly label: string;
	readonly remote: boolean;
	readonly cloud?: boolean;
	readonly state: 'connected' | 'connecting' | 'disconnected' | 'unavailable';
	readonly detail?: string;
	readonly count: number;
}

/** A workspace's name. Cloud automations target a repository (`github-remote-file:/owner/repo/ref`), so they read owner/repo. */
function getAutomationWorkspaceLabel(folderUri: URI): string {
	if (folderUri.scheme === GITHUB_REMOTE_FILE_SCHEME) {
		const [owner, repo] = folderUri.path.split('/').filter(Boolean);
		if (owner && repo) {
			return `${owner}/${repo}`;
		}
	}
	return basename(folderUri);
}

/** The harness an automation runs with, from its session type: Copilot, Claude or Codex. */
function getAutomationHarnessLabel(sessionTypeId: string | undefined): string | undefined {
	if (!sessionTypeId) {
		return undefined;
	}
	const id = sessionTypeId.toLowerCase();
	return id.includes('claude') ? 'Claude' : id.includes('codex') ? 'Codex' : id.includes('copilot') ? 'Copilot' : sessionTypeId;
}

interface IResultLink {
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly description: string;
	/** Opens in the integrated browser rather than in the session. */
	readonly web?: boolean;
	readonly open: () => Promise<void>;
}

/** The Automations modal: automations, their sessions and templates in a shared management modal. */
export class AutomationsModalWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly widget: ManagementModalWidget<AutomationRow>;
	private readonly remotesButton: Button;
	private remotesText = '';
	/** The environment chosen in the environments popover, which filters the table to it. */
	private environmentFilter: string | undefined;
	private environments: readonly IAutomationEnvironment[] = [];
	private readonly connectingEnvironments = new Set<string>();
	private renderEnvironmentsPopover: (() => void) | undefined;
	private readonly refreshButton: Button;
	/** A refresh the person asked for, so a second request waits for it instead of repeating it. */
	private userRefresh: Promise<void> | undefined;
	private readonly refreshing = observableValue(this, false);
	/** Remote management is on and a remote is disconnected or unavailable, so Manage Remotes can reconnect it. */
	private readonly canManageRemotes = observableValue(this, false);
	/** Session history hides the top bar, so its list offers the modal's own Refresh and Manage Remotes. */
	private readonly historyRecovery: IAutomationsModalHistoryRecovery = {
		refreshing: this.refreshing,
		canManageRemotes: this.canManageRemotes,
		refresh: () => this.refreshNow(),
		manageRemotes: () => this.openRemotes(),
	};
	private readonly refreshError = observableValue<string | undefined>(this, undefined);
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
	private readonly runsHistory = this._register(new MutableDisposable<AutomationsModalHistory>());
	private templateRows: HTMLElement[] = [];
	private readonly detailState: HTMLElement;
	private readonly detailSwitch: Switch;
	/** The state and switch in the panel header, which explain themselves on hover. */
	private readonly detailEnablement: HTMLElement;
	private detailEnablementText = '';
	private readonly detailPrompt: HTMLElement;
	private readonly detailActions: HTMLElement;
	private readonly detailStatus: HTMLElement;
	private readonly detailResults: HTMLElement;
	private readonly historyHost: HTMLElement;
	private readonly detailFacts: HTMLElement;
	private readonly detailRender = this._register(new DisposableStore());
	private readonly promptRender = this._register(new DisposableStore());
	/** The automation whose details last rendered, so opening another one starts with its prompt collapsed. */
	private detailsFor: string | undefined;
	private pendingCreation: { readonly id: string; readonly until: number } | undefined;
	private readonly scopedContext: IContextKeyService;
	private readonly history = this._register(new MutableDisposable<AutomationsModalHistory>());
	private readonly scopedInstantiationService: IInstantiationService;
	private rows: AutomationRow[] = [];
	private allRows: AutomationRow[] = [];
	private readonly latestRuns = new Map<string, IAutomationRun>();
	/** The newest finished run per automation, whose result stays in view while a new run is going. */
	private readonly latestFinishedRuns = new Map<string, IAutomationRun>();
	private category: AutomationCategory = 'all';
	// Session history leads the sidebar, so the modal opens there unless it reopens where it was.
	private page: AutomationsModalPage = 'runs';
	/** Automations the person opened or acted on stay in view until the filter or category changes, so a row or its open details don't disappear when its state changes. */
	private readonly keptRows = new Set<string>();
	/** Set while the modal changes its own filters or destination, which keeps the rows the person acted on. */
	private programmatic = false;
	/** An automation to reopen the details of once the catalogue lists it. */
	private restoreSelectionId: string | undefined;
	private expandedPrompt: string | undefined;
	private readonly pending = new Set<string>();
	private readonly startingRuns = observableValue<ReadonlyMap<string, ReadonlySet<string>>>(this, new Map());
	private readonly actionContext: IAutomationsModalActionContext;
	private readonly actionRunner: ActionRunner;

	/** The table the shared modal renders. */
	protected get table(): WorkbenchTable<AutomationRow> {
		return this.widget.table;
	}

	constructor(
		container: HTMLElement,
		openWithAgent: () => Promise<void>,
		private readonly openRunSession: (resource: URI) => Promise<void>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAutomationService private readonly automationService: IAutomationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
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
		let hasOthersContext!: IContextKey<boolean>;
		let showOthersContext!: IContextKey<boolean>;
		const showSharedByOthers = observableShowSharedAutomationsByOthers(this, storageService, this._store);
		const actionContext: IAutomationsModalActionContext = this.actionContext = {
			openWithAgent,
			runAutomation: automation => this.runAutomation(automation),
			openLatestSession: automation => this.openLatestSession(automation),
		};
		const actionRunner = this.actionRunner = this._register(new ActionRunner());
		this._register(actionRunner.onDidRun(event => {
			if (event.error) {
				this.reportError(event.error);
			}
		}));

		let ariaLabel = localize('automations.modal.table', "Automations. Columns: Name, Schedule, Runs on, Last run, Enabled.");
		const help = keybindingService.lookupKeybinding('editor.action.accessibilityHelp')?.getAriaLabel();
		if (configurationService.getValue<boolean>(AccessibilityVerbositySettingId.Automations) && help) {
			ariaLabel = localize('automations.modal.tableWithHelp', "{0} Use {1} for accessibility help.", ariaLabel, help);
		}
		const toggle = (automation: IAutomationDescriptor) => { void this.toggle(automation); };
		const rowControls = new ManagementModalRowControls();
		const openLatest = (row: AutomationRow) => void this.openLatestSession(row.automation);
		const sortItem = (row: AutomationRow) => ({ id: row.automation.id, name: row.name, target: row.target, lastRunTime: row.lastRunTime, nextRunTime: row.nextRunTime });
		let remotesButton!: Button;
		let refreshButton!: Button;
		const segmentDescriptions = {
			all: localize('automations.modal.anyStateDescription', "Every automation"),
			enabled: localize('automations.modal.onlyEnabledDescription', "Automations that are on and haven't ended, including ones on a host VS Code can't reach right now"),
			disabled: localize('automations.modal.onlyDisabledDescription', "Automations that are off or have ended"),
		};

		this.widget = this._register(instantiationService.createInstance(ManagementModalWidget<AutomationRow>, container, {
			className: 'automations-modal-widget',
			initializeContext: contextKeyService => {
				AutomationsModalContext.bindTo(contextKeyService).set(true);
				hasOthersContext = AutomationsModalHasOthersContext.bindTo(contextKeyService);
				showOthersContext = ShowSharedAutomationsByOthersContext.bindTo(contextKeyService);
			},
			// Sidebar: pages for the sessions automations started and for templates, then the catalogue's categories.
			navigation: {
				ariaLabel: localize('automations.modal.sections', "Automation sections"),
				initial: 'runs',
				items: [
					{ kind: 'page', id: 'runs', icon: Codicon.history, label: localize('automations.modal.sessionHistoryPage', "Session history"), className: 'automations-modal-runs-page' },
					{ kind: 'page', id: 'templates', icon: Codicon.library, label: localize('automations.modal.templatesPage', "Templates"), className: 'automations-modal-templates-page' },
					{ kind: 'separator' },
					{ kind: 'collection', id: 'all', icon: Codicon.calendar, label: this.categoryLabel('all'), showsCount: true },
					{ kind: 'collection', id: 'personal', icon: Codicon.account, label: this.categoryLabel('personal'), showsCount: true },
					{ kind: 'collection', id: 'cloud', icon: Codicon.cloud, label: this.categoryLabel('cloud'), showsCount: true },
					{ kind: 'collection', id: 'repository', icon: Codicon.repo, label: this.categoryLabel('repository'), showsCount: true },
				],
			},
			// State filters, where automations run, connection status, refresh and search.
			filterBar: {
				ariaLabel: localize('automations.modal.filters', "Automation filters"),
				items: [
					{
						// All comes first, as in Customizations; Enabled is still the default.
						kind: 'segments', ariaLabel: localize('automations.modal.filter', "Filter automations by state"), initial: 'enabled', segments: [
							{ id: 'all', label: localize('automations.modal.anyState', "All"), description: segmentDescriptions.all },
							{ id: 'enabled', label: localize('automations.modal.onlyEnabled', "Enabled"), description: segmentDescriptions.enabled },
							{ id: 'disabled', label: localize('automations.modal.onlyDisabled', "Disabled"), description: segmentDescriptions.disabled },
						],
					},
					{
						// How many remotes are connected, as a count rather than a warning; selecting it lists the environments.
						kind: 'custom', render: bar => {
							remotesButton = this._register(new Button(bar, { ...managementModalIconButtonStyles, supportIcons: true }));
							remotesButton.element.classList.add('automations-modal-remotes');
							remotesButton.element.hidden = true;
							// The popover says the same thing, so the hover stays out of its way while it's open.
							this._register(hoverService.setupDelayedHover(remotesButton.element, () => ({ content: this.renderEnvironmentsPopover ? '' : this.remotesText })));
							remotesButton.element.setAttribute('aria-haspopup', 'dialog');
							remotesButton.element.setAttribute('aria-expanded', 'false');
							this._register(remotesButton.onDidClick(() => this.showEnvironments()));
						},
					},
					{ kind: 'facet', id: 'workspace', allLabel: localize('automations.modal.allWorkspaces', "All workspaces") },
					{ kind: 'facet', id: 'harness', allLabel: localize('automations.modal.allHarnesses', "All harnesses") },
					// Catalogue problems, each with the way to recover.
					{ kind: 'notices' },
					{
						kind: 'custom', render: bar => {
							refreshButton = createManagementModalIconButton(bar, hoverService, localize('automations.modal.refresh', "Refresh Automations"), Codicon.refresh, this._store);
							refreshButton.element.classList.add('automations-modal-refresh');
							this._register(refreshButton.onDidClick(() => void this.refreshNow()));
						},
					},
					{ kind: 'search', placeholder: localize('automations.modal.search', "Search automations"), ariaLabel: localize('automations.modal.search', "Search automations") },
				],
			},
			actions: {
				menuId: AgentsWindowMenus.AutomationsModalToolbar,
				ariaLabel: localize('automations.modal.actions', "Automation actions"),
				actionRunner,
				menuOptions: { arg: actionContext },
				actionViewItemProvider: (action, options, scopedInstantiationService) => createAutomationsModalActionViewItem(action, options, scopedInstantiationService, actionRunner),
			},
			table: {
				ariaLabel,
				columnHeadersLabel: localize('automations.modal.columnHeaders', "Automation columns"),
				defaultSort: { column: 'name', descending: false },
				rowHeight: AUTOMATION_TABLE_ROW_HEIGHT,
				columns: automationTableColumns.map(column => ({
					id: column.id, label: column.label, weight: column.weight, minimumWidth: column.minimumWidth,
					renderer: new AutomationCellRenderer(column.id, toggle, hoverService, rowControls, column.id === 'enabled' ? undefined : openLatest),
					sort: column.ascendingLabel === undefined || column.descendingLabel === undefined ? undefined : {
						compare: (a: AutomationRow, b: AutomationRow, descending: boolean) => compareAutomationSortItems(sortItem(a), sortItem(b), column.id, descending),
						ascendingLabel: column.ascendingLabel,
						descendingLabel: column.descendingLabel,
						// Last run starts newest first; the others start alphabetical or soonest first.
						defaultDescending: column.id === 'lastRun',
					},
				})),
				getId: row => row.automation.id,
				getAriaLabel: row => this.rowSummary(row),
				getKeyboardNavigationLabel: row => row.name,
				rowControls,
				// Acting on a row focuses it, so its actions stay in view while the run starts or the menu is open.
				rowActions: {
					width: AUTOMATION_ACTIONS_COLUMN_WIDTH,
					getActions: row => getAutomationRowActions(row, {
						run: automation => void this.runAutomation(automation),
						edit: automation => void this.execute(AutomationCommands.edit.id, automation),
						showMenu: (automation, anchor) => this.showRowMenu(automation, anchor, () => this.table.domFocus()),
						canRun: automation => this.canRun(automation),
					}),
				},
				showContextMenu: (row, anchor, onHide) => {
					const automation = this.automationService.getAutomation(row.automation.id);
					if (automation) {
						this.showRowMenu(automation, anchor, onHide);
					}
				},
			},
			details: {
				ariaLabel: localize('automations.modal.details', "Automation details"),
				getTitle: row => row.name,
				getIcon: row => row.category === 'repository' ? Codicon.repo : row.category === 'cloud' ? Codicon.cloud : Codicon.calendar,
				render: row => this.renderDetail(row),
				clear: () => this.clearDetail(),
				didResize: () => this.detailResized(),
			},
			form: { icon: Codicon.edit, cancelLabel: localize('automations.modal.cancelForm', "Cancel") },
			panelWidthStorageKey: PANEL_WIDTH_STORAGE_KEY,
			renderPage: (id, page) => this.renderPage(id, page),
			hasItem: id => this.allRows.some(row => row.automation.id === id),
			didLayout: () => {
				this.history.value?.layout();
				this.runsHistory.value?.layout();
			},
		}));
		this.domNode = this.widget.domNode;
		this.remotesButton = remotesButton;
		this.refreshButton = refreshButton;
		this.scopedContext = this.widget.scopedContextKeyService;
		this.scopedInstantiationService = this.widget.scopedInstantiationService;

		// The details header shows the state and switch beside the title; the content leads with what the latest run did and made.
		this.detailEnablement = dom.$('.automations-modal-panel-enablement');
		this._register(this.hoverService.setupDelayedHover(this.detailEnablement, () => ({ content: this.detailEnablementText })));
		this.detailState = dom.append(this.detailEnablement, dom.$('span.automations-modal-panel-state'));
		this.detailState.setAttribute('aria-hidden', 'true');
		this.detailSwitch = this._register(new Switch({ ariaLabel: localize('automations.modal.panelSwitch', "On"), title: false }));
		this.detailEnablement.appendChild(this.detailSwitch.domNode);
		this._register(this.detailSwitch.onChange(() => {
			const automation = this.widget.selectedId ? this.automationService.getAutomation(this.widget.selectedId) : undefined;
			if (automation) {
				this.detailSwitch.checked = automation.enabled;
				void this.toggle(automation);
			}
		}));
		this.widget.addDetailsHeaderElement(this.detailEnablement);
		const detailContent = this.widget.detailsContent;
		this.detailActions = dom.append(detailContent, dom.$('.automations-modal-detail-actions'));
		this.detailStatus = dom.append(detailContent, dom.$('section.automations-modal-section'));
		this.detailResults = dom.append(detailContent, dom.$('section.automations-modal-section.automations-modal-results'));
		this.historyHost = dom.append(detailContent, dom.$('.automations-modal-history-host'));
		const promptSection = dom.append(detailContent, dom.$('section.automations-modal-section.automations-modal-prompt-section'));
		this.appendSectionHead(promptSection, localize('automations.modal.prompt', "Prompt"));
		this.detailPrompt = dom.append(promptSection, dom.$('.automations-modal-detail-prompt'));
		this.detailFacts = dom.append(detailContent, dom.$('section.automations-modal-section'));
		this._register(setAutomationDialogInlineHost({ acquire: (title, form) => this.openForm(title, form) }));
		this._register(this.scopedInstantiationService.createInstance(AutomationImportDropTarget, this.domNode));

		this._register(this.widget.onDidChangeNavigation(id => {
			const page: AutomationsModalPage = id === 'runs' || id === 'templates' ? id : 'automations';
			if (page === 'automations') {
				this.category = id as AutomationCategory;
				if (!this.programmatic) {
					this.keptRows.clear();
				}
			}
			this.page = page;
			this.domNode.dataset.page = page;
			this.renderRows();
		}));
		this._register(this.widget.onDidChangeFilter(change => {
			if (change.kind !== 'search' && !this.programmatic) {
				this.keptRows.clear();
			}
			this.renderRows();
		}));
		// An automation whose details someone opens stays listed until the filter or category changes.
		this._register(this.widget.table.onDidOpen(event => {
			if (event.element) {
				this.keptRows.add(event.element.automation.id);
			}
		}));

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
			// One-time automations are scheduled messages: they belong in the session list, not among automations.
			this.allRows = automations.filter(automation => automation.schedule.interval !== 'once').map(automation => {
				const provider = providers.find(provider => provider.id === automation.target.providerId);
				const last = this.latestRuns.get(automation.id);
				const progressed = last && automationRunWithLocalProgress(last, chatModels, reader);
				const time = last?.startedAt ?? automation.lastRunAt ?? '';
				const requesting = this.startingRuns.read(reader).has(automation.id);
				const settled = historyState === 'ready' && catalogueState === 'ready';
				// A run's own state can lag its session's: the session says when it is waiting for input.
				const waitingSession = progressed?.status === 'running' && last?.sessionResource
					? this.sessionsManagementService.getSession(last.sessionResource)?.status.read(reader) === SessionStatus.NeedsInput : false;
				const runState: AutomationRunState = requesting ? 'starting' : !progressed ? (settled && !time ? 'none' : 'unknown')
					: progressed.needsInput || waitingSession ? 'needsInput'
						: progressed.status === 'pending' ? 'starting'
							: progressed.status === 'running' ? 'running'
								: progressed.status === 'completed' ? 'succeeded' : 'failed';
				const label = progressed ? progressed.statusDescription ?? getAutomationRunStatePresentation(runState).label : '';
				const canUpdate = automationService.canUpdateAutomation(automation.id);
				const cloud = !!automationService.getProviderConfiguration?.(automation.target.providerId);
				const environment = cloud ? localize('automations.modal.cloud', "Cloud") : provider?.label ?? automation.targetDisplay?.label ?? localize('automations.modal.thisComputer', "This Computer");
				const oneTimeRun = automation.oneTimeRunId !== undefined ? runs.find(run => run.id === automation.oneTimeRunId) : undefined;
				const schedule = getAutomationScheduleSummary(automation, oneTimeRun, now);
				const enablement = getAutomationEnablement(automation, {
					canUpdate, catalogueState, oneTimeRun, now,
					unavailableProvider: unavailableProviders.find(candidate => candidate.id === automation.target.providerId),
				});
				return {
					automation,
					category: automation.ownership === 'repository' ? 'repository' : cloud ? 'cloud' : 'personal',
					name: automation.name,
					schedule: schedule.label,
					scheduleDetails: schedule.details,
					nextRunTime: schedule.nextRun,
					target: environment,
					workspace: automation.target.kind === 'workspace' ? getAutomationWorkspaceLabel(automation.target.folderUri) : localize('automations.modal.chat', "Chat"),
					environment,
					harness: getAutomationHarnessLabel(automation.target.sessionTypeId),
					lastRun: requesting ? localize('automations.modal.starting', "Starting run...") : time ? localize('automations.modal.runAt', "{0} {1}", label, new Date(time).toLocaleString()).trim()
						: settled ? localize('automations.modal.never', "Never") : localize('automations.modal.unknownRun', "Unknown"),
					lastRunTime: time,
					latestSession: last?.sessionResource,
					latestExternal: last?.externalResource,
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
			const remoteStatus = getAutomationRemoteStatusPresentation(unavailableProviders, remoteAgentHostService.configuredEntries, managementEnabled);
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
				// A disconnected remote isn't a warning, but Manage Remotes still reconnects it. Dev tunnels count in the remote count instead.
				remoteUnavailable: unavailableProviders.some(provider => remoteProviderIds.has(provider.id) && !remoteStatus.replacedTunnelProviderIds.has(provider.id)),
				cloudDisabled: configurationService.getValue<boolean>(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING) === false,
			};
			this.canManageRemotes.set(managementEnabled && (this.remoteStatus.connected < this.remoteStatus.tunnels || this.remoteStatus.remoteUnavailable), undefined);
			const tunnelProviderIds = new Set(remoteStatus.tunnelEntries.map(entry => `agenthost-${agentHostAuthority(getEntryAddress(entry))}`));
			// GitHub Environments start on demand, so the environments list leaves out the ones that aren't connected.
			const githubEnvironmentProviderIds = new Set(missionControlEnvironmentService.hosts.read(reader).map(host => `agenthost-${agentHostAuthority(cloudSandboxAddress(host.id))}`));
			this.environments = this.getEnvironments(automationService.availableProviders.read(reader), unavailableProviders.filter(provider => provider.unavailableReasonCode !== 'disconnected' || !githubEnvironmentProviderIds.has(provider.id)), new Set([...remoteProviderIds, ...tunnelProviderIds]));
			this.renderRows();
			this.renderEnvironmentsPopover?.();
			this.restoreSelection(catalogueState === 'ready');
		}));
		this._register(autorun(reader => {
			this.refreshError.read(reader);
			this.refreshing.read(reader);
			this.renderTopbarStatus();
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
		this.navigate(this.widget.navigationId);
		// Switching here from the cards view keeps the catalogue that view had; the schedule above refreshes it later.
		if (!takeAutomationCatalogueRefreshHandOff()) {
			void refresh();
		}
	}

	/** Shows a destination as the modal itself, which keeps the rows the person acted on. */
	private navigate(id: string): void {
		this.programmatic = true;
		try {
			this.widget.selectNavigation(id);
		} finally {
			this.programmatic = false;
		}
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
		return this.page === 'runs' ? localize('automations.modal.sessionHistoryPage', "Session history") : this.page === 'templates' ? localize('automations.modal.templatesPage', "Templates") : this.categoryLabel(this.category);
	}

	/** Renders Session history or Templates while it shows. */
	private renderPage(id: string, page: HTMLElement): IDisposable {
		const store = new DisposableStore();
		if (id === 'runs') {
			// The page hides the search box, so focus falls back to its sidebar item when a session row goes away.
			const focusFallback = this.widget.getNavigationElement('runs') ?? this.widget.searchInputElement ?? this.domNode;
			this.runsHistory.value = this.scopedInstantiationService.createInstance(AutomationsModalHistory, page, focusFallback, this.openRunSession, this.rerun, this.historyRecovery);
			this.runsHistory.value.showAllAutomations();
			store.add(toDisposable(() => this.runsHistory.clear()));
		} else if (id === 'templates') {
			page.setAttribute('role', 'group');
			page.setAttribute('aria-label', localize('automations.modal.templates', "Templates"));
			const templateDisposables = store.add(new DisposableStore());
			store.add(autorun(reader => this.renderTemplates(page, this.readPluginTemplates(reader), templateDisposables)));
			store.add(toDisposable(() => {
				dom.clearNode(page);
				this.templateRows = [];
			}));
		}
		return store;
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

	private renderTemplates(page: HTMLElement, templates: readonly IAutomationTemplate[], templateDisposables: DisposableStore): void {
		templateDisposables.clear();
		dom.clearNode(page);
		this.templateRows = [];
		for (const template of templates) {
			const row = dom.append(page, dom.$<HTMLButtonElement>('button.automations-modal-template', { type: 'button' }));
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
			templateDisposables.add(this.hoverService.setupDelayedHover(row, { content: template.prompt }));
			templateDisposables.add(dom.addDisposableListener(row, dom.EventType.CLICK, () => void this.createFromTemplate(template)));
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
						return withAutomationDialogPersistenceTelemetry(telemetryService, 'create', () =>
							this.automationService.createAutomation(result.value, () => {
								if (this.configurationService.getValue<boolean>(CHAT_AUTOMATIONS_ENABLED_SETTING) !== true) {
									throw new Error(localize('automations.modal.disabledBeforeSave', "Automations were disabled before the change could be saved."));
								}
							}));
					}
					return undefined;
				},
			});
		} catch (error) {
			this.reportError(error);
		}
	}

	/** Reveals the automation a form just created, whether it arrived before or after the form closed. */
	private revealPendingCreation(): void {
		if (!this.pendingCreation || this.widget.hasForm) {
			return;
		}
		const created = this.allRows.find(row => row.automation.id === this.pendingCreation!.id);
		if (created) {
			this.pendingCreation = undefined;
			this.revealCreated(created.automation);
		} else if (Date.now() > this.pendingCreation.until) {
			this.pendingCreation = undefined;
		}
	}

	/** Shows the newly created automation in all automations, with its details open. */
	private revealCreated(automation: IAutomationDescriptor): void {
		const created = this.allRows.find(row => row.automation.id === automation.id);
		const filtered = !!created && !this.matchesStateFilter(created);
		if (this.page !== 'automations' || this.category !== 'all' || filtered || this.widget.searchValue) {
			this.programmatic = true;
			try {
				if (filtered) {
					this.widget.setSegment('all');
				}
				this.widget.searchValue = '';
				this.widget.selectNavigation('all');
			} finally {
				this.programmatic = false;
			}
		}
		this.keptRows.add(automation.id);
		this.widget.openDetails(automation.id);
		this.widget.revealRow(automation.id);
		// Switching pages can hide the focused element (a template row); keep focus with the new row.
		const active = dom.getActiveElement();
		if (!active || active === active.ownerDocument.body || dom.isHTMLElement(active) && !active.offsetParent) {
			this.table.domFocus();
		}
	}

	private get stateFilter(): AutomationStateFilter {
		return (this.widget.segmentId ?? 'enabled') as AutomationStateFilter;
	}

	private matchesStateFilter(row: AutomationRow): boolean {
		return this.stateFilter === 'all' || this.keptRows.has(row.automation.id) || (row.activity === 'active') === (this.stateFilter === 'enabled');
	}

	/** Counts the remotes the environments popover lists, so the button and the popover always agree. */
	private remoteCounts(): { readonly connected: number; readonly total: number } {
		const remotes = this.environments.filter(environment => environment.remote);
		return { connected: remotes.filter(environment => environment.state === 'connected').length, total: remotes.length };
	}

	private countAutomations(providerId: string): number {
		return this.allRows.filter(row => row.automation.target.providerId === providerId).length;
	}

	/** Every provider automations can run on: connected ones first in their own order, then the ones that aren't. */
	private getEnvironments(available: readonly IAutomationProviderDescriptor[], unavailable: readonly IAutomationProviderDescriptor[], remoteIds: ReadonlySet<string>): IAutomationEnvironment[] {
		const unavailableIds = new Set(unavailable.map(provider => provider.id));
		const environments: IAutomationEnvironment[] = [];
		for (const provider of [...available, ...unavailable]) {
			if (environments.some(environment => environment.id === provider.id)) {
				continue;
			}
			const remote = remoteIds.has(provider.id) || provider.id.startsWith('agenthost-');
			const cloud = !!this.automationService.getProviderConfiguration?.(provider.id);
			const label = cloud ? localize('automations.modal.cloud', "Cloud") : provider.label;
			if (!unavailableIds.has(provider.id)) {
				environments.push({ id: provider.id, label, remote, cloud, state: 'connected', count: this.countAutomations(provider.id) });
				continue;
			}
			const connecting = this.connectingEnvironments.has(provider.id) || provider.unavailableReasonCode === 'initializing';
			environments.push({
				id: provider.id, label, remote, cloud,
				state: connecting ? 'connecting' : provider.unavailableReasonCode === 'disconnected' ? 'disconnected' : 'unavailable',
				detail: connecting || provider.unavailableReasonCode === 'disconnected' ? undefined : this.shortProviderStatus(provider),
				count: 0,
			});
		}
		return environments.sort((first, second) => Number(first.state !== 'connected') - Number(second.state !== 'connected'));
	}

	/** Lists where automations run, connects the ones that aren't connected, and filters the table to one. */
	private showEnvironments(): void {
		if (this.renderEnvironmentsPopover) {
			this.contextViewService.hideContextView();
			return;
		}
		const anchor = this.remotesButton.element;
		const store = new DisposableStore();
		this.hoverService.hideHover(true);
		this.contextViewService.showContextView({
			getAnchor: () => anchor,
			render: container => {
				const content = dom.append(container, dom.$('.automations-modal-environments', { role: 'dialog', 'aria-label': localize('automations.modal.environments', "Environments") }));
				const dismiss = new DisposableStore();
				const isInside = (target: EventTarget | null) => dom.isHTMLElement(target) && (content.contains(target) || anchor.contains(target));
				dismiss.add(dom.addDisposableListener(dom.getWindow(anchor), dom.EventType.MOUSE_DOWN, event => {
					if (!isInside(event.target)) {
						this.contextViewService.hideContextView();
					}
				}, true));
				dismiss.add(dom.addDisposableListener(content, dom.EventType.FOCUS_OUT, event => {
					if (event.relatedTarget && !isInside(event.relatedTarget)) {
						this.contextViewService.hideContextView();
					}
				}));
				const render = this.renderEnvironmentsPopover = () => {
					const focused = dom.getActiveElement();
					const focusKey = dom.isHTMLElement(focused) && content.contains(focused) ? focused.dataset.environmentFocus : undefined;
					store.clear();
					store.add(dom.addDisposableListener(content, dom.EventType.KEY_DOWN, event => {
						if (event.key === 'Escape') {
							dom.EventHelper.stop(event, true);
							this.contextViewService.hideContextView();
							anchor.focus();
						}
					}));
					const focusTargets = this.renderEnvironments(content, store);
					const find = (key: string | undefined) => {
						const element = key ? focusTargets.get(key) : undefined;
						return element && !element.hasAttribute('disabled') && !element.classList.contains('disabled') ? element : undefined;
					};
					const target = find(focusKey) ?? find(focusKey?.replace(/^connect:/, 'select:')) ?? find(focusKey?.replace(/^select:/, 'connect:'))
						?? [...focusTargets.values()].find(element => !element.hasAttribute('disabled'));
					if (focusKey || !dom.isAncestorOfActiveElement(content)) {
						target?.focus();
					}
				};
				render();
				anchor.setAttribute('aria-expanded', 'true');
				return toDisposable(() => {
					store.dispose();
					dismiss.dispose();
				});
			},
			onHide: () => {
				this.renderEnvironmentsPopover = undefined;
				anchor.setAttribute('aria-expanded', 'false');
			},
		});
	}

	/** Renders the popover's rows and returns its controls by focus key, so a re-render can restore focus. */
	private renderEnvironments(content: HTMLElement, store: DisposableStore): Map<string, HTMLElement> {
		const focusTargets = new Map<string, HTMLElement>();
		dom.clearNode(content);
		const remotes = this.remoteCounts();
		const header = dom.append(content, dom.$('.automations-modal-environments-header'));
		dom.append(header, dom.$('span.automations-modal-environments-title')).textContent = localize('automations.modal.environments', "Environments");
		if (remotes.total) {
			dom.append(header, dom.$('span.automations-modal-environments-summary')).textContent = localize('automations.modal.remotesSummary', "{0} of {1} remotes connected", remotes.connected, remotes.total);
		}
		const list = dom.append(content, dom.$('.automations-modal-environments-list', { role: 'group' }));
		const select = (label: string | undefined) => {
			this.environmentFilter = label;
			this.keptRows.clear();
			this.contextViewService.hideContextView();
			this.renderRows();
			this.remotesButton.element.focus();
		};
		const addRow = (key: string, icon: ThemeIcon, label: string, description: string, selected: boolean, enabled: boolean, onSelect: () => void, state?: IAutomationEnvironment['state']) => {
			const row = dom.append(list, dom.$('.automations-modal-environment'));
			row.classList.toggle('selected', selected);
			if (state) {
				row.classList.add(state);
			}
			const button = dom.append(row, dom.$<HTMLButtonElement>('button.automations-modal-environment-select', { type: 'button' }));
			button.dataset.environmentFocus = `select:${key}`;
			focusTargets.set(`select:${key}`, button);
			button.disabled = !enabled;
			button.setAttribute('aria-pressed', String(selected));
			dom.append(button, renderIcon(selected ? Codicon.check : Codicon.blank)).classList.add('automations-modal-environment-check');
			dom.append(button, renderIcon(icon)).classList.add('automations-modal-environment-icon');
			dom.append(button, dom.$('span.automations-modal-environment-label')).textContent = label;
			dom.append(button, dom.$('span.automations-modal-environment-description')).textContent = description;
			button.setAttribute('aria-label', `${label}, ${description}`);
			store.add(dom.addDisposableListener(button, dom.EventType.CLICK, onSelect));
			return row;
		};
		const total = this.allRows.length;
		addRow('all', Codicon.layers, localize('automations.modal.allEnvironments', "All environments"),
			total === 1 ? localize('automations.modal.environmentOne', "1 automation") : localize('automations.modal.environmentMany', "{0} automations", total),
			!this.environmentFilter, true, () => select(undefined));
		for (const environment of this.environments) {
			const connected = environment.state === 'connected';
			const icon = environment.state === 'connecting' ? ThemeIcon.modify(Codicon.loading, 'spin')
				: environment.state === 'unavailable' ? Codicon.warning
					: environment.cloud ? Codicon.cloud : environment.remote ? Codicon.vm : Codicon.deviceDesktop;
			const description = environment.state === 'connecting' ? localize('automations.modal.environmentConnecting', "Connecting...")
				: environment.state === 'disconnected' ? localize('automations.modal.environmentDisconnected', "Not connected")
					: environment.state === 'unavailable' ? environment.detail ?? localize('automations.modal.environmentUnavailable', "Unavailable")
						: environment.count === 1 ? localize('automations.modal.environmentOne', "1 automation") : localize('automations.modal.environmentMany', "{0} automations", environment.count);
			const row = addRow(environment.id, icon, environment.label, description, this.environmentFilter === environment.label, connected, () => select(environment.label), environment.state);
			if (environment.state === 'disconnected') {
				const connect = store.add(new Button(row, { ...defaultButtonStyles, secondary: true }));
				connect.element.classList.add('automations-modal-environment-connect');
				connect.element.dataset.environmentFocus = `connect:${environment.id}`;
				focusTargets.set(`connect:${environment.id}`, connect.element);
				connect.label = localize('automations.modal.connect', "Connect");
				connect.element.setAttribute('aria-label', localize('automations.modal.connectTo', "Connect to {0}", environment.label));
				store.add(connect.onDidClick(() => void this.connectEnvironment(environment)));
			}
		}
		const footer = dom.append(content, dom.$('.automations-modal-environments-footer'));
		const manage = store.add(new Button(footer, { ...managementModalIconButtonStyles }));
		manage.element.classList.add('automations-modal-link');
		manage.element.dataset.environmentFocus = 'manage';
		focusTargets.set('manage', manage.element);
		manage.label = localize('automations.modal.manageRemotes', "Manage Remotes");
		store.add(manage.onDidClick(() => {
			this.contextViewService.hideContextView();
			void this.openRemotes();
		}));
		return focusTargets;
	}

	/** Connects a remote from the environments popover; its automations appear once it is connected. */
	private async connectEnvironment(environment: IAutomationEnvironment): Promise<void> {
		this.connectingEnvironments.add(environment.id);
		this.environments = this.environments.map(candidate => candidate.id === environment.id ? { ...candidate, state: 'connecting' } : candidate);
		this.renderEnvironmentsPopover?.();
		try {
			const found = CommandsRegistry.getCommand(CONNECT_REMOTE_COMMAND_ID)
				? await this.commandService.executeCommand<boolean>(CONNECT_REMOTE_COMMAND_ID, environment.id)
				: false;
			if (!found) {
				this.contextViewService.hideContextView();
				await this.openRemotes();
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				this.reportError(error);
			}
		} finally {
			this.connectingEnvironments.delete(environment.id);
			this.renderEnvironmentsPopover?.();
		}
	}

	/** The values a facet can filter by: the workspace or harness of every automation. */
	private facetValues(facet: 'workspace' | 'harness'): string[] {
		const values = new Set<string>();
		for (const row of this.allRows) {
			const value = row[facet];
			if (value) {
				values.add(value);
			}
		}
		return [...values];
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

	/** Shows each catalogue or connection problem as its own notice in the filter bar, with how to recover. */
	private renderTopbarStatus(): void {
		const items: IManagementModalNotice[] = [];
		const state = this.automationService.catalogueState.get();
		const refreshError = this.refreshError.get();
		const { managementEnabled, tunnels, unavailable, remoteUnavailable, cloudDisabled } = this.remoteStatus;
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
			// Refresh reaches GitHub for cloud automations, so its failure only matters when there are some.
			if (this.allRows.some(row => row.category === 'cloud')) {
				items.push({ severity: 'error', text: localize('automations.modal.status.refreshFailed', "Couldn't refresh automations"), details: localize('automations.modal.status.refreshFailedDetails', "{0}\nCheck your connection, then select Refresh to try again.", refreshError) });
			}
		} else if (state === 'error' && this.allRows.some(row => row.category === 'cloud')) {
			items.push({ severity: 'error', text: localize('automations.modal.status.error', "Some automations couldn't be loaded"), details: localize('automations.modal.status.errorDetails', "The automations catalogue could not be read completely. Select Refresh to try again.") });
		}
		// Disconnected and connecting remotes are part of the remote count instead of a warning.
		const problems = unavailable.filter(provider => provider.unavailableReasonCode !== 'disconnected' && provider.unavailableReasonCode !== 'initializing');
		if (problems.length) {
			items.push({
				severity: 'warning',
				text: problems.length === 1 ? this.shortProviderStatus(problems[0]) : localize('automations.modal.status.hosts', "{0} hosts are unavailable", problems.length),
				details: [...getUnavailableAutomationsReasons(problems), recover].join('\n'),
			});
		}
		const remotes = this.remoteCounts();
		const filtered = this.environmentFilter;
		this.remotesButton.element.hidden = !(managementEnabled && tunnels > 0 || this.environments.length > 1 || filtered);
		this.remotesButton.label = filtered
			? `$(${Codicon.vm.id}) ${filtered} $(${Codicon.chevronDown.id})`
			: remotes.total
				? `$(${Codicon.vm.id}) ${remotes.connected}/${remotes.total} $(${Codicon.chevronDown.id})`
				: `$(${Codicon.vm.id}) ${localize('automations.modal.allEnvironments', "All environments")} $(${Codicon.chevronDown.id})`;
		this.remotesButton.element.classList.toggle('active', !!filtered);
		this.remotesText = remotes.connected < remotes.total
			? localize('automations.modal.remotesCountDetails', "{0} of {1} remotes connected. Automations on a remote that isn't connected show here once you connect it.", remotes.connected, remotes.total)
			: remotes.total
				? localize('automations.modal.remotesAllConnected', "All {0} remotes are connected.", remotes.total)
				: localize('automations.modal.environmentsDetails', "Filter automations by where they run.");
		this.remotesButton.element.setAttribute('aria-label', filtered
			? localize('automations.modal.environmentFiltered', "Showing automations on {0}. {1}", filtered, this.remotesText)
			: localize('automations.modal.environmentsButton', "Environments. {0}", this.remotesText));
		if (cloudDisabled && this.category === 'cloud') {
			items.push({ severity: 'info', text: localize('automations.modal.status.cloudOff', "Cloud automations are turned off"), details: localize('automations.modal.status.cloudOffDetails', "Turn on the {0} setting to see and manage cloud automations.", CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING) });
		}
		const busy = this.refreshing.get();
		this.refreshButton.enabled = !busy;
		this.refreshButton.label = busy ? `$(${ThemeIcon.modify(Codicon.loading, 'spin').id})` : `$(${Codicon.refresh.id})`;
		this.refreshButton.element.setAttribute('aria-busy', String(busy));
		this.refreshButton.element.setAttribute('aria-label', busy ? localize('automations.modal.refreshing', "Refreshing Automations") : localize('automations.modal.refresh', "Refresh Automations"));
		this.widget.setNotices(items);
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
		} catch (error) {
			this.reportError(error);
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
			[AutomationModalRowHasLatestSessionContext.key, this.hasLatestSession(automation)],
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
		if (this.environmentFilter && this.allRows.length && !this.allRows.some(row => row.environment === this.environmentFilter)) {
			this.environmentFilter = undefined;
		}
		this.widget.setFacetValues('workspace', this.facetValues('workspace'));
		this.widget.setFacetValues('harness', this.facetValues('harness'));
		const workspace = this.widget.getFacet('workspace');
		const harness = this.widget.getFacet('harness');
		const query = this.widget.searchValue.trim().toLocaleLowerCase();
		const inCategory = this.allRows.filter(row => this.category === 'all' || row.category === this.category);
		this.rows = inCategory.filter(row => this.matchesStateFilter(row)
			&& (!workspace || row.workspace === workspace)
			&& (!this.environmentFilter || row.environment === this.environmentFilter)
			&& (!harness || row.harness === harness)
			&& [row.name, row.automation.prompt, row.schedule, row.target].some(value => value.toLocaleLowerCase().includes(query)));
		this.widget.setTitle(this.pageHeading(), this.pageDescription());
		this.widget.setRows(this.rows);
		for (const category of ['all', 'personal', 'cloud', 'repository'] as const) {
			const total = this.allRows.filter(row => category === 'all' || row.category === category).length;
			this.widget.updateNavigationItem(category, {
				count: String(total),
				ariaLabel: total === 1
					? localize('automations.modal.categoryOne', "{0}, 1 automation", this.categoryLabel(category))
					: localize('automations.modal.categoryMany', "{0}, {1} automations", this.categoryLabel(category), total),
			});
		}
		const enabledCount = inCategory.filter(row => row.activity === 'active').length;
		this.widget.setSegmentCounts({ enabled: enabledCount, disabled: inCategory.length - enabledCount, all: inCategory.length });
		const state = this.automationService.catalogueState.get();
		// The filter bar announces loading and catalogue problems; this adds the count once there is one.
		this.widget.setCollectionStatus(state === 'loading' ? '' : localize('automations.modal.count', "{0} automations found", this.widget.visibleRows.length));
		this.renderTopbarStatus();
	}

	/** Whether Last run can open something for this automation: its latest session, or a cloud run on GitHub. */
	private hasLatestSession(automation: IAutomationDescriptor): boolean {
		const run = this.latestRuns.get(automation.id);
		return !!run?.sessionResource || !!run?.externalResource;
	}

	/** Opens the latest run's session in one click, or a cloud run's page on GitHub when it has no session here. */
	private async openLatestSession(automation: IAutomationDescriptor): Promise<void> {
		const run = this.latestRuns.get(automation.id);
		try {
			if (run?.sessionResource) {
				await this.openRunSession(run.sessionResource);
			} else if (run?.externalResource) {
				const openerService = this.scopedInstantiationService.invokeFunction(accessor => accessor.get(IOpenerService));
				await openerService.open(run.externalResource, { openExternal: true, allowCommands: false });
			}
		} catch (error) {
			this.reportError(error);
		}
	}

	getViewState(): IAutomationsModalViewState {
		return { modal: this.widget.getViewState(), environment: this.environmentFilter };
	}

	/** Returns to where the modal was when it last closed: the page, filters, sort, search and open details. */
	restoreViewState(state: IAutomationsModalViewState): void {
		const navigation = state.modal.navigation;
		this.environmentFilter = state.environment;
		this.restoreSelectionId = navigation !== 'runs' && navigation !== 'templates' ? state.modal.selectedId : undefined;
		this.programmatic = true;
		try {
			this.widget.restoreViewState(state.modal);
		} finally {
			this.programmatic = false;
		}
		this.restoreSelection(this.automationService.catalogueState.get() === 'ready');
	}

	private restoreSelection(catalogueReady: boolean): void {
		const id = this.restoreSelectionId;
		if (!id || this.page !== 'automations') {
			return;
		}
		const row = this.allRows.find(candidate => candidate.automation.id === id);
		if (!row) {
			if (catalogueReady) {
				this.restoreSelectionId = undefined;
			}
			return;
		}
		this.restoreSelectionId = undefined;
		this.keptRows.add(id);
		this.widget.openDetails(id);
		this.renderRows();
		this.widget.revealRow(id);
	}

	/** The automation form the panel shows, asked before another form replaces it. */
	private inlineForm: IAutomationDialogInlineForm | undefined;

	private openForm(title: string, form: IAutomationDialogInlineForm): IAutomationDialogInlineSlot | 'busy' | undefined {
		// A form committing a save stays, so its result or failure remains visible.
		if (this.inlineForm && !this.inlineForm.tryClose()) {
			return 'busy';
		}
		const slot = this.widget.openForm(title, {
			// The form closes as it answers, so no save starts committing before the widget cancels it.
			canClose: async () => form.tryClose(),
			didClose: saved => {
				if (this.inlineForm === form) {
					this.inlineForm = undefined;
				}
				// A create reveals the automation it added; an edit leaves the page as it is.
				if (saved && form.created) {
					this.pendingCreation = { id: form.created.id, until: Date.now() + 15_000 };
				}
				this.revealPendingCreation();
			},
			restoreFocus: (saved, opener) => {
				// Whatever opened the form gets focus back, or a template when a create from Templates replaced it.
				if (dom.isHTMLElement(opener) && opener.isConnected && this.domNode.contains(opener) && !saved) {
					return false;
				}
				if (this.page === 'templates' && this.templateRows.length) {
					this.templateRows[0].focus();
					return true;
				}
				return false;
			},
		});
		if (slot) {
			this.inlineForm = form;
		}
		return slot;
	}

	private clearDetail(): void {
		this.history.clear();
		this.detailRender.clear();
		// Reopening an automation starts with its prompt collapsed; hiding it under a filter keeps the prompt as it was.
		if (!this.widget.selectedId) {
			this.detailsFor = undefined;
		}
	}

	/** Whether a long prompt overflows its clamped lines depends on the panel's width. */
	private detailResized(): void {
		this.history.value?.layout();
		const id = this.widget.selectedId;
		// The history exists only while details show, rather than a form on its own.
		const automation = this.history.value && id && this.expandedPrompt !== id ? this.automationService.getAutomation(id) : undefined;
		if (automation) {
			this.renderPrompt(automation);
		}
	}

	private renderDetail(row: AutomationRow): void {
		const automation = row.automation;
		if (this.detailsFor !== automation.id) {
			this.detailsFor = automation.id;
			this.expandedPrompt = undefined;
		}
		this.detailRender.clear();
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
		this.widget.trackDetailsFocus('run', run.element);
		run.label = `$(${Codicon.play.id}) ${localize('automations.modal.runNow', "Run now")}`;
		run.enabled = this.canRun(automation);
		this.detailRender.add(run.onDidClick(() => void this.runAutomation(automation)));
		const edit = this.detailRender.add(new Button(this.detailActions, { ...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: localize('automations.modal.editNamed', "Edit {0}", row.name) }));
		this.widget.trackDetailsFocus('edit', edit.element);
		edit.label = `$(${Codicon.edit.id}) ${localize('automations.modal.edit', "Edit")}`;
		edit.enabled = row.canUpdate;
		this.detailRender.add(edit.onDidClick(() => void this.execute(AutomationCommands.edit.id, automation)));
		const more = this.detailRender.add(new Button(this.detailActions, { ...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: localize('automations.modal.moreActions', "More actions for {0}", row.name) }));
		more.element.classList.add('management-modal-icon-button');
		this.widget.trackDetailsFocus('more', more.element);
		more.label = `$(${Codicon.ellipsis.id})`;
		this.detailRender.add(this.hoverService.setupDelayedHover(more.element, { content: localize('automations.modal.more', "More actions") }));
		this.detailRender.add(more.onDidClick(() => this.showRowMenu(automation, more.element, () => more.focus(), true)));

		const latest = this.latestRuns.get(automation.id);
		const finished = this.latestFinishedRuns.get(automation.id);
		this.renderStatus(row, latest);
		this.detailRender.add(autorun(reader => this.renderResults(finished, reader)));
		this.renderFacts(row);
		// The header and Next run already say a one-time automation ran; the note explains the other locks.
		const note = automation.readOnlyReason ?? (row.locked && row.activity !== 'completed' ? row.enablementReason : undefined);
		if (note) {
			dom.append(this.detailFacts, dom.$('p.automations-modal-detail-note')).textContent = note;
		}
		if (!this.history.value) {
			this.history.value = this.scopedInstantiationService.createInstance(AutomationsModalHistory, this.historyHost, this.widget.searchInputElement ?? this.domNode, this.openRunSession, this.rerun, undefined);
		}
		this.history.value.setAutomation(automation.id);
	}

	/**
	 * Shows the prompt, clamped to a few lines with Show more at the end of the last visible line, and
	 * Show less inline after the full text.
	 */
	private renderPrompt(automation: IAutomationDescriptor): void {
		const hadFocus = dom.isAncestorOfActiveElement(this.detailPrompt);
		this.promptRender.clear();
		dom.clearNode(this.detailPrompt);
		const prompt = dom.append(this.detailPrompt, dom.$('p.automations-modal-prompt-text', { id: 'automations-modal-detail-prompt-text' }));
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
		this.widget.trackDetailsFocus('prompt', toggle);
		this.promptRender.add(dom.addDisposableListener(toggle, dom.EventType.CLICK, () => {
			this.expandedPrompt = expanded ? undefined : automation.id;
			this.widget.refreshDetails();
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
				this.widget.untrackDetailsFocus('prompt');
			}
		}
		if (hadFocus && toggle.isConnected) {
			toggle.focus();
		}
	}

	private appendSectionHead(section: HTMLElement, title: string): void {
		const head = dom.append(section, dom.$('.automations-modal-section-head'));
		dom.append(head, dom.$('h3.automations-modal-section-title')).textContent = title;
	}

	private renderStatus(row: AutomationRow, run: IAutomationRun | undefined): void {
		dom.clearNode(this.detailStatus);
		this.appendSectionHead(this.detailStatus, localize('automations.modal.latestRun', "Latest run"));
		const state = row.runState ?? 'unknown';
		const presentation = getAutomationRunStatePresentation(state);
		const line = dom.append(this.detailStatus, dom.$<HTMLButtonElement>('button.automations-modal-status-row', { type: 'button' }));
		this.widget.trackDetailsFocus('status', line);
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
			: run?.errorMessage ?? run?.statusDescription;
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

	private renderResults(run: IAutomationRun | undefined, reader: IReader): void {
		const focusKey = this.widget.getDetailsFocusKey();
		this.renderResultItems(run, reader);
		this.widget.restoreDetailsFocus(focusKey);
	}

	private renderResultItems(run: IAutomationRun | undefined, reader: IReader): void {
		dom.clearNode(this.detailResults);
		const resource = run?.sessionResource;
		const session = resource ? this.sessionsManagementService.getSession(resource) : undefined;
		if (!resource || !session) {
			// Results come from the run's session; until it's available, the section stays out of the way.
			this.detailResults.hidden = true;
			return;
		}
		const links: IResultLink[] = [];
		const openSession = () => this.openRunSession(resource);
		// Results open beside the run's session.
		const openBeside = async (open: () => Promise<unknown>) => {
			await openSession();
			await open();
		};
		const openWeb = (url: URI) => openBeside(() => this.commandService.executeCommand(BrowserViewCommandId.Open, { url: url.toString(true), openToSide: true }));
		for (const artifact of session.artifacts?.read(reader) ?? []) {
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
		const changes = session.changesSummary?.read(reader);
		if (changes?.files) {
			links.push({
				icon: Codicon.diffMultiple,
				label: changes.files === 1 ? localize('automations.modal.filesOne', "1 file changed") : localize('automations.modal.filesMany', "{0} files changed", changes.files),
				description: `+${changes.additions} \u2212${changes.deletions}`,
				open: openSession,
			});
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
			this.widget.trackDetailsFocus(`result:${link.label}`, item);
			dom.append(item, renderIcon(link.icon)).setAttribute('aria-hidden', 'true');
			dom.append(item, dom.$('span.automations-modal-result-label')).textContent = link.label;
			dom.append(item, dom.$('span.automations-modal-result-description')).textContent = link.description;
			if (!link.web) {
				dom.append(item, renderIcon(Codicon.chevronRight)).classList.add('automations-modal-row-chevron');
			}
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
			[localize('automations.modal.factWorkspace', "Workspace"), row.workspace],
			[localize('automations.modal.factHarness', "Harness"), row.harness],
			[localize('automations.modal.factNextRun', "Next run"), nextRun],
			[row.activity === 'ended' ? localize('automations.modal.factEndedOn', "Ended") : localize('automations.modal.factEnds', "Turns off"), endDate ? new Date(endDate).toLocaleDateString() : undefined],
			[localize('automations.modal.factCreated', "Created"), automation.createdAt ? new Date(automation.createdAt).toLocaleDateString() : undefined],
		];
		for (const [index, [label, value]] of facts.entries()) {
			if (value) {
				dom.append(list, dom.$('dt.automations-modal-fact-label')).textContent = label;
				const description = dom.append(list, dom.$('dd.automations-modal-fact-value'));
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
		const [heading, description] = [this.pageHeading(), this.pageDescription()];
		if (this.page === 'runs') {
			return [heading, description, this.runsHistory.value?.getAccessibilityContent()].filter(Boolean).join('\n');
		}
		if (this.page === 'templates') {
			return [heading, description, ...this.templateRows.map(row => row.getAttribute('aria-label'))].filter(Boolean).join('\n');
		}
		const selected = this.widget.visibleRows.find(row => row.automation.id === this.widget.selectedId);
		return [...this.widget.getCollectionAccessibilityContent(),
		...(selected ? [selected.automation.prompt, selected.scheduleDetails, selected.automation.readOnlyReason] : []),
		this.history.value?.getAccessibilityContent()].filter(Boolean).join('\n');
	}

	focus(): void {
		// Session history and Templates have no search, so their item in the sidebar takes focus.
		this.widget.focus();
	}

	layout(): void {
		this.widget.layout();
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
