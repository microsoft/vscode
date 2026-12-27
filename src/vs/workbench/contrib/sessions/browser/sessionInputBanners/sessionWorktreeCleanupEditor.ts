/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { BaseActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownActionViewItem.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ProgressBar } from '../../../../../base/browser/ui/progressbar/progressbar.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { ITableColumn, ITableRenderer } from '../../../../../base/browser/ui/table/table.js';
import { Checkbox, TriStateCheckbox } from '../../../../../base/browser/ui/toggle/toggle.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Action, IAction, toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { fromNow } from '../../../../../base/common/date.js';
import { getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { basename, extUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ByteSize } from '../../../../../platform/files/common/files.js';
import { WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { RawWorkbenchListFocusContextKey, WorkbenchTable } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultProgressBarStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { localize } from '../../../../../nls.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../../common/editor.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { ISession, SESSION_WORKSPACE_GROUP_REMOTE, SessionStatus } from '../../../../services/sessions/common/session.js';
import { ChatConfiguration } from '../../../chat/common/constants.js';
import { SessionWorktreeCleanupEditorFocusedContext } from '../../common/contextkeys.js';
import { ISessionsService } from '../sessionsService.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { AGENT_SESSIONS_STORAGE_CLEANUP_SUGGESTION_SETTING, CLEANUP_THRESHOLD_BYTES, CLEANUP_THRESHOLD_WORKTREES, getWorktreeCleanupDiskUsage, getWorktreeCleanupEnvironment, getWorktreeCleanupId, getWorktreeCleanupLastActivity, getWorktreeCleanupSessions, getWorktreeCleanupTitle, ISessionWorktree, ISessionWorktreeCleanupCandidate, ISessionWorktreeCleanupService, ISessionWorktreeMeasurementProgress, isWorktreeCleanupBranchSupported, SessionWorktreeCleanupProgress, SessionWorktreeCleanupState } from './sessionWorktreeCleanupService.js';
import { SessionWorktreeCleanupEditorInput } from './sessionWorktreeCleanupEditorInput.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import './media/sessionWorktreeCleanupEditor.css';

const MINIMUM_AGE_OPTIONS = [0, 1, 3, 7, 15, 30, 60, 90];
const WORKTREE_ROW_HEIGHT = 60;
const WORKTREE_HEADER_HEIGHT = 36;
const WORKTREE_TABLE_MIN_WIDTH = 900;

type WorktreeColumn = 'selection' | 'title' | 'workspace' | 'machine' | 'lastUsed' | 'storage' | 'status';

function getWorktreeStatusOrder(worktree: ISessionWorktree): number {
	if (worktree.worktreeExists === false) {
		return 3;
	}
	if (worktree.session && (worktree.session.isArchived.get() || worktree.cleanupState === 'archived')) {
		return 0;
	}
	return worktree.unlinkedWorktree ? 1 : 2;
}

function getWorktreeSessionLabel(worktree: ISessionWorktree): string {
	if (worktree.sessions && worktree.sessions.length > 1) {
		return localize('sessionWorktreeCleanup.sharedSessions', "{0} sessions", worktree.sessions.length);
	}
	return worktree.session
		? worktree.session.isArchived.get() || worktree.cleanupState === 'archived'
			? localize('sessionWorktreeCleanup.sessionMarkedAsDone', "Session marked as done")
			: localize('sessionWorktreeCleanup.hasSession', "Has session")
		: localize('sessionWorktreeCleanup.noMatchingSession', "No matching session");
}

function getWorktreePath(worktree: ISessionWorktree, labelService: ILabelService): string {
	return worktree.unlinkedWorktree ? labelService.getUriLabel(URI.parse(worktree.unlinkedWorktree.worktree))
		: [...new Set(getWorktreeCleanupSessions(worktree).flatMap(session => session.workspace.get()?.folders.flatMap(folder => folder.gitRepository?.workTreeUri ? [labelService.getUriLabel(folder.gitRepository.workTreeUri)] : []) ?? []))].join(', ')
		|| localize('sessionWorktreeCleanup.pathUnavailable', "Checkout path unavailable");
}

function getPartialStorageLabel(worktrees: readonly ISessionWorktreeCleanupCandidate[]): string | undefined {
	const unmeasured = worktrees.filter(worktree => worktree.sizeBytes === undefined || worktree.session?.isArchived.get());
	if (unmeasured.length === 0 || unmeasured.length === worktrees.length) {
		return undefined;
	}
	const bytes = worktrees.reduce((total, worktree) => total + (worktree.session?.isArchived.get() ? 0 : worktree.sizeBytes ?? 0), 0);
	const count = unmeasured.reduce((total, worktree) => total + worktree.worktreeCount, 0);
	return localize('sessionWorktreeCleanup.partialStorage', "{0} known, {1} unmeasured", ByteSize.formatSize(bytes), count);
}

function getWorktreeWorkspace(worktree: ISessionWorktree): { uri: URI; label: string; description?: string } | undefined {
	if (worktree.session) {
		return worktree.session.workspace.get();
	}
	const uri = URI.parse(worktree.unlinkedWorktree.repository);
	return { uri, label: basename(uri) };
}

function getWorktreeWorkspaceDisplayLabel(worktree: ISessionWorktree): string | undefined {
	const workspace = worktree.session?.workspace.get();
	const folderName = workspace?.folders[0]?.name;
	if (workspace?.group === SESSION_WORKSPACE_GROUP_REMOTE && folderName && workspace.label.startsWith(`${folderName} [`) && workspace.label.endsWith(']')) {
		return folderName;
	}
	return getWorktreeWorkspace(worktree)?.label;
}

interface IWorktreeCellTemplate {
	readonly container: HTMLElement;
	readonly disposables: DisposableStore;
	readonly render: (worktree: ISessionWorktree) => void;
	readonly focusTarget: HTMLElement | undefined;
	worktree: ISessionWorktree | undefined;
	signature: string;
}

interface ICleanupBatchEntry {
	readonly candidate: ISessionWorktreeCleanupCandidate;
	state: 'queued' | 'pending' | 'removed' | 'failed' | 'attention';
	schedulingError?: string;
}

export class SessionWorktreeCleanupEditor extends EditorPane {

	static readonly ID = 'sessions.editor.sessionWorktreeCleanup';

	private readonly editorDisposables = this._register(new DisposableStore());
	private readonly loadDisposables = this._register(new DisposableStore());
	private readonly stateDisposables = this._register(new DisposableStore());
	private readonly renderedCells = new Map<string, Map<WorktreeColumn, IWorktreeCellTemplate>>();
	private displayWorktreesById = new Map<string, ISessionWorktree>();
	private mainWorktreeTable: WorkbenchTable<string> | undefined;
	private sortOrder: 'size' | 'oldest' | 'recent' | 'status' = 'oldest';
	private readonly tableDimensions = new WeakMap<WorkbenchTable<string>, dom.Dimension>();
	private readonly tableFocusElements = new WeakMap<WorkbenchTable<string>, HTMLElement>();
	private readonly tableScrollables = new Map<WorkbenchTable<string>, DomScrollableElement>();
	private readonly controlsScrollables: { element: HTMLElement; scrollable: DomScrollableElement }[] = [];
	private readonly cellHoverOptions = { groupId: generateUuid() };
	private selectAllCheckbox: TriStateCheckbox | undefined;
	private controlsToolbar: WorkbenchToolBar | undefined;
	private controls: HTMLElement | undefined;
	private hasWorkspaceFilter = false;
	private workspaceOptions: { key: string; label: string }[] = [];
	private machineOptions: { key: string; label: string }[] = [];
	private selectedMachine = '';
	private readonly machineFilterAction = this._register(new Action('worktreeCleanup.machine', localize('sessionWorktreeCleanup.filterByMachine', "Filter by Machine"), `${ThemeIcon.asClassName(Codicon.remote)} session-worktree-cleanup-machine`));
	private readonly refreshAction = this._register(new Action('worktreeCleanup.refresh', localize('sessionWorktreeCleanup.refresh', "Refresh Worktrees"), ThemeIcon.asClassName(Codicon.refresh), true, async () => {
		this.cleanupBatch.clear();
		this.restoreCleanupOperations();
		this.pinnedDisplayOrder = undefined;
		await this.load(true, true);
	}));
	private readonly ageFilterAction = this._register(new Action('worktreeCleanup.age', localize('sessionWorktreeCleanup.filterByAge', "Filter by Inactivity"), `${ThemeIcon.asClassName(Codicon.filter)} session-worktree-cleanup-age`));
	private readonly workspaceFilterAction = this._register(new Action('worktreeCleanup.workspace', localize('sessionWorktreeCleanup.filterByWorkspace', "Filter by Workspace"), `${ThemeIcon.asClassName(Codicon.folder)} session-worktree-cleanup-workspace`));
	private readonly sortAction = this._register(new Action('worktreeCleanup.sort', localize('sessionWorktreeCleanup.sort', "Sort Worktrees"), `${ThemeIcon.asClassName(Codicon.sortPrecedence)} session-worktree-cleanup-sort`));
	private container: HTMLElement | undefined;
	private list: HTMLElement | undefined;
	private summary: HTMLElement | undefined;
	private summaryMessage: HTMLElement | undefined;
	private summaryRow: HTMLElement | undefined;
	private measurementProgress: HTMLElement | undefined;
	private measurementProgressBar: ProgressBar | undefined;
	private emptyState: HTMLElement | undefined;
	private emptyStateMessage: HTMLElement | undefined;
	private cleanupButton: Button | undefined;
	private batchSummaryRow: HTMLElement | undefined;
	private batchSummary: HTMLElement | undefined;
	private readonly cleanupBatch = new Map<string, ICleanupBatchEntry>();
	private readonly restoredCleanupIds = new Set<string>();
	private observedCleanupIds = new Set<string>();
	private refreshRestoredCleanup = false;
	private isSchedulingCleanup = false;
	private cleanupGeneration = 0;
	private selectedWorkspace = '';
	private layoutDimension: dom.Dimension | undefined;
	private minimumAgeDays = 0;
	private worktrees: readonly ISessionWorktree[] = [];
	private selectedSessionIds = new Set<string>();
	private readonly explicitSelections = new Map<string, boolean>();
	private readonly cleaningSessionIds = new Map<string, number>();
	private displayedSessionIds: readonly string[] = [];
	private pinnedDisplayOrder: ReadonlyMap<string, number> | undefined;
	private renderVersion = 0;
	private loadToken = CancellationToken.None;
	private updateMeasuredWorktrees: ((worktrees: readonly ISessionWorktree[]) => void) | undefined;
	private pendingCleanupDelay = 2_000;
	private readonly pendingCleanupScheduler = this._register(new RunOnceScheduler(() => void this.refreshPendingCleanup(), 2_000));
	private readonly cleanupRenderScheduler = this._register(new RunOnceScheduler(() => {
		if (this.refreshRestoredCleanup) {
			this.refreshRestoredCleanup = false;
			void this.load(false, true);
		} else {
			this.renderRows();
		}
	}, 100));
	private automaticCleanupInput: Checkbox | undefined;
	private readonly inventoryRefreshScheduler = this._register(new RunOnceScheduler(() => {
		if (this.input && !this.isSchedulingCleanup) {
			void this.load(false, true);
		}
	}, 500));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@ISessionWorktreeCleanupService private readonly cleanupService: ISessionWorktreeCleanupService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IHoverService private readonly hoverService: IHoverService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILabelService private readonly labelService: ILabelService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ISessionsProvidersService private readonly sessionsProvidersService: ISessionsProvidersService,
	) {
		super(SessionWorktreeCleanupEditor.ID, group, telemetryService, themeService, storageService);
		this._register(sessionsManagementService.onDidChangeSession(() => {
			if (this.input) {
				this.inventoryRefreshScheduler.schedule();
			}
		}));
		this._register(toDisposable(() => {
			this.renderedCells.clear();
			this.tableScrollables.clear();
		}));
		if (this.cleanupService.cleanupOperations && this.cleanupService.isSchedulingCleanup) {
			this._register(autorun(reader => {
				const operations = this.cleanupService.cleanupOperations.read(reader);
				const scheduling = this.cleanupService.isSchedulingCleanup.read(reader);
				const operationIds = new Set(operations.map(operation => getWorktreeCleanupId(operation.candidate)));
				if (!this.input) {
					this.observedCleanupIds = operationIds;
					return;
				}
				for (const id of this.observedCleanupIds) {
					const entry = this.cleanupBatch.get(id);
					if (!operationIds.has(id) && entry && getWorktreeCleanupSessions(entry.candidate).some(session => !session.isArchived.read(undefined))) {
						this.cleanupBatch.delete(id);
						this.restoredCleanupIds.delete(id);
						this.cleaningSessionIds.delete(id);
						this.refreshRestoredCleanup = true;
					}
				}
				this.observedCleanupIds = operationIds;
				for (const operation of operations) {
					const id = getWorktreeCleanupId(operation.candidate);
					if (this.cleanupBatch.get(id)?.state !== 'removed') {
						this.cleanupBatch.set(id, { candidate: operation.candidate, state: operation.state, schedulingError: operation.message });
					}
				}
				if (this.isSchedulingCleanup && !scheduling && this.restoredCleanupIds.size > 0) {
					this.refreshRestoredCleanup = true;
				}
				this.isSchedulingCleanup = scheduling;
				if (!this.cleanupRenderScheduler.isScheduled()) {
					this.cleanupRenderScheduler.schedule();
				}
			}));
		}
	}

	protected override createEditor(parent: HTMLElement): void {
		this.container = dom.$('.session-worktree-cleanup-editor');
		this.container.tabIndex = -1;
		const focusedContext = SessionWorktreeCleanupEditorFocusedContext.bindTo(this.contextKeyService);
		const focusTracker = this.editorDisposables.add(dom.trackFocus(this.container));
		this.editorDisposables.add(focusTracker.onDidFocus(() => focusedContext.set(true)));
		this.editorDisposables.add(focusTracker.onDidBlur(() => focusedContext.set(false)));
		this.editorDisposables.add(toDisposable(() => focusedContext.reset()));
		parent.appendChild(this.container);
		const content = dom.append(this.container, dom.$('.session-worktree-cleanup-content'));
		this.renderAutomaticCleanup(this.createControlsScrollable(content));
		const controlsContent = this.createControlsScrollable(content);

		this.measurementProgress = dom.append(this.container, dom.$('.session-worktree-cleanup-measurement-progress'));
		this.measurementProgressBar = this.editorDisposables.add(new ProgressBar(this.measurementProgress, {
			...defaultProgressBarStyles,
			ariaLabel: localize('sessionWorktreeCleanup.measuringStorage', "Measuring worktree storage"),
		}));
		dom.hide(this.measurementProgress);
		const summaryRow = this.summaryRow = dom.append(controlsContent, dom.$('.session-worktree-cleanup-summary-row'));
		this.summary = dom.append(summaryRow, dom.$('.session-worktree-cleanup-summary'));
		this.summaryMessage = dom.append(this.summary, dom.$('span', { role: 'status', 'aria-live': 'polite' }));
		this.controls = dom.append(summaryRow, dom.$('.session-worktree-cleanup-controls'));
		this.controlsToolbar = this.editorDisposables.add(this.instantiationService.createInstance(WorkbenchToolBar, this.controls, {
			ariaLabel: localize('sessionWorktreeCleanup.controlsLabel', "Worktree Filters and Sorting"),
			focusOnlyEnabledItems: true,
			actionViewItemProvider: (action, options) => action === this.refreshAction ? undefined : new DropdownMenuActionViewItem(action, {
				getActions: () => action === this.ageFilterAction ? this.getAgeActions() : action === this.workspaceFilterAction ? this.getWorkspaceActions() : action === this.machineFilterAction ? this.getMachineActions() : this.getSortActions(),
			}, this.contextMenuService, { ...options, classNames: action.class }),
		}));
		this.controlsToolbar.setActions([this.ageFilterAction, this.machineFilterAction, this.sortAction, this.refreshAction]);
		this.renderWorkspaceOptions();
		this.cleanupButton = this.editorDisposables.add(new Button(summaryRow, defaultButtonStyles));
		this.cleanupButton.label = localize('sessionWorktreeCleanup.cleanupButton', "Clean Up Worktrees");
		this.cleanupButton.element.classList.add('session-worktree-cleanup-action');
		this.setCleanupButtonEnabled(false);
		this.editorDisposables.add(this.cleanupButton.onDidClick(() => void this.cleanupSelected()));

		this.batchSummaryRow = dom.append(controlsContent, dom.$('.session-worktree-cleanup-summary-row.session-worktree-cleanup-batch.hidden'));
		this.batchSummary = dom.append(this.batchSummaryRow, dom.$('span.session-worktree-cleanup-summary', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' }));
		dom.append(this.batchSummaryRow, dom.$('span', undefined, localize('sessionWorktreeCleanup.schedulingExplanation', "Scheduled cleanup runs in the background. Changes are saved before removal. Worktrees still in use wait until they are no longer needed.")));

		const selectAll = this.selectAllCheckbox = this.editorDisposables.add(new TriStateCheckbox(
			localize('sessionWorktreeCleanup.selectAll', "Select all worktrees that can be cleaned up"),
			false,
			defaultCheckboxStyles,
		));
		this.editorDisposables.add(selectAll.onChange(() => {
			const selectable = this.getVisibleWorktrees().filter(worktree => this.isManuallySelectable(worktree));
			const checked = selectAll.checked === true;
			for (const worktree of selectable) {
				this.explicitSelections.set(getWorktreeCleanupId(worktree), checked);
			}
			this.selectedSessionIds = checked ? new Set(selectable.map(worktree => getWorktreeCleanupId(worktree))) : new Set();
			this.renderRows();
		}));
		this.list = dom.append(content, dom.$('.session-worktree-cleanup-list'));
		this.mainWorktreeTable = this.createWorktreeTable(this.list, localize('sessionWorktreeCleanup.tableLabel', "Agent session worktrees"), selectAll);
		this.emptyState = dom.append(content, dom.$('.session-worktree-cleanup-empty', { role: 'status' }));
		const emptyStateIcon = dom.append(this.emptyState, renderIcon(Codicon.info));
		emptyStateIcon.setAttribute('aria-hidden', 'true');
		this.emptyStateMessage = dom.append(this.emptyState, dom.$('span'));
		this.emptyState.classList.add('hidden');
	}

	private createControlsScrollable(content: HTMLElement): HTMLElement {
		const element = dom.$('.session-worktree-cleanup-controls-content');
		const scrollable = this.editorDisposables.add(new DomScrollableElement(element, {
			horizontal: ScrollbarVisibility.Hidden,
			vertical: ScrollbarVisibility.Auto,
			alwaysConsumeMouseWheel: false,
		}));
		content.appendChild(scrollable.getDomNode());
		this.editorDisposables.add(dom.addDisposableListener(element, dom.EventType.SCROLL, () => scrollable.scanDomNode()));
		this.controlsScrollables.push({ element, scrollable });
		return element;
	}

	override async setInput(input: SessionWorktreeCleanupEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.explicitSelections.clear();
		this.selectedSessionIds.clear();
		this.restoreCleanupOperations();
		void this.load(true);
	}

	override focus(): void {
		super.focus();
		this.container?.focus();
	}

	focusAutomaticCleanup(): void {
		this.automaticCleanupInput?.domNode.closest('details')?.setAttribute('open', '');
		this.automaticCleanupInput?.focus();
		this.updateScrollDimensions();
	}

	showAllWorktrees(): void {
		this.minimumAgeDays = 0;
		this.updateFilterLabels();
		void this.load();
	}

	private getAgeActions(): IAction[] {
		return MINIMUM_AGE_OPTIONS.map(days => toAction({
			id: `age.${days}`,
			label: this.getAgeLabel(days),
			checked: days === this.minimumAgeDays,
			run: () => {
				this.minimumAgeDays = days;
				this.updateFilterLabels();
				void this.load();
			},
		}));
	}

	private getAgeLabel(days: number): string {
		return days === 0 ? localize('sessionWorktreeCleanup.anyTime', "Any Time")
			: days === 1 ? localize('sessionWorktreeCleanup.untouchedOneDay', "Untouched for 1 Day")
				: localize('sessionWorktreeCleanup.untouchedDays', "Untouched for {0} Days", days);
	}

	private getWorkspaceActions(): IAction[] {
		return [{ key: '', label: localize('sessionWorktreeCleanup.allWorkspaces', "All Workspaces") }, ...this.workspaceOptions].map(({ key, label }) => toAction({
			id: 'worktreeCleanup.filterWorkspace',
			label,
			checked: key === this.selectedWorkspace,
			run: () => {
				this.selectedWorkspace = key;
				this.selectedSessionIds.clear();
				this.renderRows();
			},
		}));
	}

	private getSortActions(): IAction[] {
		return [
			{ order: 'size', label: localize('sessionWorktreeCleanup.largestFirst', "Size (Largest First)") },
			{ order: 'oldest', label: localize('sessionWorktreeCleanup.oldestFirst', "Session Recency (Oldest First)") },
			{ order: 'recent', label: localize('sessionWorktreeCleanup.recentFirst', "Session Recency (Newest First)") },
			{ order: 'status', label: localize('sessionWorktreeCleanup.sortByStatus', "Status") },
		].map(({ order, label }) => toAction({
			id: `sort.${order}`,
			label,
			checked: order === this.sortOrder,
			run: () => {
				this.sortOrder = order === 'status' ? 'status' : order === 'recent' ? 'recent' : order === 'oldest' ? 'oldest' : 'size';
				this.pinnedDisplayOrder = undefined;
				this.updateFilterLabels();
				this.renderRows();
			},
		}));
	}

	private getMachineActions(): IAction[] {
		return [{ key: '', label: localize('sessionWorktreeCleanup.allMachines', "All Machines") }, ...this.machineOptions].map(({ key, label }) => toAction({
			id: 'worktreeCleanup.filterMachine',
			label,
			checked: key === this.selectedMachine,
			run: () => {
				this.selectedMachine = key;
				this.selectedSessionIds.clear();
				this.explicitSelections.clear();
				this.renderRows();
			},
		}));
	}

	private updateFilterLabels(): void {
		this.ageFilterAction.label = localize('sessionWorktreeCleanup.ageFilterLabel', "Filter by Inactivity: {0}", this.getAgeLabel(this.minimumAgeDays));
		this.workspaceFilterAction.label = localize('sessionWorktreeCleanup.workspaceFilterLabel', "Filter by Workspace: {0}", this.workspaceOptions.find(option => option.key === this.selectedWorkspace)?.label ?? localize('sessionWorktreeCleanup.allWorkspaces', "All Workspaces"));
		this.machineFilterAction.label = localize('sessionWorktreeCleanup.machineFilterLabel', "Filter by Machine: {0}", this.machineOptions.find(option => option.key === this.selectedMachine)?.label ?? localize('sessionWorktreeCleanup.allMachines', "All Machines"));
		this.sortAction.label = localize('sessionWorktreeCleanup.sortLabel', "Sort Worktrees: {0}", this.getSortActions().find(action => action.checked)!.label);
		this.controls?.classList.toggle('age-filtered', this.minimumAgeDays !== 0);
		this.controls?.classList.toggle('workspace-filtered', this.selectedWorkspace !== '');
	}

	override layout(dimension: dom.Dimension): void {
		this.layoutDimension = dimension;
		if (this.container) {
			this.container.style.width = `${dimension.width}px`;
			this.container.style.height = `${dimension.height}px`;
			this.layoutWorktreeTables();
			this.updateScrollDimensions();
		}
	}

	private updateScrollDimensions(): void {
		this.layoutWorktreeTables();
	}

	private restoreCleanupOperations(): void {
		for (const operation of this.cleanupService.cleanupOperations?.get() ?? []) {
			const id = getWorktreeCleanupId(operation.candidate);
			this.restoredCleanupIds.add(id);
			this.cleanupBatch.set(id, { candidate: operation.candidate, state: operation.state, schedulingError: operation.message });
		}
		this.isSchedulingCleanup = this.cleanupService.isSchedulingCleanup?.get() ?? false;
	}

	override clearInput(): void {
		this.inventoryRefreshScheduler.cancel();
		this.renderVersion++;
		this.cleanupGeneration++;
		this.isSchedulingCleanup = false;
		this.cleanupBatch.clear();
		this.restoredCleanupIds.clear();
		this.refreshRestoredCleanup = false;
		this.explicitSelections.clear();
		this.renderBatchSummary();
		this.pendingCleanupScheduler.cancel();
		this.cleanupRenderScheduler.cancel();
		this.updateMeasuredWorktrees = undefined;
		this.loadDisposables.clear();
		this.stateDisposables.clear();
		this.clearRenderedRows();
		this.displayWorktreesById.clear();
		this.pinnedDisplayOrder = undefined;
		super.clearInput();
	}

	private async load(forceRefresh = false, preserveDisplayOrder = false): Promise<void> {
		const version = ++this.renderVersion;
		this.pendingCleanupScheduler.cancel();
		this.loadDisposables.clear();
		const cancellation = new CancellationTokenSource();
		this.loadToken = cancellation.token;
		this.loadDisposables.add(toDisposable(() => cancellation.dispose(true)));
		let measurementProgress: ISessionWorktreeMeasurementProgress | undefined;
		const update = (worktrees: readonly ISessionWorktree[]) => {
			if (version !== this.renderVersion || this._store.isDisposed || !this.list || !this.summary) {
				return;
			}
			this.worktrees = worktrees;
			this.stateDisposables.clear();
			this.stateDisposables.add(autorun(reader => {
				for (const worktree of worktrees) {
					for (const session of getWorktreeCleanupSessions(worktree)) {
						session.status.read(reader);
					}
				}
				if (!this.cleanupRenderScheduler.isScheduled()) {
					this.cleanupRenderScheduler.schedule();
				}
			}));
			if (this.measurementProgress) {
				const total = measurementProgress?.totalWorktrees ?? worktrees.reduce((count, worktree) => count + worktree.worktreeCount, 0);
				const processed = measurementProgress?.scannedWorktrees ?? worktrees.reduce((count, worktree) => count + (worktree.isMeasuring ? 0 : worktree.worktreeCount), 0);
				dom.setVisibility(processed < total, this.measurementProgress);
				if (processed < total) {
					this.measurementProgressBar?.total(total).setWorked(processed);
				} else {
					this.measurementProgressBar?.stop();
				}
			}
			this.updateCleanupBatch();
			this.renderWorkspaceOptions();
			for (const worktree of this.getVisibleWorktrees()) {
				const sessionId = getWorktreeCleanupId(worktree);
				const selected = this.explicitSelections.get(sessionId) ?? false;
				if (selected && this.isManuallySelectable(worktree) && !this.cleanupBatch.has(sessionId)) {
					this.selectedSessionIds.add(sessionId);
				} else {
					this.selectedSessionIds.delete(sessionId);
				}
			}
			this.ageFilterAction.enabled = true;
			this.workspaceFilterAction.enabled = true;
			this.renderRows();
		};
		// Publish the first and final snapshots immediately; combine intermediate results into
		// one render per interval rather than rebuilding the table for every measured session.
		let pendingUpdate: readonly ISessionWorktree[] | undefined;
		const renderScheduler = this.loadDisposables.add(new RunOnceScheduler(() => {
			if (pendingUpdate) {
				update(pendingUpdate);
				pendingUpdate = undefined;
			}
		}, 100));
		let publishedInitial = false;
		const scheduleUpdate = (worktrees: readonly ISessionWorktree[], progress?: ISessionWorktreeMeasurementProgress) => {
			if (version !== this.renderVersion || this._store.isDisposed) {
				return;
			}
			measurementProgress = progress ?? measurementProgress;
			if (!publishedInitial) {
				publishedInitial = true;
				update(worktrees);
			} else {
				pendingUpdate = worktrees;
				if (!renderScheduler.isScheduled()) {
					renderScheduler.schedule();
				}
			}
		};
		this.updateMeasuredWorktrees = scheduleUpdate;
		this.ageFilterAction.enabled = false;
		this.workspaceFilterAction.enabled = false;
		this.updateControlsTabStop();
		this.setCleanupButtonEnabled(false);
		this.summaryRow?.classList.remove('hidden');
		this.list?.classList.remove('hidden');
		if (!preserveDisplayOrder && this.displayedSessionIds.length === 0) {
			this.clearRenderedRows();
			this.emptyState?.classList.add('hidden');
			if (this.measurementProgress) {
				dom.hide(this.measurementProgress);
			}
			if (this.summaryMessage) {
				this.summary?.classList.remove('hidden');
				this.summaryMessage.textContent = localize('sessionWorktreeCleanup.loading', "Measuring worktree storage...");
			}
		}
		try {
			const worktrees = await this.cleanupService.getWorktrees(this.minimumAgeDays, scheduleUpdate, cancellation.token, forceRefresh);
			if (version !== this.renderVersion || this._store.isDisposed) {
				return;
			}
			renderScheduler.cancel();
			pendingUpdate = undefined;
			for (const id of this.cleaningSessionIds.keys()) {
				if (!worktrees.some(worktree => getWorktreeCleanupId(worktree) === id)) {
					this.cleaningSessionIds.delete(id);
				}
			}
			update(worktrees);
			if (version === this.renderVersion) {
				this.schedulePendingCleanup();
			}
		} catch (error) {
			if (version === this.renderVersion && !this._store.isDisposed && this.summaryMessage) {
				if (this.measurementProgress) {
					dom.hide(this.measurementProgress);
				}
				this.summaryMessage.textContent = isCancellationError(error)
					? localize('sessionWorktreeCleanup.loadCanceled', "Worktree measurement canceled.")
					: localize('sessionWorktreeCleanup.loadFailed', "Worktree storage could not be measured.");
			}
			if (!isCancellationError(error)) {
				this.notificationService.error(error);
			}
		} finally {
			if (version === this.renderVersion && !this._store.isDisposed) {
				this.ageFilterAction.enabled = true;
				this.workspaceFilterAction.enabled = true;
				this.updateScrollDimensions();
			}
		}
	}

	private isCleaning(sessionId: string): boolean {
		const started = this.cleaningSessionIds.get(sessionId);
		return started !== undefined && Date.now() - started < 30_000;
	}

	private schedulePendingCleanup(): void {
		if (this.worktrees.some(worktree => this.hasPendingCleanup(worktree))) {
			const remaining = Math.min(30_000, ...this.worktrees.filter(worktree => (!worktree.cleanupStatus || worktree.cleanupStatus.state === 'unknown') && this.isCleaning(getWorktreeCleanupId(worktree))).map(worktree => 30_000 - (Date.now() - this.cleaningSessionIds.get(getWorktreeCleanupId(worktree))!)));
			this.pendingCleanupScheduler.schedule(Math.min(this.pendingCleanupDelay, remaining));
		}
	}

	private hasPendingCleanup(worktree: ISessionWorktree): boolean {
		return worktree.worktreeExists !== false && (worktree.unlinkedWorktree || worktree.cleanupState === 'archived' || worktree.measurementFailed === true) && (worktree.cleanupStatus && worktree.cleanupStatus.state !== 'unknown'
			? worktree.cleanupStatus.state === 'pending' || worktree.cleanupStatus.state === 'running'
			: this.isCleaning(getWorktreeCleanupId(worktree)));
	}

	private async refreshPendingCleanup(): Promise<void> {
		const update = this.updateMeasuredWorktrees;
		const token = this.loadToken;
		try {
			const pendingIds = this.worktrees.filter(worktree => this.hasPendingCleanup(worktree)).map(worktree => getWorktreeCleanupId(worktree));
			if (pendingIds.length === 0) {
				this.renderRows();
				return;
			}
			const worktrees = await this.cleanupService.refreshPendingCleanup(pendingIds, this.minimumAgeDays, update, token);
			if (!token.isCancellationRequested) {
				update?.(worktrees);
				this.pendingCleanupDelay = Math.min(this.pendingCleanupDelay * 2, 30_000);
				this.schedulePendingCleanup();
			}
		} catch (error) {
			if (!token.isCancellationRequested && !isCancellationError(error)) {
				this.notificationService.error(error);
				this.pendingCleanupDelay = Math.min(this.pendingCleanupDelay * 2, 30_000);
				this.schedulePendingCleanup();
			}
		}
	}

	private createWorktreeTable(container: HTMLElement, label: string, selectAll?: TriStateCheckbox): WorkbenchTable<string> {
		const columns: (ITableColumn<string, string> & { templateId: WorktreeColumn })[] = [
			{ label: '', weight: 0, minimumWidth: 40, maximumWidth: 40, templateId: 'selection', project: sessionId => sessionId },
			{ label: localize('sessionWorktreeCleanup.sessionColumn', "Session"), weight: 0.6, minimumWidth: 260, templateId: 'title', project: sessionId => sessionId },
			{ label: localize('sessionWorktreeCleanup.workspaceColumn', "Workspace"), weight: 0.15, minimumWidth: 100, templateId: 'workspace', project: sessionId => sessionId },
			{ label: localize('sessionWorktreeCleanup.machineColumn', "Machine"), weight: 0.15, minimumWidth: 100, templateId: 'machine', project: sessionId => sessionId },
			{ label: localize('sessionWorktreeCleanup.activityColumn', "Last Session Activity"), weight: 0.15, minimumWidth: 120, templateId: 'lastUsed', project: sessionId => sessionId },
			{ label: localize('sessionWorktreeCleanup.diskUsageColumn', "Disk Usage"), weight: 0.15, minimumWidth: 100, templateId: 'storage', project: sessionId => sessionId },
			{ label: localize('sessionWorktreeCleanup.statusColumn', "Status"), weight: 0.25, minimumWidth: 160, templateId: 'status', project: sessionId => sessionId },
		];
		const body = dom.$('.session-worktree-cleanup-table-body');
		const scrollable = this.editorDisposables.add(new DomScrollableElement(body, {
			horizontal: ScrollbarVisibility.Auto,
			vertical: ScrollbarVisibility.Hidden,
			alwaysConsumeMouseWheel: false,
		}));
		container.appendChild(scrollable.getDomNode());
		const table = this.editorDisposables.add(this.instantiationService.createInstance(
			WorkbenchTable<string>,
			'SessionWorktreeCleanup',
			body,
			{ headerRowHeight: WORKTREE_HEADER_HEIGHT, getHeight: () => WORKTREE_ROW_HEIGHT },
			columns,
			columns.map(column => this.createWorktreeCellRenderer(column.templateId)),
			{
				identityProvider: { getId: sessionId => sessionId },
				accessibilityProvider: {
					getWidgetAriaLabel: () => label,
					getAriaLabel: sessionId => this.getWorktreeAriaLabel(this.displayWorktreesById.get(sessionId)!),
				},
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: sessionId => getWorktreeCleanupTitle(this.displayWorktreesById.get(sessionId)!) },
				multipleSelectionSupport: false,
				horizontalScrolling: false,
				alwaysConsumeMouseWheel: false,
			},
		));
		if (selectAll) {
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- Table does not expose a header renderer.
			const selectionHeader = table.getHTMLElement().querySelector<HTMLElement>('.monaco-table-th[data-col-index="0"]')!;
			selectionHeader.classList.add('session-worktree-cleanup-select-all');
			const headerContext = this.editorDisposables.add(this.contextKeyService.createScoped(selectionHeader));
			RawWorkbenchListFocusContextKey.bindTo(headerContext).set(false);
			selectionHeader.appendChild(selectAll.domNode);
		}
		this.tableScrollables.set(table, scrollable);
		this.editorDisposables.add(table.onDidFocus(() => {
			const activeElement = dom.getActiveElement();
			if (!dom.isHTMLElement(activeElement)) {
				return;
			}
			if (activeElement.parentElement !== table.getHTMLElement()) {
				const focusedRow = [...this.renderedCells].find(([, cells]) => [...cells.values()].some(cell => cell.container.contains(activeElement)));
				if (focusedRow) {
					table.setFocus([table.indexOf(focusedRow[0])]);
				}
				return;
			}
			this.tableFocusElements.set(table, activeElement);
			if (table.length > 0 && table.getFocus().length === 0) {
				table.setFocus([0]);
			}
		}));
		this.editorDisposables.add(dom.addDisposableListener(table.getHTMLElement(), dom.EventType.KEY_DOWN, event => {
			if (event.target !== this.tableFocusElements.get(table) || !new StandardKeyboardEvent(event).equals(KeyCode.Space)) {
				return;
			}
			const sessionId = table.getFocusedElements()[0];
			const worktree = this.displayWorktreesById.get(sessionId);
			if (worktree) {
				event.preventDefault();
				event.stopPropagation();
				this.setWorktreeSelected(worktree, !this.isWorktreeSelected(worktree));
			}
		}));
		this.editorDisposables.add(table.onMouseClick(event => {
			const target = event.browserEvent.target;
			if (event.element && dom.isHTMLElement(target) && !target.closest('a, button, [role="checkbox"]')) {
				const worktree = this.displayWorktreesById.get(event.element);
				if (worktree) {
					this.setWorktreeSelected(worktree, !this.isWorktreeSelected(worktree));
				}
			}
		}));
		this.editorDisposables.add(table.onDidOpen(event => {
			if (event.element && event.browserEvent instanceof dom.getWindow(container).KeyboardEvent && (!event.browserEvent.target || event.browserEvent.target === this.tableFocusElements.get(table))) {
				const worktree = this.displayWorktreesById.get(event.element)!;
				if (worktree.session) {
					void this.openSession(worktree.session).catch(error => this.notificationService.error(error));
				}
			}
		}));
		return table;
	}

	private async openSession(session: ISession): Promise<void> {
		if (await this.sessionsService.canOpenSession(session)) {
			await this.sessionsService.openSession(session.resource);
		}
	}

	private createWorktreeCellRenderer(column: WorktreeColumn): ITableRenderer<string, IWorktreeCellTemplate> {
		return {
			templateId: column,
			renderTemplate: container => this.createWorktreeCellTemplate(container, column),
			renderElement: (sessionId, _index, template) => {
				let cells = this.renderedCells.get(sessionId);
				if (!cells) {
					this.renderedCells.set(sessionId, cells = new Map());
				}
				cells.set(column, template);
				this.renderWorktreeCell(template, column, this.displayWorktreesById.get(sessionId)!);
			},
			disposeElement: (sessionId, _index, template) => {
				const cells = this.renderedCells.get(sessionId);
				if (cells?.get(column) === template) {
					cells.delete(column);
					if (cells.size === 0) {
						this.renderedCells.delete(sessionId);
					}
				}
			},
			disposeTemplate: template => template.disposables.dispose(),
		};
	}

	private getWorktreeAriaLabel(worktree: ISessionWorktree): string {
		const updatedAt = getWorktreeCleanupLastActivity(worktree);
		return localize('sessionWorktreeCleanup.rowMachineAndDiskUsageLabel', "{0}, Machine: {1}, worktree path {2}, workspace {3}, last used {4}, disk usage {5}. {6}. {7} {8}",
			getWorktreeCleanupTitle(worktree),
			getWorktreeCleanupEnvironment(worktree, this.sessionsProvidersService).label,
			getWorktreePath(worktree, this.labelService),
			getWorktreeWorkspaceDisplayLabel(worktree) ?? localize('sessionWorktreeCleanup.unknownWorkspace', "Unknown workspace"),
			updatedAt ? fromNow(updatedAt, true, true) : localize('sessionWorktreeCleanup.noActivity', "No session activity available"),
			this.getWorktreeStorageLabel(worktree, true),
			getWorktreeSessionLabel(worktree),
			this.getWorktreeCleanupLabel(worktree, this.isWorktreeCleaning(worktree)) ?? '',
			this.isManuallySelectable(worktree)
				? this.selectedSessionIds.has(getWorktreeCleanupId(worktree))
					? localize('sessionWorktreeCleanup.selected', "Selected for cleanup.")
					: localize('sessionWorktreeCleanup.notSelected', "Not selected for cleanup.")
				: '',
		);
	}

	private layoutWorktreeTables(): void {
		if (this.container && this.controlsScrollables.length > 0) {
			const availableHeight = Math.max(0, this.container.clientHeight - 32);
			const inventoryHeight = Math.min(WORKTREE_HEADER_HEIGHT + WORKTREE_ROW_HEIGHT + 12, availableHeight / 3);
			const heights = this.controlsScrollables.map(({ element }) => {
				element.style.height = 'auto';
				return element.scrollHeight;
			});
			const totalHeight = heights.reduce((total, height) => total + height, 0);
			const scale = totalHeight > 0 ? Math.min(1, (availableHeight - inventoryHeight) / totalHeight) : 1;
			this.controlsScrollables.forEach(({ element, scrollable }, index) => {
				const height = Math.floor(heights[index] * scale);
				element.style.height = `${height}px`;
				scrollable.getDomNode().style.height = `${height}px`;
				scrollable.scanDomNode();
			});
		}
		const width = Math.max(WORKTREE_TABLE_MIN_WIDTH, this.list?.clientWidth || this.layoutDimension?.width || 960);
		for (const [table, scrollable] of this.tableScrollables) {
			const height = Math.max(0, (this.list?.clientHeight ?? 300) - 12);
			const previousDimension = this.tableDimensions.get(table);
			if (previousDimension?.height !== height || previousDimension.width !== width) {
				table.getHTMLElement().style.width = `${width}px`;
				table.getHTMLElement().style.height = `${height}px`;
				table.layout(height, width);
				this.tableDimensions.set(table, new dom.Dimension(width, height));
			}
			scrollable.scanDomNode();
		}
	}

	private updateWorktreeTable(table: WorkbenchTable<string>, sessionIds: readonly string[]): void {
		let start = 0;
		while (start < table.length && start < sessionIds.length && table.row(start) === sessionIds[start]) {
			start++;
		}
		let end = table.length;
		let newEnd = sessionIds.length;
		while (end > start && newEnd > start && table.row(end - 1) === sessionIds[newEnd - 1]) {
			end--;
			newEnd--;
		}
		if (start !== end || start !== newEnd) {
			table.splice(start, end - start, sessionIds.slice(start, newEnd));
		}
	}

	private renderWorkspaceOptions(): void {
		const environments = new Map(this.getDisplayWorktrees().map(worktree => {
			const environment = getWorktreeCleanupEnvironment(worktree, this.sessionsProvidersService);
			return [environment.id, environment.label];
		}));
		this.machineOptions = [...environments].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label));
		if (!environments.has(this.selectedMachine)) {
			this.selectedMachine = '';
		}
		const workspaces = new Map(this.getDisplayWorktrees().flatMap(worktree => {
			const workspace = getWorktreeWorkspace(worktree);
			return workspace ? [[extUri.getComparisonKey(workspace.uri), workspace] as const] : [];
		}));
		if (workspaces.size <= 1 || !workspaces.has(this.selectedWorkspace)) {
			this.selectedWorkspace = '';
		}
		const labelCounts = new Map<string, number>();
		for (const workspace of workspaces.values()) {
			labelCounts.set(workspace.label, (labelCounts.get(workspace.label) ?? 0) + 1);
		}
		const sortedWorkspaces = [...workspaces].sort((a, b) => a[1].label.localeCompare(b[1].label));
		this.workspaceOptions = sortedWorkspaces.map(([key, workspace]) => {
			const label = labelCounts.get(workspace.label)! > 1
				? localize('sessionWorktreeCleanup.workspaceWithPath', "{0} ({1})", workspace.label, workspace.uri.toString(true))
				: workspace.label;
			return { key, label };
		});
		if (this.hasWorkspaceFilter !== (workspaces.size > 1)) {
			const activeElement = dom.getActiveElement();
			const hadFocus = this.controls?.contains(activeElement);
			const focusedAction = dom.isHTMLElement(activeElement) ? this.controlsToolbar?.getItemAction(activeElement) : undefined;
			this.hasWorkspaceFilter = workspaces.size > 1;
			const actions = [this.ageFilterAction, ...(this.hasWorkspaceFilter ? [this.workspaceFilterAction] : []), this.machineFilterAction, this.sortAction, this.refreshAction];
			this.controlsToolbar?.setActions(actions);
			if (hadFocus) {
				const focusedIndex = actions.findIndex(action => action === focusedAction && action.enabled);
				this.controlsToolbar?.focus(focusedIndex >= 0 ? focusedIndex : actions.findIndex(action => action.enabled));
			}
		}
		this.updateFilterLabels();
	}

	private getDisplayWorktrees(): readonly ISessionWorktree[] {
		const worktrees = new Map(this.worktrees.filter(worktree => isWorktreeCleanupBranchSupported(worktree) && (worktree.worktreeExists !== false || this.cleanupBatch.has(getWorktreeCleanupId(worktree)))).map(worktree => [getWorktreeCleanupId(worktree), worktree]));
		for (const [sessionId, entry] of this.cleanupBatch) {
			if (!worktrees.has(sessionId) && isWorktreeCleanupBranchSupported(entry.candidate)) {
				worktrees.set(sessionId, { ...entry.candidate, sizeBytes: entry.state === 'removed' ? 0 : undefined, worktreeExists: entry.state === 'removed' ? false : undefined, cleanupState: 'archived' });
			}
		}
		return [...worktrees.values()];
	}

	private getMatchingWorktrees(): readonly ISessionWorktree[] {
		const cutoff = Date.now() - this.minimumAgeDays * 24 * 60 * 60 * 1000;
		return this.getDisplayWorktrees().filter(worktree => {
			const workspace = getWorktreeWorkspace(worktree);
			return (!this.selectedWorkspace || (workspace && extUri.getComparisonKey(workspace.uri) === this.selectedWorkspace))
				&& (!this.selectedMachine || getWorktreeCleanupEnvironment(worktree, this.sessionsProvidersService).id === this.selectedMachine)
				&& (this.minimumAgeDays === 0 || !worktree.session || getWorktreeCleanupLastActivity(worktree)!.getTime() <= cutoff);
		});
	}

	private getVisibleWorktrees(): readonly ISessionWorktree[] {
		return this.getMatchingWorktrees().filter(worktree => {
			const failed = worktree.cleanupStatus?.state === 'failed' || this.cleanupBatch.get(getWorktreeCleanupId(worktree))?.state === 'failed';
			return worktree.cleanupUnavailableReason || failed || (!this.hasRemovalIssue(worktree) && (worktree.isMeasuring || this.isWorktreeInProgress(worktree) || this.canScheduleCleanup(worktree)));
		});
	}

	private renderRows(): void {
		if (!this.list || !this.summaryMessage || !this.selectAllCheckbox || !this.mainWorktreeTable) {
			return;
		}
		for (const [id, entry] of this.cleanupBatch) {
			if (!isWorktreeCleanupBranchSupported(entry.candidate)) {
				this.cleanupBatch.delete(id);
			}
		}
		const activeElement = dom.getActiveElement();
		const focusedTable = this.tableFocusElements.get(this.mainWorktreeTable) === activeElement ? this.mainWorktreeTable : undefined;
		const focusedRow = [...this.renderedCells].find(([, cells]) => [...cells.values()].some(cell => cell.container.contains(activeElement)));
		const focusedSessionId = focusedTable?.getFocusedElements()[0] ?? focusedRow?.[0];
		const focusedIndex = focusedSessionId ? this.displayedSessionIds.indexOf(focusedSessionId) : -1;
		const focusedCheckbox = focusedRow?.[1].get('selection')?.container.contains(activeElement);
		this.updateCleanupBatch();
		this.renderWorkspaceOptions();
		const visible = this.getVisibleWorktrees();
		const selectable = visible.filter(worktree => this.isManuallySelectable(worktree));
		const estimatedBytes = getWorktreeCleanupDiskUsage(selectable);
		const totalWorktrees = visible.reduce((total, worktree) => total + (this.cleanupBatch.get(getWorktreeCleanupId(worktree))?.state === 'removed' ? 0 : worktree.worktreeCount), 0);
		const isEmpty = visible.length === 0;
		this.summary?.classList.toggle('hidden', totalWorktrees === 0);
		this.cleanupButton?.element.classList.toggle('hidden', totalWorktrees === 0);
		this.list.classList.toggle('hidden', isEmpty);
		this.emptyState?.classList.toggle('hidden', !isEmpty);
		if (this.emptyStateMessage) {
			this.emptyStateMessage.textContent = this.minimumAgeDays === 0 && !this.selectedWorkspace && !this.selectedMachine
				? localize('sessionWorktreeCleanup.noWorktrees', "No worktrees to clean up.")
				: localize('sessionWorktreeCleanup.noMatchingWorktrees', "No worktrees match the selected filters.");
		}
		const countLabel = totalWorktrees === 1 ? localize('sessionWorktreeCleanup.oneWorktreeSummary', "1 worktree.") : localize('sessionWorktreeCleanup.worktreeSummary', "{0} worktrees.", totalWorktrees);
		const summary = estimatedBytes !== undefined && estimatedBytes > 0
			? localize('sessionWorktreeCleanup.worktreeDiskUsageSummary', "{0} Estimated disk usage: {1}.", countLabel, ByteSize.formatSize(estimatedBytes))
			: countLabel;
		const partialStorage = getPartialStorageLabel(selectable);
		const summaryWithStorage = partialStorage ? localize('sessionWorktreeCleanup.partialStorageSummary', "{0} Estimated disk usage: {1}.", summary, partialStorage) : summary;
		if (this.summaryMessage.textContent !== summaryWithStorage) {
			this.summaryMessage.textContent = summaryWithStorage;
		}
		if (selectable.length === 0) {
			this.selectAllCheckbox.disable();
		} else {
			this.selectAllCheckbox.enable();
		}

		const sortedVisible = [...visible].sort((a, b) => {
			const aPinnedIndex = this.pinnedDisplayOrder?.get(getWorktreeCleanupId(a));
			const bPinnedIndex = this.pinnedDisplayOrder?.get(getWorktreeCleanupId(b));
			if (aPinnedIndex !== undefined || bPinnedIndex !== undefined) {
				if (aPinnedIndex === undefined) {
					return 1;
				}
				if (bPinnedIndex === undefined) {
					return -1;
				}
				return aPinnedIndex - bPinnedIndex;
			}
			if (this.sortOrder === 'recent') {
				return (getWorktreeCleanupLastActivity(b)?.getTime() ?? -1) - (getWorktreeCleanupLastActivity(a)?.getTime() ?? -1);
			}
			if (this.sortOrder === 'oldest') {
				return (getWorktreeCleanupLastActivity(a)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (getWorktreeCleanupLastActivity(b)?.getTime() ?? Number.MAX_SAFE_INTEGER);
			}
			if (this.sortOrder === 'status') {
				const statusOrder = getWorktreeStatusOrder(a) - getWorktreeStatusOrder(b);
				if (statusOrder !== 0) {
					return statusOrder;
				}
			}
			return (b.cleanupState === 'archived' ? -1 : b.sizeBytes ?? -1) - (a.cleanupState === 'archived' ? -1 : a.sizeBytes ?? -1);
		});
		this.displayedSessionIds = sortedVisible.map(getWorktreeCleanupId);
		this.pinnedDisplayOrder = new Map(this.displayedSessionIds.map((id, index) => [id, index]));
		const nextWorktrees = new Map(visible.map(worktree => [getWorktreeCleanupId(worktree), worktree]));
		for (const [sessionId, worktree] of nextWorktrees) {
			this.displayWorktreesById.set(sessionId, worktree);
		}
		this.updateWorktreeTable(this.mainWorktreeTable, this.displayedSessionIds);
		this.displayWorktreesById = nextWorktrees;
		this.layoutWorktreeTables();
		for (const sessionId of this.renderedCells.keys()) {
			this.renderWorktreeCells(this.displayWorktreesById.get(sessionId)!);
		}
		if (focusedSessionId) {
			const nextFocusedId = nextWorktrees.has(focusedSessionId) ? focusedSessionId : this.displayedSessionIds[Math.min(Math.max(0, focusedIndex), this.displayedSessionIds.length - 1)];
			if (nextFocusedId) {
				const table = this.mainWorktreeTable;
				const index = table.indexOf(nextFocusedId);
				table.setFocus([index]);
				table.reveal(index);
				if (focusedTable) {
					table.domFocus();
				} else {
					const cells = this.renderedCells.get(nextFocusedId);
					const checkbox = focusedCheckbox ? cells?.get('selection')?.focusTarget : undefined;
					(checkbox?.isConnected ? checkbox : cells?.get('title')?.focusTarget)?.focus();
				}
			} else {
				this.controlsToolbar?.focus();
			}
		}
		this.updateCleanupButton();
		this.renderBatchSummary();
		this.updateScrollDimensions();
	}

	private createWorktreeCellTemplate(container: HTMLElement, column: WorktreeColumn): IWorktreeCellTemplate {
		const disposables = new DisposableStore();
		const dynamicDisposables = disposables.add(new DisposableStore());
		container.classList.add(column);
		container.parentElement!.classList.add('session-worktree-cleanup-row');
		let render: (worktree: ISessionWorktree) => void;
		let focusTarget: HTMLElement | undefined;
		if (column === 'selection') {
			const checkbox = disposables.add(new Checkbox('', false, defaultCheckboxStyles));
			const progress = renderIcon(ThemeIcon.modify(Codicon.loading, 'spin'));
			progress.setAttribute('aria-hidden', 'true');
			focusTarget = checkbox.domNode;
			disposables.add(checkbox.onChange(() => this.setWorktreeSelected(template.worktree!, checkbox.checked)));
			render = worktree => {
				const title = getWorktreeCleanupTitle(worktree);
				checkbox.setTitle(localize('sessionWorktreeCleanup.selectSession', "Select {0}", title));
				checkbox.checked = this.isWorktreeSelected(worktree);
				if (this.isManuallySelectable(worktree)) {
					checkbox.enable();
					checkbox.domNode.removeAttribute('aria-disabled');
					if (!container.contains(checkbox.domNode)) {
						container.appendChild(checkbox.domNode);
					}
				} else {
					checkbox.disable();
					checkbox.domNode.remove();
				}
				if (this.isWorktreeCleaning(worktree)) {
					if (!container.contains(progress)) {
						container.appendChild(progress);
					}
				} else {
					progress.remove();
				}
				const reason = this.getWorktreeCleanupLabel(worktree, this.isWorktreeCleaning(worktree));
				if (reason) {
					checkbox.domNode.setAttribute('aria-description', reason);
				} else {
					checkbox.domNode.removeAttribute('aria-description');
				}
			};
		} else if (column === 'title') {
			const titleLink = dom.append(container, dom.$('a.session-worktree-cleanup-session-link', { role: 'link', tabIndex: 0 }));
			focusTarget = titleLink;
			const openSession = () => {
				const session = template.worktree?.session;
				if (session) {
					void this.openSession(session).catch(error => this.notificationService.error(error));
				} else if (template.worktree?.unlinkedWorktree) {
					this.hoverService.showInstantHover({ ...this.cellHoverOptions, target: titleLink, content: getWorktreePath(template.worktree, this.labelService) }, true);
				}
			};
			disposables.add(dom.addDisposableListener(titleLink, dom.EventType.CLICK, openSession));
			disposables.add(dom.addDisposableListener(titleLink, dom.EventType.KEY_DOWN, event => {
				const keyboardEvent = new StandardKeyboardEvent(event);
				if (keyboardEvent.equals(KeyCode.Enter) || keyboardEvent.equals(KeyCode.Space)) {
					keyboardEvent.preventDefault();
					keyboardEvent.stopPropagation();
					openSession();
				}
			}));
			render = worktree => {
				dynamicDisposables.clear();
				const title = getWorktreeCleanupTitle(worktree);
				titleLink.textContent = title;
				titleLink.setAttribute('role', worktree.session ? 'link' : 'button');
				const path = getWorktreePath(worktree, this.labelService);
				const hoverTitle = worktree.session ? localize('sessionWorktreeCleanup.openSession', "Open {0}", title) : title;
				dynamicDisposables.add(this.hoverService.setupDelayedHoverAtMouse(titleLink, {
					content: localize('sessionWorktreeCleanup.titleHover', "{0}\nWorktree: {1}", hoverTitle, path),
				}, this.cellHoverOptions));
				titleLink.setAttribute('aria-description', path);
			};
		} else {
			render = worktree => {
				dynamicDisposables.clear();
				if (column === 'workspace') {
					const workspace = getWorktreeWorkspace(worktree);
					container.textContent = getWorktreeWorkspaceDisplayLabel(worktree) ?? localize('sessionWorktreeCleanup.unknownWorkspace', "Unknown workspace");
					if (workspace) {
						dynamicDisposables.add(this.hoverService.setupDelayedHoverAtMouse(container, {
							content: localize('sessionWorktreeCleanup.workspacePath', "Repository: {0}", this.labelService.getUriLabel(workspace.uri)),
						}, this.cellHoverOptions));
					}
				} else if (column === 'machine') {
					container.textContent = getWorktreeCleanupEnvironment(worktree, this.sessionsProvidersService).label;
				} else if (column === 'lastUsed') {
					const updatedAt = getWorktreeCleanupLastActivity(worktree);
					container.textContent = updatedAt ? fromNow(updatedAt, true, true) : localize('sessionWorktreeCleanup.noSessionActivity', "No session activity");
					if (updatedAt) {
						dynamicDisposables.add(this.hoverService.setupDelayedHoverAtMouse(container, { content: updatedAt.toLocaleString() }, this.cellHoverOptions));
					}
				} else if (column === 'status') {
					const ownership = getWorktreeSessionLabel(worktree);
					const state = this.getWorktreeCleanupLabel(worktree, this.isWorktreeCleaning(worktree));
					container.textContent = state && state !== ownership ? localize('sessionWorktreeCleanup.ownershipAndState', "{0}: {1}", ownership, state) : ownership;
					dynamicDisposables.add(this.hoverService.setupDelayedHoverAtMouse(container, { content: container.textContent }, this.cellHoverOptions));
				} else {
					const storage = this.getWorktreeStorageLabel(worktree);
					container.textContent = storage;
					dynamicDisposables.add(this.hoverService.setupDelayedHoverAtMouse(container, { content: this.getWorktreeStorageLabel(worktree, true) }, this.cellHoverOptions));
				}
			};
		}
		const template: IWorktreeCellTemplate = { container, disposables, render, focusTarget, worktree: undefined, signature: '' };
		return template;
	}

	private setWorktreeSelected(worktree: ISessionWorktree, selected: boolean): void {
		if (!this.isManuallySelectable(worktree)) {
			return;
		}
		const sessionId = getWorktreeCleanupId(worktree);
		this.explicitSelections.set(sessionId, selected);
		const selection = this.selectedSessionIds;
		if (selected) {
			selection.add(sessionId);
		} else {
			selection.delete(sessionId);
		}

		this.renderWorktreeCells(worktree);
		this.updateCleanupButton();
		this.updateScrollDimensions();
	}

	private isWorktreeSelected(worktree: ISessionWorktree): boolean {
		return this.selectedSessionIds.has(getWorktreeCleanupId(worktree));
	}

	private renderWorktreeCells(worktree: ISessionWorktree): void {
		for (const [column, template] of this.renderedCells.get(getWorktreeCleanupId(worktree)) ?? []) {
			this.renderWorktreeCell(template, column, worktree);
		}
	}

	private renderWorktreeCell(template: IWorktreeCellTemplate, column: WorktreeColumn, worktree: ISessionWorktree): void {
		template.worktree = worktree;
		const signature = column === 'storage' ? this.getWorktreeStorageLabel(worktree)
			: column === 'machine' ? getWorktreeCleanupEnvironment(worktree, this.sessionsProvidersService).label
				: this.getRenderedRowSignature(worktree);
		if (template.signature !== signature) {
			template.render(worktree);
			template.signature = signature;
		}
		if (column === 'selection') {
			const row = template.container.parentElement!;
			const label = this.getWorktreeAriaLabel(worktree);
			if (row.parentElement?.getAttribute('aria-label') !== label) {
				row.parentElement?.setAttribute('aria-label', label);
			}
			if (this.isWorktreeCleaning(worktree)) {
				row.setAttribute('aria-busy', 'true');
			} else {
				row.removeAttribute('aria-busy');
			}
		}
	}

	private isWorktreeCleaning(worktree: ISessionWorktree): boolean {
		const batch = this.cleanupBatch.get(getWorktreeCleanupId(worktree));
		return batch?.state === 'queued' || batch?.state === 'pending' || this.hasPendingCleanup(worktree);
	}

	private getWorktreeStorageLabel(worktree: ISessionWorktree, accessible = false): string {
		if (worktree.worktreeExists === false) {
			return ByteSize.formatSize(0);
		}
		if (this.isWorktreeCleaning(worktree)) {
			const sizeBeforeCleanup = this.cleanupBatch.get(getWorktreeCleanupId(worktree))?.candidate.sizeBytes;
			return sizeBeforeCleanup === undefined
				? localize('sessionWorktreeCleanup.pendingRemovalStorage', "Pending removal")
				: ByteSize.formatSize(sizeBeforeCleanup);
		}
		return worktree.cleanupState === 'archived' || worktree.session?.isArchived.get() || worktree.unlinkedWorktree
			? accessible ? worktree.unlinkedWorktree ? localize('sessionWorktreeCleanup.unlinkedStorage', "Not measured for worktrees without a listed session") : localize('sessionWorktreeCleanup.doneStorage', "Not measured for done sessions") : localize('sessionWorktreeCleanup.notMeasured', "Not measured")
			: worktree.isMeasuring
				? localize('sessionWorktreeCleanup.calculatingStorage', "Calculating…")
				: worktree.sizeBytes === undefined
					? worktree.measurementFailed ? localize('sessionWorktreeCleanup.measurementFailed', "Measurement failed") : localize('sessionWorktreeCleanup.notMeasured', "Not measured")
					: ByteSize.formatSize(worktree.sizeBytes);
	}

	private getRenderedRowSignature(worktree: ISessionWorktree): string {
		const workspace = getWorktreeWorkspace(worktree);
		const batch = this.cleanupBatch.get(getWorktreeCleanupId(worktree));
		return [
			getWorktreeCleanupTitle(worktree),
			getWorktreeCleanupLastActivity(worktree)?.getTime(),
			workspace?.label,
			getWorktreeWorkspaceDisplayLabel(worktree),
			workspace?.description,
			workspace?.uri.toString(),
			worktree.sizeBytes === undefined,
			worktree.worktreeCount,
			worktree.cleanupState,
			worktree.cleanupUnavailableReason,
			worktree.session?.isArchived.get(),
			worktree.isMeasuring,
			worktree.cleanupStatus?.state,
			worktree.cleanupStatus?.message,
			worktree.cleanupStatusError,
			worktree.worktreeExists,
			worktree.worktreeCheckError,
			batch?.state,
			batch?.schedulingError,
			this.isWorktreeSelected(worktree),
			worktree.cleanupState === 'archived' && this.isCleaning(getWorktreeCleanupId(worktree)),
		].join('\0');
	}

	private clearRenderedRows(): void {
		this.mainWorktreeTable?.splice(0, this.mainWorktreeTable.length);
		this.renderedCells.clear();
		this.displayedSessionIds = [];
	}

	private getWorktreeCleanupLabel(worktree: ISessionWorktree, cleaning: boolean): string | undefined {
		if (worktree.cleanupUnavailableReason) {
			return worktree.cleanupUnavailableReason;
		}
		const batch = this.cleanupBatch.get(getWorktreeCleanupId(worktree));
		if (batch?.state === 'removed') {
			return localize('sessionWorktreeCleanup.removed', "Worktree removed");
		}
		if (batch?.schedulingError) {
			return localize('sessionWorktreeCleanup.scheduleFailed', "Couldn't schedule cleanup: {0}", batch.schedulingError);
		}
		if (batch?.state === 'queued') {
			return localize('sessionWorktreeCleanup.queued', "Queued for cleanup…");
		}
		if (batch && !worktree.unlinkedWorktree && worktree.cleanupState !== 'archived' && worktree.sizeBytes === undefined && !worktree.isMeasuring) {
			return localize('sessionWorktreeCleanup.unverifiedStorage', "Couldn't measure storage. Cleanup has not been confirmed.");
		}
		if (worktree.cleanupState === 'archived' || worktree.unlinkedWorktree) {
			if (worktree.cleanupStatusError) {
				return localize('sessionWorktreeCleanup.statusError', "Couldn't read cleanup status: {0}", worktree.cleanupStatusError);
			}
			if (worktree.worktreeCheckError) {
				return localize('sessionWorktreeCleanup.existenceError', "Couldn't check whether the worktree still exists: {0}", worktree.worktreeCheckError);
			}
			if (worktree.cleanupStatus && (worktree.cleanupStatus.state !== 'unknown' || (!cleaning && !worktree.unlinkedWorktree))) {
				return this.getArchivedCleanupLabel(worktree);
			}
		}
		if (cleaning) {
			return localize('sessionWorktreeCleanup.waitingForCleanup', "Waiting for cleanup…");
		}
		if (worktree.isMeasuring) {
			return localize('sessionWorktreeCleanup.calculating', "Calculating storage…");
		}
		if (worktree.cleanupState === 'archived' && worktree.worktreeExists === undefined) {
			return localize('sessionWorktreeCleanup.existenceUnavailable', "Couldn't verify whether the worktree still exists.");
		}
		if (worktree.cleanupState !== 'eligible') {
			return this.getCleanupStateLabel(worktree.cleanupState);
		}
		return batch ? localize('sessionWorktreeCleanup.unverifiedCleanup', "Cleanup has not been confirmed.") : undefined;
	}

	private getArchivedCleanupLabel(worktree: ISessionWorktree): string {
		switch (worktree.cleanupStatus?.state) {
			case 'pending': return localize('sessionWorktreeCleanup.scheduled', "Cleanup scheduled…");
			case 'running': return localize('sessionWorktreeCleanup.cleaning', "Cleaning up…");
			case 'inUse': return localize('sessionWorktreeCleanup.inUse', "Cleanup blocked: another session or chat uses this worktree.");
			case 'skipped': return localize('sessionWorktreeCleanup.doneSkipped', "Cleanup deferred: the worktree could not be safely removed.");
			case 'failed': return worktree.cleanupStatus.message
				? localize('sessionWorktreeCleanup.failedRetryReason', "Cleanup failed; retry scheduled: {0}", worktree.cleanupStatus.message)
				: localize('sessionWorktreeCleanup.failedRetry', "Cleanup failed; retry scheduled.");
			default: return worktree.worktreeExists === true
				? localize('sessionWorktreeCleanup.existsRetry', "Worktree still exists. Select to retry cleanup.")
				: localize('sessionWorktreeCleanup.unverifiedRetry', "Worktree removal has not been confirmed. Select to retry cleanup.");
		}
	}

	private getCleanupStateLabel(state: Exclude<SessionWorktreeCleanupState, 'eligible'>): string {
		switch (state) {
			case 'active': return localize('sessionWorktreeCleanup.active', "Active session");
			case 'running': return localize('sessionWorktreeCleanup.running', "Running");
			case 'needsInput': return localize('sessionWorktreeCleanup.needsInput', "Waiting for input");
			case 'pinned': return localize('sessionWorktreeCleanup.pinned', "Pinned");
			case 'recent': return localize('sessionWorktreeCleanup.recent', "Recently used");
			case 'archived': return localize('sessionWorktreeCleanup.done', "Done");
			case 'unlinked': return localize('sessionWorktreeCleanup.noMatchingSession', "No matching session");
			case 'untitled': return localize('sessionWorktreeCleanup.untitledState', "Untitled");
			case 'error': return localize('sessionWorktreeCleanup.error', "Session error");
			case 'unavailable': return localize('sessionWorktreeCleanup.unavailable', "Couldn't measure storage");
		}
	}

	private updateSelectAllCheckbox(checkbox: TriStateCheckbox, selectable: readonly ISessionWorktree[], selectedIds: ReadonlySet<string>): void {
		const selectedCount = selectable.filter(worktree => selectedIds.has(getWorktreeCleanupId(worktree))).length;
		const state = selectedCount === 0 ? false : selectedCount === selectable.length ? true : 'mixed';
		checkbox.checked = state;
		checkbox.domNode.setAttribute('aria-checked', String(state));
	}

	private setCleanupButtonEnabled(enabled: boolean): void {
		if (this.cleanupButton) {
			this.cleanupButton.enabled = enabled;
			this.cleanupButton.element.tabIndex = enabled ? 0 : -1;
		}
	}

	private updateControlsTabStop(): void {
		const toolbar = this.controlsToolbar;
		if (!toolbar) {
			return;
		}
		const activeElement = dom.getActiveElement();
		const focusedAction = dom.isHTMLElement(activeElement) ? toolbar.getItemAction(activeElement) : undefined;
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- ToolBar does not expose its current tab stop.
		const tabStop = this.controls?.querySelector<HTMLElement>('[tabindex="0"]');
		const tabStopAction = focusedAction ?? (tabStop ? toolbar.getItemAction(tabStop) : undefined);
		if (tabStopAction?.enabled) {
			for (let index = 0; index < toolbar.getItemsLength(); index++) {
				const item = toolbar.getItemViewItem(index);
				if (item instanceof BaseActionViewItem) {
					item.setFocusable(item.action === tabStopAction);
				}
			}
			return;
		}
		toolbar.setFocusable(false);
		toolbar.setFocusable(true);
		if (focusedAction) {
			for (let index = 0; index < toolbar.getItemsLength(); index++) {
				if (toolbar.getItemAction(index)?.enabled) {
					toolbar.focus(index);
					break;
				}
			}
		}
	}

	private updateCleanupButton(): void {
		if (this.selectAllCheckbox) {
			this.updateSelectAllCheckbox(this.selectAllCheckbox, this.getVisibleWorktrees().filter(worktree => this.isManuallySelectable(worktree)), this.selectedSessionIds);
		}
		if (!this.cleanupButton) {
			return;
		}
		const selected = this.getSelected();
		const selectedWorktrees = selected.reduce((total, candidate) => total + candidate.worktreeCount, 0);
		const selectedBytes = getWorktreeCleanupDiskUsage(selected);
		const selectedSize = selectedBytes === undefined ? getPartialStorageLabel(selected) : ByteSize.formatSize(selectedBytes);
		this.cleanupButton.label = selected.length === 0
			? localize('sessionWorktreeCleanup.cleanupButton', "Clean Up Worktrees")
			: selectedWorktrees === 1
				? localize('sessionWorktreeCleanup.cleanupSelectionOne', "Clean Up 1 Worktree")
				: localize('sessionWorktreeCleanup.cleanupSelection', "Clean Up {0} Worktrees", selectedWorktrees);
		this.cleanupButton.element.setAttribute('aria-label', selected.length === 0 || selectedSize === undefined
			? this.cleanupButton.label
			: selectedWorktrees === 1
				? localize('sessionWorktreeCleanup.cleanupSelectionDiskUsageOneAccessible', "Clean Up 1 Worktree, estimated disk usage {0}", selectedSize)
				: localize('sessionWorktreeCleanup.cleanupSelectionDiskUsageAccessible', "Clean Up {0} Worktrees, estimated disk usage {1}", selectedWorktrees, selectedSize));
		this.setCleanupButtonEnabled(!this.isSchedulingCleanup && selected.length > 0);
		if (this.refreshAction.enabled === this.isSchedulingCleanup) {
			this.refreshAction.enabled = !this.isSchedulingCleanup;
			this.updateControlsTabStop();
		}
	}

	private getSelected(): ISessionWorktreeCleanupCandidate[] {
		return this.getVisibleWorktrees()
			.filter(worktree => this.isManuallySelectable(worktree) && this.selectedSessionIds.has(getWorktreeCleanupId(worktree)))
			.map(worktree => ({ ...worktree }));
	}

	private isManuallySelectable(worktree: ISessionWorktree): boolean {
		return this.canScheduleCleanup(worktree);
	}

	private canScheduleCleanup(worktree: ISessionWorktree): boolean {
		const batch = this.cleanupBatch.get(getWorktreeCleanupId(worktree));
		return !worktree.cleanupUnavailableReason && worktree.isListedByHost !== false && worktree.worktreeExists !== false && batch?.state !== 'queued' && batch?.state !== 'pending' && batch?.state !== 'removed'
			&& !worktree.worktreeCheckError && !worktree.cleanupStatusError && !worktree.measurementFailed
			&& worktree.cleanupStatus?.state !== 'inUse' && worktree.cleanupStatus?.state !== 'skipped'
			&& !getWorktreeCleanupSessions(worktree).some(session => session.status.get() === SessionStatus.InProgress)
			&& (worktree.unlinkedWorktree
				? !!worktree.unlinkedWorktree.branch && !this.hasPendingCleanup(worktree)
				: worktree.cleanupState === 'archived'
					? !!worktree.cleanupStatus && !this.hasPendingCleanup(worktree)
					: !worktree.session.isArchived.get() && (worktree.cleanupState === 'eligible' || worktree.cleanupState === 'active' || worktree.cleanupState === 'needsInput'));
	}

	private isWorktreeInProgress(worktree: ISessionWorktree): boolean {
		const batch = this.cleanupBatch.get(getWorktreeCleanupId(worktree));
		return worktree.isMeasuring === true || this.hasPendingCleanup(worktree) || batch?.state === 'queued' || batch?.state === 'pending' || batch?.state === 'removed';
	}

	private hasRemovalIssue(worktree: ISessionWorktree): boolean {
		const batch = this.cleanupBatch.get(getWorktreeCleanupId(worktree));
		if (worktree.worktreeExists === false || batch?.state === 'removed') {
			return false;
		}
		return worktree.cleanupStatus?.state === 'failed' || worktree.cleanupStatus?.state === 'skipped' || worktree.cleanupStatus?.state === 'inUse'
			|| worktree.isListedByHost === false || !!worktree.worktreeCheckError || !!worktree.cleanupStatusError || worktree.measurementFailed === true
			|| ((batch?.state === 'failed' || batch?.state === 'attention') && !batch.schedulingError);
	}

	private updateCleanupBatch(): void {
		if (this.isSchedulingCleanup) {
			return;
		}
		for (const worktree of this.worktrees) {
			const id = getWorktreeCleanupId(worktree);
			if (isWorktreeCleanupBranchSupported(worktree) && this.hasPendingCleanup(worktree) && !this.cleanupBatch.has(id)) {
				this.cleanupBatch.set(id, { candidate: worktree, state: 'pending' });
			}
		}
		const worktrees = new Map(this.worktrees.map(worktree => [getWorktreeCleanupId(worktree), worktree]));
		for (let [sessionId, entry] of this.cleanupBatch) {
			const worktree = worktrees.get(sessionId);
			if (worktree && this.restoredCleanupIds.delete(sessionId) && worktree.worktreeExists === false) {
				this.cleanupBatch.delete(sessionId);
				continue;
			}
			if (worktree && worktree.isListedByHost !== entry.candidate.isListedByHost) {
				entry = { ...entry, candidate: { ...entry.candidate, isListedByHost: worktree.isListedByHost } };
				this.cleanupBatch.set(sessionId, entry);
			}
			if (worktree?.isListedByHost === false && worktree.worktreeExists !== false) {
				entry.state = 'attention';
				continue;
			}
			if (entry.schedulingError) {
				continue;
			}
			if (!worktree) {
				if (entry.state !== 'removed') {
					entry.state = 'attention';
				}
			} else if (!worktree.isMeasuring) {
				if (entry.state === 'pending' && worktree.cleanupStatus?.state === 'failed') {
					this.notificationService.error(worktree.cleanupStatus.message ?? localize('sessionWorktreeCleanup.hostCleanupFailed', "Worktree cleanup failed. See the Agent Host log for details."));
				}
				entry.state = worktree.worktreeExists === false ? 'removed'
					: worktree.cleanupStatus?.state === 'failed' ? 'failed'
						: this.hasPendingCleanup(worktree) ? 'pending'
							: 'attention';
			}
		}
	}

	private renderBatchSummary(): void {
		if (!this.batchSummaryRow || !this.batchSummary) {
			return;
		}
		let done = 0;
		let pending = 0;
		let failed = 0;
		for (const entry of this.cleanupBatch.values()) {
			const count = entry.candidate.worktreeCount;
			switch (entry.state) {
				case 'removed': done += count; break;
				case 'queued':
				case 'pending': pending += count; break;
				case 'failed':
				case 'attention': failed += count; break;
			}
		}
		const total = done + pending + failed;
		this.batchSummaryRow.classList.toggle('hidden', total === 0);
		const message = failed > 0
			? localize('sessionWorktreeCleanup.batchFailures', "Cleanup: {0} of {1} worktrees removed, {2} pending, {3} need attention.", done, total, pending, failed)
			: pending > 0
				? localize('sessionWorktreeCleanup.batchProgress', "Cleanup: {0} of {1} worktrees removed, {2} pending.", done, total, pending)
				: done === 1
					? localize('sessionWorktreeCleanup.batchRemovedOne', "Cleanup: 1 worktree removed.")
					: localize('sessionWorktreeCleanup.batchRemoved', "Cleanup: {0} worktrees removed.", done);
		if (this.batchSummary.textContent !== message) {
			this.batchSummary.textContent = message;
		}
	}

	private async cleanupSelected(): Promise<void> {
		const selected = this.getSelected();
		if (this.isSchedulingCleanup || selected.length === 0) {
			return;
		}
		this.isSchedulingCleanup = true;
		this.updateCleanupButton();
		this.renderBatchSummary();
		const generation = this.cleanupGeneration;
		let started = false;
		const start = () => {
			started = true;
			this.pendingCleanupDelay = 2_000;
			this.pinnedDisplayOrder = new Map(this.displayedSessionIds.map((sessionId, index) => [sessionId, index]));
			for (const candidate of selected) {
				this.selectedSessionIds.delete(getWorktreeCleanupId(candidate));
				this.cleanupBatch.set(getWorktreeCleanupId(candidate), { candidate, state: 'queued' });
			}
			this.renderRows();
		};
		try {
			const onProgress = (progress: SessionWorktreeCleanupProgress) => {
				if (generation !== this.cleanupGeneration || this._store.isDisposed) {
					return;
				}
				if (progress.state === 'started') {
					start();
				} else {
					const entry = this.cleanupBatch.get(getWorktreeCleanupId(progress.candidate))!;
					entry.state = progress.state === 'failed' ? 'failed' : 'pending';
					if (progress.state === 'failed') {
						entry.schedulingError = progress.message;
					}
					if (!this.cleanupRenderScheduler.isScheduled()) {
						this.cleanupRenderScheduler.schedule();
					}
				}
			};
			await this.cleanupService.cleanupWorktrees(selected, onProgress);
		} catch (error) {
			if (generation === this.cleanupGeneration) {
				for (const entry of this.cleanupBatch.values()) {
					if (entry.state === 'queued') {
						entry.state = 'failed';
						entry.schedulingError = getErrorMessage(error);
					}
				}
			}
			this.notificationService.error(error);
		} finally {
			if (generation === this.cleanupGeneration && !this._store.isDisposed) {
				this.cleanupRenderScheduler.cancel();
				this.refreshRestoredCleanup = false;
				for (const candidate of selected) {
					if (this.cleanupBatch.get(getWorktreeCleanupId(candidate))?.state === 'pending') {
						this.cleaningSessionIds.set(getWorktreeCleanupId(candidate), Date.now());
					}
				}
				this.renderRows();
				this.isSchedulingCleanup = false;
				if (started) {
					await this.load(false, true);
				}
				if (generation === this.cleanupGeneration && !this._store.isDisposed) {
					this.renderRows();
				}
			}
		}
	}

	private renderAutomaticCleanup(content: HTMLElement): void {
		const section = dom.append(content, dom.$<HTMLDetailsElement>('details.session-worktree-cleanup-automatic'));
		const summary = dom.append(section, dom.$('summary.agent-sessions-interactive.agent-sessions-interactive-bordered'));
		const icon = dom.append(summary, renderIcon(Codicon.settingsGear));
		icon.setAttribute('aria-hidden', 'true');
		dom.append(summary, dom.$('span', undefined, localize('sessionWorktreeCleanup.automaticHeading', "Automatic Cleanup")));
		this.editorDisposables.add(dom.addDisposableListener(section, 'toggle', () => this.updateScrollDimensions()));
		this.renderAutomaticSetting(section, ChatConfiguration.AutoMarkAsDoneMergedSessionsAfterDays,
			localize('sessionWorktreeCleanup.autoMark', "Mark merged sessions as done after"),
			localize('sessionWorktreeCleanup.autoMarkAria', "Automatically mark merged sessions as done"));
		this.renderAutomaticSetting(section, ChatConfiguration.AutoDeleteMarkedAsDoneMergedSessionsAfterDays,
			localize('sessionWorktreeCleanup.autoDelete', "Permanently delete automatically completed sessions after"),
			localize('sessionWorktreeCleanup.autoDeleteAria', "Automatically delete completed merged sessions"));
		this.renderSuggestionSetting(section);
	}

	/**
	 * Renders the toggle that controls whether the storage cleanup suggestion is surfaced. This is
	 * the durable, keyboard reachable equivalent of the suggestion's own "Don't Show Again" button,
	 * so users who only hear the suggestion announced can still turn it off.
	 */
	private renderSuggestionSetting(container: HTMLElement): void {
		const row = dom.append(container, dom.$('.session-worktree-cleanup-setting'));
		const label = localize('sessionWorktreeCleanup.suggestion', "Suggest cleaning up session storage when it grows large");
		const checkbox = this.editorDisposables.add(new Checkbox(label, false, defaultCheckboxStyles));
		row.appendChild(checkbox.domNode);
		dom.append(row, dom.$('span', undefined, label));
		const description = localize(
			'sessionWorktreeCleanup.suggestionDescription',
			"Checked when the Agents window opens and after sessions change, measuring disk usage at most once an hour. A suggestion appears below the Sessions list when at least {0} inactive worktrees are eligible for cleanup or eligible worktrees use at least {1}. Available disk space is also checked every five minutes. If a local worktree's disk has less than 5 GB available, the same suggestion offers cleanup regardless of worktree age or count. Dismissing it hides it until the window reloads.",
			CLEANUP_THRESHOLD_WORKTREES,
			ByteSize.formatSize(CLEANUP_THRESHOLD_BYTES),
		);
		const information = dom.append(row, dom.$('button.session-worktree-cleanup-info', {
			type: 'button',
			'aria-label': localize('sessionWorktreeCleanup.suggestionInfo', "Show storage cleanup suggestion details"),
		}));
		information.appendChild(renderIcon(Codicon.info));
		const informationHover = this.editorDisposables.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), information, description));
		this.editorDisposables.add(dom.addDisposableListener(information, dom.EventType.CLICK, () => informationHover.show(true)));
		const update = () => {
			checkbox.checked = this.configurationService.getValue<boolean>(AGENT_SESSIONS_STORAGE_CLEANUP_SUGGESTION_SETTING) === true;
		};
		update();
		this.editorDisposables.add(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AGENT_SESSIONS_STORAGE_CLEANUP_SUGGESTION_SETTING)) {
				update();
			}
		}));
		this.editorDisposables.add(checkbox.onChange(() => {
			void this.configurationService.updateValue(AGENT_SESSIONS_STORAGE_CLEANUP_SUGGESTION_SETTING, checkbox.checked, ConfigurationTarget.APPLICATION).then(update, error => this.notificationService.error(error));
		}));
	}

	private renderAutomaticSetting(container: HTMLElement, setting: string, label: string, ariaLabel: string): void {
		const row = dom.append(container, dom.$('.session-worktree-cleanup-setting'));
		const checkbox = this.editorDisposables.add(new Checkbox(ariaLabel, false, defaultCheckboxStyles));
		this.automaticCleanupInput ??= checkbox;
		row.appendChild(checkbox.domNode);
		dom.append(row, dom.$('span', undefined, label));
		const days = dom.append(row, dom.$('input')) as HTMLInputElement;
		days.type = 'number';
		days.min = '1';
		days.step = '1';
		days.setAttribute('aria-label', localize('sessionWorktreeCleanup.settingDays', "{0} days", label));
		dom.append(row, dom.$('span', undefined, localize('sessionWorktreeCleanup.daysSuffix', "days")));
		const update = () => {
			const value = this.configurationService.getValue<number>(setting) ?? 0;
			checkbox.checked = value > 0;
			days.disabled = !checkbox.checked;
			days.value = String(value > 0 ? value : 15);
		};
		update();
		this.editorDisposables.add(checkbox.onChange(() => {
			const value = checkbox.checked ? Math.max(1, Number(days.value) || 15) : 0;
			void this.configurationService.updateValue(setting, value, ConfigurationTarget.APPLICATION).then(update, error => this.notificationService.error(error));
		}));
		const saveDays = (normalize: boolean) => {
			if (!checkbox.checked) {
				return;
			}
			const value = Number(days.value);
			if (!Number.isInteger(value) || value < 1) {
				if (!normalize) {
					return;
				}
				days.value = '1';
				void this.configurationService.updateValue(setting, 1, ConfigurationTarget.APPLICATION).then(update, error => this.notificationService.error(error));
				return;
			}
			void this.configurationService.updateValue(setting, value, ConfigurationTarget.APPLICATION).then(update, error => this.notificationService.error(error));
		};
		this.editorDisposables.add(dom.addDisposableListener(days, dom.EventType.INPUT, () => saveDays(false)));
		this.editorDisposables.add(dom.addDisposableListener(days, dom.EventType.CHANGE, () => saveDays(true)));
	}
}
