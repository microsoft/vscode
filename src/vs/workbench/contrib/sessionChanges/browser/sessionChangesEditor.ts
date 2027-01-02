/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionChangesEditor.css';
import { $, append, Dimension } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, observableFromEvent, derivedObservableWithCache, derivedOpts, IObservable, observableSignal, observableValue, transaction } from '../../../../base/common/observable.js';
import { Range } from '../../../../editor/common/core/range.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { URI } from '../../../../base/common/uri.js';
import { IDiffEditor } from '../../../../editor/common/editorCommon.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { createActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { bindContextKey, observableContextKey } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { AbstractEditorWithViewState } from '../../../browser/parts/editor/editorWithViewState.js';
import { ResourceLabel } from '../../../browser/labels.js';
import { IEditorCommandsContext, IEditorOpenContext, IEditorPane } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { MultiDiffEditorWidget } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.js';
import { MultiDiffEditorViewModel } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorViewModel.js';
import { IMultiDiffEditorLayoutDebugState, IMultiDiffEditorViewState } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorWidgetImpl.js';
import { MultiDiffEditorLogger } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorLogging.js';
import { DiffEditorViewMode, IDiffEditorOptions } from '../../../../editor/common/config/editorOptions.js';
import { IMultiDiffEditorOptions } from '../../../../editor/common/multiDiffEditor.js';
import { ITextResourceConfigurationService } from '../../../../editor/common/services/textResourceConfiguration.js';
import { IResourceLabel, IWorkbenchUIElementFactory, MultiDiffEditorItemLabelKind } from '../../../../editor/browser/widget/multiDiffEditor/workbenchUIElementFactory.js';
import { Menus } from '../../sessions/browser/menus.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../services/sessions/browser/sessionsHostLayoutService.js';
import { ActiveSessionContextKeys, SessionChangesEditorFileListContext } from '../../sessions/common/changes.js';
import { getWindowHost, ISessionHost, ISessionHostService, SessionHostKind } from '../../../services/sessions/browser/sessionHost.js';
import { ISessionsManagementService } from '../../sessions/common/sessionsManagement.js';
import { SessionChangesEditorDrawsHeaderContext } from '../../sessions/common/contextkeys.js';
import { getChangesEditorChanges, observeChangesEditorChat } from './changesMultiDiffSourceResolver.js';
import { IChangesEditorScope, IChangesSessionScope, IChangesViewService } from '../../sessions/common/changesViewService.js';
import { ChangesActionsBar, createChangesEditorScope, IChangesEditorPane } from './changesView.js';
import { SessionChangesEditorInput } from './sessionChangesEditorInput.js';
import { ISessionChangesService } from './sessionChangesService.js';
import { ISessionFileChange, ISession } from '../../../services/sessions/common/session.js';
import { isEqual } from '../../../../base/common/resources.js';
import { IAction } from '../../../../base/common/actions.js';
import { IActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IActionViewItem } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { MenuItemAction } from '../../../../platform/actions/common/actions.js';
import { CheckboxActionViewItem } from '../../../../base/browser/ui/toggle/toggle.js';
import { defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IEditorProgressService } from '../../../../platform/progress/common/progress.js';
import { localize } from '../../../../nls.js';
import { findChangesEditorFileChange, getChangesEditorFileResource, getChangesEditorFileStats } from './changesEditorLabels.js';
import { IDiffEditorOptionsService } from '../../../services/editor/common/diffEditorOptionsService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { bindMultiDiffEditorFileListContextKeys, MultiDiffEditorFileListEnabledContext, MultiDiffEditorFileListViewMode, observableMultiDiffEditorFileListHidden, observableMultiDiffEditorFileListPosition, observableMultiDiffEditorFileListViewMode, observableWorkbenchMultiDiffEditorVariant, sortMultiDiffEditorFileListItems, toggleMultiDiffEditorFileList } from '../../multiDiffEditor/common/multiDiffEditor.js';
import { MultiDiffEditorWithFileListWidget } from '../../multiDiffEditor/browser/multiDiffEditorWithFileListWidget.js';
import { MultiDiffEditorInput } from '../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { MultiDiffEditorItem } from '../../multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { IMultiDiffEditorWidgetOptions } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorOptions.js';
import { ChangesEmptyState } from './changesEmptyState.js';
import { IDiffEditorViewModeOwner } from '../../../browser/parts/editor/diffEditorCommandsService.js';
import { SessionScopeContextKeys } from './sessionActionsHost.js';

const HEADER_HEIGHT = 35;

/**
 * Optimizes the embedded diffs for the narrow Agents window panel while
 * preserving the multi-diff editor's expandable unchanged-region widgets.
 */
const CHANGES_DIFF_EDITOR_OPTIONS: IDiffEditorOptions = {
	folding: false,
	lineNumbersMinChars: 3,
};

const CHANGES_LIST_BOTTOM_PADDING_PX = 24;

interface IOutgoingChangesContent extends IDisposable {
	readonly input: SessionChangesEditorInput;
	readonly retention: IDisposable;
}

/** How long setting an input waits for the changes of its session to load before resolving its diffs. */
const INCOMING_CHANGES_LOAD_WAIT_MS = 1000;
const CHANGES_LOADING_PROGRESS_DELAY_MS = 200;
export class SessionChangesUIElementFactory implements IWorkbenchUIElementFactory {

	constructor(
		private readonly changesObs: IObservable<readonly ISessionFileChange[]>,
		private readonly scope: IChangesSessionScope,
		private readonly editor: SessionChangesEditor,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
	) { }

	createResourceLabel(element: HTMLElement, kind: MultiDiffEditorItemLabelKind, accessoryContainer: HTMLElement): IResourceLabel {
		const label = this.instantiationService.createInstance(ResourceLabel, element, {});
		const showDiffStats = kind === MultiDiffEditorItemLabelKind.Primary;
		return new SessionChangesResourceLabel(label, accessoryContainer, showDiffStats, this.changesObs);
	}

	handleHeaderMiddleClick(resource: URI): boolean {
		if (this.scope.changes.changesetObs.get()?.capabilities?.review !== true) {
			return false;
		}

		// `changesObs` can retain a stale row during a session switch; validate against the scope's changeset.
		if (!getChangesEditorFileStats(resource, this.scope.changes.changesObs.get())) {
			return false;
		}

		void this.commandService.executeCommand(CHANGESET_REVIEW_ACTION_ID, resource, { session: this.scope.session.get(), editor: this.editor } satisfies IChangesEditorFileActionContext);
		return true;
	}

	createToolbarActionViewItem(action: IAction, options: IActionViewItemOptions): IActionViewItem | undefined {
		const target = this.getToolbarActionTarget(action);
		if (target.id === CHANGESET_REVIEW_ACTION_ID && target instanceof MenuItemAction) {
			return this.instantiationService.createInstance(ChangesetReviewActionViewItem, target, options);
		}
		return target !== action ? createActionViewItem(this.instantiationService, target, options) : undefined;
	}

	/**
	 * The actions of the toolbar of each file run with the file, then the session and editor it shows in,
	 * `{ session, editor }`, so that they act on the session of this Changes editor, in whichever window it shows.
	 */
	private getToolbarActionTarget(action: IAction): IAction {
		if (!(action instanceof MenuItemAction)) {
			return action;
		}
		const { scope, editor } = this;
		const target: MenuItemAction = Object.create(action);
		target.run = (...args: unknown[]) => action.run(...args, { session: scope.session.get(), editor } satisfies IChangesEditorFileActionContext);
		return target;
	}

	openDiffEditor(original: URI, modified: URI): void {
		void this.editorService.openEditor({
			original: { resource: original },
			modified: { resource: modified },
			options: { pinned: true },
		});
	}
}

class SessionChangesResourceLabel extends Disposable implements IResourceLabel {

	private readonly resource = observableValue<URI | undefined>(this, undefined);

	constructor(
		private readonly label: ResourceLabel,
		accessoryContainer: HTMLElement,
		showDiffStats: boolean,
		changesObs: IObservable<readonly ISessionFileChange[]>,
	) {
		super();
		this._register(label);

		if (showDiffStats) {
			accessoryContainer.classList.add('session-changes-file-stats');
			const added = append(accessoryContainer, $('.working-set-lines-added'));
			const removed = append(accessoryContainer, $('.working-set-lines-removed'));
			added.setAttribute('aria-hidden', 'true');
			removed.setAttribute('aria-hidden', 'true');

			this._register(autorun(reader => {
				const resource = this.resource.read(reader);
				const stats = resource
					? getChangesEditorFileStats(resource, changesObs.read(reader))
					: undefined;
				accessoryContainer.style.display = stats ? '' : 'none';
				if (stats) {
					added.textContent = `+${stats.insertions}`;
					removed.textContent = `-${stats.deletions}`;
					accessoryContainer.setAttribute('aria-label', localize('sessionChangesEditor.fileCounts', '{0} lines added, {1} lines removed', stats.insertions, stats.deletions));
				} else {
					added.textContent = '';
					removed.textContent = '';
					accessoryContainer.removeAttribute('aria-label');
				}
			}));
		}
	}

	setUri(uri: URI | undefined, options: { strikethrough?: boolean } = {}): void {
		if (!uri) {
			this.label.element.clear();
		} else {
			this.label.element.setFile(uri, { strikethrough: options.strikethrough });
		}
		this.resource.set(uri, undefined);
	}
}

function getMultiDiffResourceUri(resource: MultiDiffEditorItem): URI {
	return (resource.modifiedUri ?? resource.originalUri)!;
}

type MultiDiffResourceOrder = (resources: readonly MultiDiffEditorItem[]) => readonly MultiDiffEditorItem[];

const fileListResourceOrders: Record<MultiDiffEditorFileListViewMode, MultiDiffResourceOrder> = {
	list: resources => sortMultiDiffEditorFileListItems(resources, getMultiDiffResourceUri, 'list'),
	tree: resources => sortMultiDiffEditorFileListItems(resources, getMultiDiffResourceUri, 'tree'),
};

/**
 * Changes editor for the Agents window: a "Branch Changes" versions dropdown and
 * diff stats header sitting above an embedded multi-diff editor showing the
 * session's file diffs.
 */
export class SessionChangesEditor extends AbstractEditorWithViewState<IMultiDiffEditorViewState> implements IDiffEditorViewModeOwner, IChangesEditorPane {

	static readonly ID = SessionChangesEditorInput.EDITOR_ID;

	private widget: MultiDiffEditorWidget | undefined;
	private fileListWidget: MultiDiffEditorWithFileListWidget | undefined;
	/** Whether the host of this editor enables the changed files list, see {@link SessionChangesEditorFileListContext}. */
	private fileListAvailable: IObservable<boolean> | undefined;
	/** Diff order matching the embedded file list while the host enables it, or `undefined` to keep the source's order. */
	private _fileListResourceOrder: IObservable<MultiDiffResourceOrder | undefined> | undefined;
	private readonly _inputResourceOrder = this._register(new MutableDisposable());
	private viewModel: MultiDiffEditorViewModel | undefined;
	get hasViewModel(): boolean { return this.viewModel !== undefined; }
	private bodyContainer: HTMLElement | undefined;
	private emptyState: ChangesEmptyState | undefined;

	override get scopedContextKeyService(): IContextKeyService | undefined {
		return this.widget?.getContextKeyService();
	}

	/** Whether the editor part draws this editor's header, as the Agents window's desktop layout does, instead of this editor. */
	private _headerInEditorPart = false;
	private _scopedInstantiationService: IInstantiationService | undefined;

	/** Session, and chat if it names one, whose changes this editor is currently showing (from its input). */
	private readonly _inputChangesSource = observableValue<{ readonly session: URI; readonly chat: URI | undefined } | undefined>(this, undefined);

	/**
	 * Changes for this editor's own session, and chat if it names one, as its multi-diff shows them: so a stale row does
	 * not pick up the counts of another session or chat, whichever is active or has focus.
	 */
	private readonly _inputChangesObs = derived(this, reader => {
		const input = this._inputChangesSource.read(reader);
		return input ? getChangesEditorChanges(this, this.changesViewService, this.sessionHostService, this.sessionsManagementService, input.session, input.chat) : undefined;
	});
	private readonly _scopedChangesObs = derivedObservableWithCache<readonly ISessionFileChange[]>(this, (reader, lastValue) => {
		return this._inputChangesObs.read(reader)?.changes.read(reader) ?? lastValue ?? [];
	});
	private readonly _inputChangesLoadingObs = derived(this, reader => !!this._inputChangesSource.read(reader)?.chat && (this._inputChangesObs.read(reader)?.loading.read(reader) ?? false));
	readonly shownSession = derivedOpts<URI | undefined>({ owner: this, equalsFn: isEqual }, reader => this._inputChangesSource.read(reader)?.session);
	/** The file of the diff the user is looking at (see {@link MultiDiffEditorWidget.currentDiffItem}), as the Changes view names it. */
	readonly currentFile = derivedOpts<URI | undefined>({ owner: this, equalsFn: isEqual }, reader => {
		const item = this.widget?.currentDiffItem.read(reader);
		const resource = item?.modifiedUri ?? item?.originalUri;
		const change = resource && findChangesEditorFileChange(resource, this._scopedChangesObs.read(reader));
		return change ? getChangesEditorFileResource(change) : undefined;
	});
	/**
	 * Whether the changes of the input are still loading, during which the changes service reports none or those of before:
	 * of the chat it names, else of its session while it is the active session, as long as the header's summary keeps the
	 * summary of before.
	 */
	private readonly _inputChangesPendingLoadObs = derived(this, reader => {
		const source = this._inputChangesSource.read(reader);
		if (!source) {
			return false;
		}
		return source.chat
			? this._inputChangesLoadingObs.read(reader)
			: isEqual(this.changesViewService.activeSessionResourceObs.read(reader), source.session) && this.changesViewService.activeSessionLoadingObs.read(reader);
	});
	/** The multi-diff input of the view model the editor shows. */
	private readonly _shownMultiDiffInput = observableValue<MultiDiffEditorInput | undefined>(this, undefined);
	/**
	 * Whether the diffs of the changes of the input are still resolving: the multi-diff keeps the documents it shows until
	 * those of all the changes resolved or failed to, then its view model computes their diffs.
	 */
	private readonly _diffsResolvingObs = derived(this, reader => {
		const viewModel = this.widget?.viewModel.read(reader);
		return !!viewModel && ((this._shownMultiDiffInput.read(reader)?.isResolvingDocuments.read(reader) ?? false) || viewModel.isLoading.read(reader));
	});
	/** Whether the editor shows no diffs while those of the changes of the input are still resolving. */
	private readonly _inputDiffsResolvingObs = derived(this, reader => this._diffsResolvingObs.read(reader) && this.widget?.viewModel.read(reader)?.items.read(reader).length === 0);
	/** The input whose diffs this editor resolves to show instead of those of another input, which it no longer shows. */
	private readonly _resolvingInput = observableValue<SessionChangesEditorInput | undefined>(this, undefined);
	/**
	 * Counts the inputs set and cleared, so that only the resolve of the latest one shows its diffs and ends
	 * {@link _resolvingInput}: an earlier resolve of the same input, set again since, must not.
	 */
	private _inputGeneration = 0;
	/**
	 * Whether this editor does not show the changes of its input yet: while it resolves the diffs of an input it switched
	 * to, while those changes load, or while their diffs resolve. Meanwhile it shows its progress, neither diffs of other
	 * changes nor that there are none.
	 */
	private readonly _changesPendingObs = derived(this, reader => !!this._resolvingInput.read(reader) || this._inputChangesPendingLoadObs.read(reader) || this._inputDiffsResolvingObs.read(reader));

	private readonly _hasInput = observableValue(this, false);
	/**
	 * Signals when this editor shows its progress again, as the latest of its editor group, while its changes are pending:
	 * when an input is set, as the group stops the progress once the input becomes its active editor, and once it is set,
	 * as the group stops the progress it showed while setting it.
	 */
	private readonly _showProgressAgain = observableSignal(this);
	private readonly _paneVisible = observableValue(this, false);
	/** Whether the editor shows its empty state, during which it hides the changed files list. */
	private readonly _showsEmptyState = observableValue(this, false);
	/**
	 * The chat this editor shows the changes of while it has its input, whose changes it keeps observed though no window
	 * shows its session: also while the pane is hidden, so its diffs and their view state stay as they are.
	 */
	private readonly _observedChatSource = derivedOpts<{ readonly session: URI; readonly chat: URI } | undefined>({
		owner: this,
		equalsFn: (a, b) => a === b || (!!a && !!b && isEqual(a.session, b.session) && isEqual(a.chat, b.chat)),
	}, reader => {
		const source = this._inputChangesSource.read(reader);
		return source?.chat && this._hasInput.read(reader) ? { session: source.session, chat: source.chat } : undefined;
	});

	/** Deferred focus request awaiting the active diff editor to be rendered. */
	private readonly _pendingFocus = this._register(new MutableDisposable());
	private readonly _pendingReveal = this._register(new MutableDisposable());
	/** Defers resolving the multi-diff while the editor part is hidden (desktop detail-only). */
	private readonly _pendingResolve = this._register(new MutableDisposable());
	/**
	 * Keeps the cleared input's diffs on screen in case the same input is set again, such as to reload it. Editor panes
	 * clear the input right before setting the next one; if another input or none follows, the diffs are dropped.
	 */
	private readonly _outgoingContent = this._register(new MutableDisposable<IOutgoingChangesContent>());

	private readonly _logger: MultiDiffEditorLogger;
	private _scopeInstance: IChangesSessionScope | undefined;
	private get _scope(): IChangesSessionScope {
		return this._scopeInstance ??= createChangesEditorScope(this.changesViewService, this.sessionsManagementService, this.sessionHost, this._inputChangesSource, this.followsInputSession);
	}

	/** Whether it follows the session of its input, as in an editor window, and acts on the chat of its diffs. */
	readonly followsInputSession: boolean;

	/** The session whose changes it shows, and those changes. */
	get changesScope(): IChangesSessionScope {
		return this._scope;
	}

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storageService: IStorageService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ITextResourceConfigurationService textResourceConfigurationService: ITextResourceConfigurationService,
		@IEditorService editorService: IEditorService,
		@IEditorGroupsService editorGroupService: IEditorGroupsService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IChangesViewService private readonly changesViewService: IChangesViewService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@ISessionsHostLayoutService private readonly hostLayoutService: ISessionsHostLayoutService,
		@ISessionChangesService private readonly sessionChangesService: ISessionChangesService,
		@IDiffEditorOptionsService private readonly diffEditorOptionsService: IDiffEditorOptionsService,
		@ILogService logService: ILogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IActionViewItemService private readonly actionViewItemService: IActionViewItemService,
		@ISessionHostService private readonly sessionHostService: ISessionHostService,
		@ISessionHost private readonly sessionHost: ISessionHost,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IEditorProgressService private readonly editorProgressService: IEditorProgressService,
	) {
		super(
			SessionChangesEditor.ID,
			group,
			'sessionChangesEditorViewState',
			telemetryService,
			instantiationService,
			storageService,
			textResourceConfigurationService,
			themeService,
			editorService,
			editorGroupService,
		);

		// Floating editors inherit the main host, but must not act on a different session after it switches.
		this.followsInputSession = !!hostLayoutService.editorsBindSessionContext
			|| (group.windowId !== mainWindow.vscodeWindowId && getWindowHost(this.sessionHost).kind === SessionHostKind.MainWindow);
		this._logger = this._register(new MultiDiffEditorLogger(logService));

		this._register(autorun(reader => {
			const source = this._observedChatSource.read(reader);
			if (source) {
				reader.store.add(observeChangesEditorChat(this.sessionsManagementService, source.session, source.chat));
			}
		}));
	}

	protected override createEditor(parent: HTMLElement): void {
		const root = append(parent, $('.session-changes-editor'));

		const scopedContextKeyService = this._register(this.contextKeyService.createScoped(root));
		this._register(bindContextKey(ActiveSessionContextKeys.HasGitRepository, scopedContextKeyService, reader =>
			this._scope.changes.hasGitRepositoryObs.read(reader)));
		const scopedInstantiationService = this._register(this.instantiationService.createChild(
			new ServiceCollection([IContextKeyService, scopedContextKeyService], [IChangesEditorScope, { _serviceBrand: undefined, scope: this._scope, changesPendingObs: this._changesPendingObs } satisfies IChangesEditorScope])));
		this._scopedInstantiationService = scopedInstantiationService;
		if (this.followsInputSession) {
			// The keys of its session, for the actions of its header and of its files: the window binds none for the sessions its
			// editors show.
			this._register(this.instantiationService.createInstance(SessionScopeContextKeys, this._scope, { contextKeyService: scopedContextKeyService }));
		}
		if (this.hostLayoutService.editorsBindSessionContext) {
			root.classList.add('offers-header-actions');
		}

		// In the Agents window's desktop layout, the header (Branch Changes dropdown, diff stats and primary
		// actions) is hosted by the editor part's full-width header instead of inside
		// this editor, so it spans the editor content and the docked detail panel.
		this._headerInEditorPart = this.hostLayoutService.editorPartDrawsEditorHeaders ?? this.hostLayoutService.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop;
		if (!this._headerInEditorPart) {
			SessionChangesEditorDrawsHeaderContext.bindTo(scopedContextKeyService).set(true);
			const header = append(root, $('.session-changes-editor-header'));
			const left = append(header, $('.session-changes-editor-header-left'));
			const right = append(header, $('.session-changes-editor-header-right'));
			this._register(this._buildHeaderToolbars(left, right, scopedInstantiationService));
		}

		this.bodyContainer = append(root, $('.session-changes-editor-body'));

		// Create the widget in the editor-pane context (not the deeper scoped one)
		// so its own multiDiffEditor* context keys (all-collapsed, render-side-by-side)
		// are visible to the EditorTitle menu that drives the collapse/expand-all and
		// inline-view toggle actions.
		// Where the editor draws its header itself and binds the keys of its session, in its own context instead, which its header
		// and the toolbars of its files read.
		const paneInstantiationService = this._register(this.instantiationService.createChild(
			new ServiceCollection([IContextKeyService, this.followsInputSession ? scopedContextKeyService : this.contextKeyService])));
		const variant = observableWorkbenchMultiDiffEditorVariant(this, this.configurationService);
		// The changed files list shows beside the diffs when the host enables it, unless the user hides it with Toggle Files.
		this.fileListWidget = this._register(this.createFileListWidget(
			paneInstantiationService,
			paneInstantiationService.createInstance(SessionChangesUIElementFactory, this._scopedChangesObs, this._scope, this),
			{
				variant: variant.get(),
				diffEditorOptions: CHANGES_DIFF_EDITOR_OPTIONS,
			},
		));
		this.widget = this.fileListWidget.multiDiffEditorWidget;
		if (this.hostLayoutService.editorsBindSessionContext) {
			// The layout of the active diff, for the Diff View of its header, which reads its own context, not that of its diffs
			const widget = this.widget;
			const activeControl = observableFromEvent(this, widget.onDidChangeActiveControl, () => widget.getActiveControl());
			this._register(bindContextKey(EditorContextKeys.diffEditorAutomaticRenderSideBySide, scopedContextKeyService, reader => activeControl.read(reader)?.renderSideBySideInAutomaticMode.read(reader) ?? true));
			this._register(bindContextKey(EditorContextKeys.diffEditorTemporaryInlineMode, scopedContextKeyService, reader => activeControl.read(reader)?.temporaryInlineMode.read(reader) ?? false));
		}
		const fileListWidget = this.fileListWidget;
		this._register(autorun(reader => this.bodyContainer?.classList.toggle('file-list-visible', fileListWidget.isFileListVisible.read(reader))));
		this._register(autorun(reader => this.widget?.setVariant(variant.read(reader))));
		this._register(this.widget.onDidChangeActiveControl(() => this._onDidChangeControl.fire()));
		this.widget.setPaddingBottom(CHANGES_LIST_BOTTOM_PADDING_PX);
		const emptyState = append(this.bodyContainer, $('.session-changes-editor-empty-state'));
		this.emptyState = this._register(scopedInstantiationService.createInstance(ChangesEmptyState, emptyState));
		this._register(autorun(reader => {
			const model = this.widget?.viewModel.read(reader);
			const empty = !!model && !model.isLoading.read(reader) && model.items.read(reader).length === 0 && !this._changesPendingObs.read(reader);
			emptyState.hidden = !empty;
			if (empty && !this._showsEmptyState.read(undefined) && fileListWidget.hasFileListFocus()) {
				this.emptyState?.focus();
			}
			this._showsEmptyState.set(empty, undefined);
			this.bodyContainer?.classList.toggle('has-empty-state', empty);
			if (empty) {
				this.emptyState?.layout();
			}
		}));
		const loadingProgress = this._register(new MutableDisposable());
		const loadingEnd = this._register(new MutableDisposable());
		let loadingSince: number | undefined;
		this._register(autorun(reader => {
			const pending = this._changesPendingObs.read(reader);
			const visible = this._paneVisible.read(reader);
			this.bodyContainer?.classList.toggle('changes-loading', pending);
			// Also while it keeps the diffs of before, such as of another changeset or base branch, until these replace them.
			const loading = pending || this._diffsResolvingObs.read(reader);
			this._showProgressAgain.read(reader);
			if (loading && visible) {
				loadingEnd.clear();
				loadingSince ??= Date.now();
				// Shown before the previous progress is done, so that the progress does not stop meanwhile, and only
				// after what remains of the delay, so that it shows again right away once it showed.
				const remainingDelay = CHANGES_LOADING_PROGRESS_DELAY_MS - (Date.now() - loadingSince);
				const progress = this.editorProgressService.show(true, remainingDelay > 0 ? remainingDelay : undefined);
				loadingProgress.value = toDisposable(() => progress.done());
			} else {
				loadingProgress.clear();
				if (!visible) {
					loadingEnd.clear();
					loadingSince = undefined;
				} else if (loadingSince !== undefined && !loadingEnd.value) {
					// Its group clears the input right before it sets the next one, whose changes may be pending as well.
					loadingEnd.value = disposableTimeout(() => loadingSince = undefined, 0);
				}
			}
		}));
		this._register(autorun(reader => {
			this.widget?.setDiffLayoutOptions(
				this.diffEditorOptionsService.viewMode.read(reader),
				this.diffEditorOptionsService.diffEditorWordWrap.read(reader),
			);
		}));
	}

	private createFileListWidget(instantiationService: IInstantiationService, uiElementFactory: IWorkbenchUIElementFactory, widgetOptions: IMultiDiffEditorWidgetOptions): MultiDiffEditorWithFileListWidget {
		const fileListAvailable = this.fileListAvailable = this.hostLayoutService.editorsBindSessionContext
			? constObservable(true)
			: observableContextKey<boolean>(SessionChangesEditorFileListContext.key, this.contextKeyService).map(this, enabled => !!enabled);
		const fileListHidden = observableMultiDiffEditorFileListHidden(this, this.storageService, this._store);
		const fileListVisible = derived(this, reader => fileListAvailable.read(reader) && !fileListHidden.read(reader));
		const fileListViewMode = observableMultiDiffEditorFileListViewMode(this, this.storageService, this._store);
		const fileListPosition = observableMultiDiffEditorFileListPosition(this, this.storageService, this._store);
		this._fileListResourceOrder = derived(this, reader =>
			fileListAvailable.read(reader) ? fileListResourceOrders[fileListViewMode.read(reader)] : undefined
		);
		this._register(bindMultiDiffEditorFileListContextKeys(this.contextKeyService, this._paneVisible, {
			available: fileListAvailable,
			visible: fileListVisible,
			viewMode: fileListViewMode,
			position: fileListPosition,
		}));
		// Without changes, the list would only frame the empty state, which then shows as it does with the list hidden. Toggle
		// Details keeps the user's choice, which applies again once there are changes.
		const fileListShown = derived(this, reader => fileListVisible.read(reader) && !this._showsEmptyState.read(reader));
		return instantiationService.createInstance(MultiDiffEditorWithFileListWidget, this.bodyContainer!, uiElementFactory, widgetOptions, fileListShown, fileListViewMode, fileListPosition);
	}

	/** Moves focus into the changed files list, showing it first when hidden. Does nothing unless the host enables the list. */
	focusFileList(): void {
		if (!this.fileListAvailable?.get()) {
			return;
		}
		if (!MultiDiffEditorFileListEnabledContext.getValue(this.contextKeyService)) {
			toggleMultiDiffEditorFileList(this.storageService);
		}
		this.fileListWidget?.focusFileList();
	}

	/**
	 * Resolves the diff editor and code editor showing the given file, mirroring
	 * {@link MultiDiffEditor.tryGetCodeEditor} so file-toolbar actions can operate
	 * on this editor and the plain multi-diff editor uniformly.
	 */
	tryGetCodeEditor(resource: URI): { diffEditor: IDiffEditor; editor: ICodeEditor } | undefined {
		return this.widget?.tryGetCodeEditor(resource);
	}

	getLayoutDebugState(): IObservable<IMultiDiffEditorLayoutDebugState> {
		return this.widget!.getLayoutDebugState();
	}

	override getControl(): IDiffEditor | undefined {
		return this.widget?.getActiveControl();
	}

	override getActionViewItem(action: IAction, options: IActionViewItemOptions): IActionViewItem | undefined {
		const provider = this.actionViewItemService.lookUp(Menus.SessionsEditorTitle, action.id);
		return provider?.(action, options, this.scopedInstantiationService ?? this.instantiationService, this.window.vscodeWindowId)
			?? super.getActionViewItem(action, options);
	}

	setDiffEditorViewMode(mode: DiffEditorViewMode): void {
		this.diffEditorOptionsService.setViewMode(mode);
		if (mode === 'automatic') {
			this.resetDiffEditorWidthBasedLayout();
		}
	}

	toggleDiffEditorRenderSideBySide(): void {
		this.diffEditorOptionsService.toggleRenderSideBySide();
	}

	resetDiffEditorWidthBasedLayout(): void {
		this.widget?.resetWidthBasedLayout();
	}

	/** Creates the mobile-layout internal header toolbars. */
	private _buildHeaderToolbars(left: HTMLElement, right: HTMLElement, instantiationService: IInstantiationService): IDisposable {
		const store = new DisposableStore();

		// The consolidated changes picker renders as the leading header menu;
		// its custom action view item resolves globally via IActionViewItemService.
		store.add(instantiationService.createInstance(MenuWorkbenchToolBar, left, Menus.SessionsEditorHeaderPrimary, {
			menuOptions: { shouldForwardArgs: true },
		}));

		// Create Pull Request (and related) actions render on the right of the header row.
		const operations = this.hostLayoutService.editorsBindSessionContext ? append(right, $('.session-changes-editor-header-operations')) : right;
		store.add(instantiationService.createInstance(ChangesActionsBar, operations, this._scope, new Set<string>(), undefined));

		// Where no editor part offers them, the diff actions of the header row of the Agents window follow, with its More Actions.
		if (this.hostLayoutService.editorsBindSessionContext) {
			const actions = store.add(instantiationService.createInstance(MenuWorkbenchToolBar, append(right, $('.session-changes-editor-header-actions')), Menus.SessionsEditorHeaderSecondary, {
				menuOptions: { shouldForwardArgs: true },
			}));
			actions.context = { groupId: this.group.id } satisfies IEditorCommandsContext;
		}

		return store;
	}

	get scopedInstantiationService(): IInstantiationService | undefined {
		return this._headerInEditorPart ? this._scopedInstantiationService : undefined;
	}

	override async setInput(input: SessionChangesEditorInput, options: IMultiDiffEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		this._showProgressAgain.trigger(undefined);
		try {
			await this._setInput(input, options, context, token);
		} finally {
			this._showProgressAgain.trigger(undefined);
		}
	}

	private async _setInput(input: SessionChangesEditorInput, options: IMultiDiffEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		const generation = ++this._inputGeneration;
		if (!this._adoptOutgoingContent(input)) {
			// Diffs of other changes must not show under the header of these, so show none until these resolve.
			transaction(tx => {
				this._releaseOutgoingContent(true);
				this._resolvingInput.set(input, tx);
			});
		}
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}
		const sessionResource = this.sessionChangesService.getSessionResource(input.multiDiffSource);
		transaction(tx => {
			this._inputChangesSource.set(sessionResource ? { session: sessionResource, chat: this.sessionChangesService.getChatResource(input.multiDiffSource) } : undefined, tx);
			this._hasInput.set(true, tx);
		});
		this._pendingResolve.clear();
		// Only the main editor part hides with the main window's layout; other editor parts, such as of chat windows, show.
		// A layout can also show the editors of a main editor part it reports hidden, such as the Agents window docking them beside the chat.
		const inMainEditorPart = this.editorGroupService.getPart(this.group) === this.editorGroupService.mainPart;
		if (inMainEditorPart && !this.layoutService.isVisible(Parts.EDITOR_PART, mainWindow) && !this.getContainer()?.checkVisibility()) {
			this._logger.log('changes editor set input deferred, editor part hidden', { session: sessionResource });
			// The operation token is cancelled once setInput returns, so the deferred resolve owns its own.
			// It is cancelled only when the input is cleared or replaced, not when the resolve fires.
			const cts = new CancellationTokenSource();
			const store = new DisposableStore();
			store.add(toDisposable(() => cts.dispose(true)));
			store.add(Event.once(Event.filter(this.layoutService.onDidChangePartVisibility, e => e.partId === Parts.EDITOR_PART && e.visible))(() => {
				this._resolveInput(input, generation, options, context, cts.token).catch(onUnexpectedError);
			}));
			this._pendingResolve.value = store;
			this._releaseOutgoingContent(true);
			return;
		}
		await this._resolveInput(input, generation, options, context, token);
	}

	private async _resolveInput(input: SessionChangesEditorInput, generation: number, options: IMultiDiffEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		const isCurrent = () => !token.isCancellationRequested && generation === this._inputGeneration && this.input === input;
		try {
			await this._doResolveInput(input, isCurrent, options, context, token);
		} finally {
			// Once shown, or failed to show; a newer input, or the same input set again, owns the state otherwise.
			if (generation === this._inputGeneration) {
				this._resolvingInput.set(undefined, undefined);
			}
		}
	}

	private async _doResolveInput(input: SessionChangesEditorInput, isCurrent: () => boolean, options: IMultiDiffEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		const sessionResource = this.sessionChangesService.getSessionResource(input.multiDiffSource);
		if (this._inputChangesPendingLoadObs.get()) {
			this._logger.log('changes editor set input waiting for changes to load', { session: sessionResource });
			const loaded = await this._whenInputChangesLoaded(token);
			if (!isCurrent()) {
				return;
			}
			if (!loaded) {
				this._releaseOutgoingContent(true);
			}
		}

		// Order diffs like the embedded file list whenever this host enables it, so the two panes never disagree.
		const fileListResourceOrder = this._fileListResourceOrder;
		this._inputResourceOrder.value = fileListResourceOrder
			? autorun(reader => input.setResourceOrder(fileListResourceOrder.read(reader)))
			: undefined;

		let viewModel: MultiDiffEditorViewModel | undefined;
		while (!viewModel) {
			try {
				viewModel = await input.getViewModel();
			} catch (error) {
				if (!isCancellationError(error)) {
					throw error;
				}
				// What the input resolved was let go of meanwhile: resolve it again while it is still to show
				if (!isCurrent() || input.isDisposed()) {
					return;
				}
			}
		}
		if (!isCurrent()) {
			return;
		}
		this.viewModel = viewModel;

		// Apply the model and any restored view state together so the widget's
		// automatic first-change navigation sees the restored active item instead
		// of navigating to (and focusing) the first file.
		const viewState = this.loadEditorViewState(input, context);
		this._logger.log('changes editor set input', {
			session: this.sessionChangesService.getSessionResource(input.multiDiffSource),
			preserveFocus: !!options?.preserveFocus,
			hasPersistedViewState: !!viewState,
		});
		this._shownMultiDiffInput.set(input.multiDiffInput, undefined);
		this.widget?.setViewModel(viewModel, { preserveFocus: options?.preserveFocus, viewState });
		this._releaseOutgoingContent(false);
		this._applyOptions(options);
	}

	/**
	 * Resolves `true` once the changes of the input stop loading (see {@link _inputChangesPendingLoadObs}),
	 * or `false` when `token` is cancelled or loading takes longer than {@link INCOMING_CHANGES_LOAD_WAIT_MS}.
	 * Resolving the view model only afterwards makes it wait for the loaded changes' documents instead of
	 * resolving empty.
	 */
	private async _whenInputChangesLoaded(token: CancellationToken): Promise<boolean> {
		const store = new DisposableStore();
		try {
			return await new Promise<boolean>(resolve => {
				store.add(token.onCancellationRequested(() => resolve(false)));
				disposableTimeout(() => resolve(false), INCOMING_CHANGES_LOAD_WAIT_MS, store);
				store.add(autorun(reader => {
					if (!this._inputChangesPendingLoadObs.read(reader)) {
						resolve(true);
					}
				}));
			});
		} finally {
			store.dispose();
		}
	}

	protected override setEditorVisible(visible: boolean): void {
		// The Changes editor can be backgrounded without being cleared or closed
		// (e.g. switching sessions makes another editor active, or the detail panel
		// switches to Files). Persist its view state on hide so collapsed/scroll
		// state survives regardless of the close/open ordering.
		if (!visible) {
			this._pendingFocus.clear();
			this._logger.log('changes editor hidden, saving view state');
			this.saveCurrentEditorViewState();
		}
		this._paneVisible.set(visible, undefined);
		this.fileListWidget?.setVisible(visible);
		super.setEditorVisible(visible);
	}

	protected override computeEditorViewState(_resource: URI): IMultiDiffEditorViewState | undefined {
		if (!this.viewModel) {
			this._logger.log('skipped computing view state, no view model loaded');
			return undefined; // nothing loaded: don't overwrite a saved state with an empty snapshot
		}
		return this.widget?.getViewState();
	}

	protected override tracksEditorViewState(input: EditorInput): boolean {
		return input instanceof SessionChangesEditorInput;
	}

	protected override tracksDisposedEditorViewState(): boolean {
		// The Changes editor is recreated from its per-session resource (e.g. when
		// switching sessions closes/disposes the tab), so keep the view state around
		// after the input is disposed and restore it when the editor reopens.
		return true;
	}

	protected override toEditorViewStateResource(input: EditorInput): URI | undefined {
		return input instanceof SessionChangesEditorInput ? input.multiDiffSource : undefined;
	}

	collapseAllDiffs(): void {
		this.viewModel?.collapseAll();
	}

	expandAllDiffs(): void {
		this.viewModel?.expandAll();
	}

	public collapse(resource: URI): void {
		const item = this.viewModel?.items.read(undefined)
			.find(i => isEqual(i.modifiedUri, resource) || isEqual(i.originalUri, resource));
		if (!item) {
			return;
		}

		this.viewModel?.collapse(item);
	}

	public expand(resource: URI): void {
		const item = this.viewModel?.items.read(undefined)
			.find(i => isEqual(i.modifiedUri, resource) || isEqual(i.originalUri, resource));
		if (!item) {
			return;
		}

		this.viewModel?.expand(item);
	}


	override setOptions(options: IMultiDiffEditorOptions | undefined): void {
		this._applyOptions(options);
	}

	private _applyOptions(options: IMultiDiffEditorOptions | undefined): void {
		this._pendingReveal.clear();
		const revealData = options?.viewState?.revealData;
		if (!revealData) {
			return;
		}

		const reveal = (): boolean => {
			const hasResource = this.viewModel?.items.get().some(item =>
				isEqual(item.originalUri, revealData.resource.original) &&
				isEqual(item.modifiedUri, revealData.resource.modified));
			if (!hasResource) {
				return false;
			}
			this.widget?.reveal(revealData.resource, {
				range: revealData.range ? Range.lift(revealData.range) : undefined,
				highlight: true,
			});
			return true;
		};

		if (!reveal()) {
			const viewModel = this.viewModel;
			if (viewModel) {
				this._pendingReveal.value = Event.fromObservableLight(viewModel.items)(() => {
					if (reveal()) {
						this._pendingReveal.clear();
					}
				});
			}
		}
	}

	override clearInput(): void {
		const input = this.input;
		const inputShown = !!this.viewModel;
		this._pendingFocus.clear();
		this._pendingReveal.clear();
		this._pendingResolve.clear();
		this._inputResourceOrder.clear();
		this._hasInput.set(false, undefined);
		this._inputGeneration++;
		this._resolvingInput.set(undefined, undefined);
		this._logger.log('changes editor clear input');
		// Let the base capture the current view state (it reads the widget) before the
		// view model is torn down.
		super.clearInput();
		this.viewModel = undefined;
		if (input instanceof SessionChangesEditorInput) {
			if (inputShown) {
				const retention = input.retainViewModel();
				this._outgoingContent.value = {
					input,
					retention,
					dispose: () => {
						retention.dispose();
						this._clearUnlessShownElsewhere(input);
					},
				};
			} else {
				this._clearUnlessShownElsewhere(input);
			}
		}
		if (!this._outgoingContent.value) {
			this._clearWidget();
			return;
		}
		queueMicrotask(() => {
			if (!this.input && !this._store.isDisposed) {
				this._releaseOutgoingContent(true);
			}
		});
	}

	/**
	 * Lets go of what `input` resolved, unless an editor in another group shows it, such as the one its tab moved to,
	 * which shows or resolves it.
	 */
	private _clearUnlessShownElsewhere(input: SessionChangesEditorInput): void {
		if (!this.editorGroupService.groups.some(group => group.id !== this.group.id && group.contains(input, { strictEquals: true }))) {
			input.clear();
		}
	}

	/**
	 * Takes over the outgoing content's view model when the same input is set again (e.g. a forced reload) instead of
	 * releasing it, and returns whether it did.
	 */
	private _adoptOutgoingContent(input: SessionChangesEditorInput): boolean {
		const outgoing = this._outgoingContent.value;
		if (outgoing?.input !== input) {
			return false;
		}
		this._outgoingContent.clearAndLeak();
		outgoing.retention.dispose();
		return true;
	}

	private _releaseOutgoingContent(clearWidget: boolean): void {
		if (!this._outgoingContent.value) {
			return;
		}
		if (clearWidget) {
			this._clearWidget();
		}
		this._outgoingContent.clear();
	}

	private _clearWidget(): void {
		this.widget?.setViewModel(undefined);
		this._shownMultiDiffInput.set(undefined, undefined);
	}

	override focus(): void {
		super.focus();
		this._pendingFocus.clear();

		const widget = this.widget;
		if (!widget) {
			return;
		}

		if (widget.focus()) {
			return;
		}

		// The active file's diff editor may not be rendered yet (e.g. the editor
		// part was just revealed from a hidden state), so getActiveControl() is
		// undefined. Focus it as soon as it becomes available.
		this._pendingFocus.value = widget.onDidChangeActiveControl(() => {
			if (widget.focus()) {
				this._pendingFocus.clear();
			}
		});
	}

	override layout(dimension: Dimension): void {
		// Where the editor part draws the header (it reserves a top inset), the diff
		// fills the full dimension; otherwise reserve the internal header.
		const bodyHeight = this._headerInEditorPart ? dimension.height : Math.max(0, dimension.height - HEADER_HEIGHT);
		this.fileListWidget?.layout(new Dimension(dimension.width, bodyHeight));
		this.emptyState?.layout();
	}
}

export const CHANGESET_REVIEW_ACTION_ID = 'changeset.review';

/** What the actions of the toolbar of a file of a Changes editor get after the file: the session and editor it shows in. */
export interface IChangesEditorFileActionContext {
	readonly session: ISession | undefined;
	readonly editor: SessionChangesEditor;
}

/** The editor whose file toolbar an action is invoked from, as {@link IChangesEditorFileActionContext} names it, else the active editor. */
export function getFileActionEditorPane(editorService: IEditorService, args: readonly unknown[]): IEditorPane | undefined {
	const editor = (args[1] as Partial<IChangesEditorFileActionContext> | undefined)?.editor;
	return editor instanceof SessionChangesEditor ? editor : editorService.activeEditorPane;
}


/**
 * Renders the per-file "Mark as Viewed" toggle in the Changes editor file header
 * as a checkbox with a static "Viewed" label (mirroring the GitHub pull request
 * "Viewed" checkbox), instead of the default icon-only toolbar button. The
 * command's toggling title ("Mark as Viewed" / "Mark as Not Viewed") is kept as
 * the accessible name so the action is announced, while the checkbox state
 * conveys the reviewed state.
 */
class ChangesetReviewActionViewItem extends CheckboxActionViewItem {

	constructor(action: MenuItemAction, options: IActionViewItemOptions) {
		super(undefined, action, { ...options, label: true, checkboxStyles: { ...defaultCheckboxStyles, size: 14 } });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('changeset-review-action', 'multi-diff-action-always-visible');
	}

	override updateChecked(): void {
		super.updateChecked();

		this.element?.classList.toggle('checked', !!this.action.checked);
		this.updateAriaLabel();
		this.updateTooltip();
	}

	override getTooltip(): string {
		return this.action.checked
			? localize('changeset.viewed.tooltip', "Mark as Not Viewed")
			: localize('changeset.notViewed.tooltip', "Mark as Viewed");
	}
}
