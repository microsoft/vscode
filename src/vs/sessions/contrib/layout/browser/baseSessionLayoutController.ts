/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { alert } from '../../../../base/browser/ui/aria/aria.js';
import { isThenable, Sequencer } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { autorun, derived, derivedObservableWithCache, derivedOpts, IObservable, IReader, observableFromEvent, runOnChange } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { AuxiliaryBarVisibleContext, IsAuxiliaryWindowContext, MainEditorAreaVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { EditorResourceAccessor, SideBySideEditor } from '../../../../workbench/common/editor.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../workbench/common/views.js';
import { TERMINAL_VIEW_ID } from '../../../../workbench/contrib/terminal/common/terminal.js';
import { IEditorGroupsService, IEditorWorkingSet } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IUntitledTextEditorService } from '../../../../workbench/services/untitled/common/untitledTextEditorService.js';
import { Parts } from '../../../../workbench/services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../../workbench/services/panecomposite/browser/panecomposite.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { IAgentWorkbenchLayoutService, ISidePaneToggleOptions } from '../../../browser/workbench.js';
import { Menus, SessionActivityBarGroup } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentsWindowMenus } from '../../../browser/agentsWindowMenus.js';
import { SessionsWelcomeVisibleContext, IsQuickChatSessionContext, DesktopLayoutContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { CustomViewVisibleContext, SessionActivityBarLayoutActionsContext } from '../../../common/agentsWindowContextKeys.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ChatWindowLayoutCommandsContext, toggleChatWindowEditorAsSidePanel } from '../../../../workbench/contrib/chatWindow/browser/chatWindowLayoutActions.js';
import { logSidePanelToggle } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { ChatLayoutContext } from '../../../common/chatLayout.js';
import { ISessionChangesService } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { IChangesViewService } from '../../../../workbench/contrib/sessions/common/changesViewService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getMainWindowHost, ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { EmptyFileEditorInput } from '../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsPartService } from '../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { IChat, ISession, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';
import { ChatLayoutOwnerKeyRegistry } from './chatLayoutOwnerKeys.js';
import { ISessionEditorWorkingSetOwner, ISessionEditorWorkingSetService, IStashedSessionEditors } from '../common/sessionEditorWorkingSet.js';
import { IShownChat } from '../../../../workbench/services/sessions/common/sessionPane.js';
import { SessionWorktreeCleanupEditorInput } from '../../../../workbench/contrib/sessions/browser/sessionInputBanners/sessionWorktreeCleanupEditorInput.js';

const secondarySidebarToggleClosedIcon = registerIcon('agent-secondary-sidebar-toggle-closed', Codicon.layoutSidebarRightOff, localize('agentSecondarySidebarToggleClosedIcon', "Icon for the sessions secondary sidebar when closed."));
const secondarySidebarToggleOpenIcon = registerIcon('agent-secondary-sidebar-toggle-open', Codicon.layoutSidebarRight, localize('agentSecondarySidebarToggleOpenIcon', "Icon for the sessions secondary sidebar when open."));

/**
 * Per-session view state: auxiliary bar visibility and active view container.
 * Retained as opaque persisted data for legacy layout-state migration.
 */
export interface ISessionViewState {
	readonly auxiliaryBarVisible: boolean;
	readonly auxiliaryBarActiveViewContainerId: string | undefined;
	/** [D9] Marks an aux-bar hide caused only by collapsing the whole side pane. */
	readonly auxiliaryBarHiddenByCollapse?: boolean;
}

/**
 * Full per-session layout state persisted to storage.
 */
interface ISessionLayoutEntry {
	readonly sessionResource: string;
	readonly viewState?: ISessionViewState;
	readonly editorWorkingSet?: IEditorWorkingSet;
	readonly editorPartHidden?: boolean;
	/** [B6] The panel view container id this session last showed in the panel. */
	readonly panelViewContainerId?: string;
	readonly panelVisible?: boolean;
}

const SESSION_LAYOUT_STATE_SCHEMA_VERSION = 1;

interface ISessionLayoutStateSchema {
	version: number;
	entries: ISessionLayoutEntry[];
}

interface IEditorWorkingSetTarget {
	readonly shown: IShownChat | undefined;
	readonly key: URI | undefined;
	readonly owner: ISessionEditorWorkingSetOwner | undefined;
}

interface IPendingEditorWorkingSetRestore {
	readonly key: URI | undefined;
	readonly owner: ISessionEditorWorkingSetOwner | undefined;
	readonly isInitialRestore: boolean;
	readonly restore: IDisposable;
}

function isValidEditorWorkingSet(value: unknown): value is IEditorWorkingSet {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const workingSet = value as Partial<IEditorWorkingSet>;
	return typeof workingSet.id === 'string' && typeof workingSet.name === 'string';
}

function isValidSessionViewState(value: unknown): value is ISessionViewState {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const viewState = value as Partial<ISessionViewState>;
	return typeof viewState.auxiliaryBarVisible === 'boolean'
		&& (viewState.auxiliaryBarActiveViewContainerId === undefined || typeof viewState.auxiliaryBarActiveViewContainerId === 'string')
		&& (viewState.auxiliaryBarHiddenByCollapse === undefined || typeof viewState.auxiliaryBarHiddenByCollapse === 'boolean');
}

function isValidSessionLayoutEntry(value: unknown): value is ISessionLayoutEntry {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const entry = value as Partial<ISessionLayoutEntry>;
	return typeof entry.sessionResource === 'string' && URI.parse(entry.sessionResource).scheme.length > 0
		&& (entry.editorWorkingSet === undefined || isValidEditorWorkingSet(entry.editorWorkingSet))
		&& (entry.viewState === undefined || isValidSessionViewState(entry.viewState))
		&& (entry.editorPartHidden === undefined || typeof entry.editorPartHidden === 'boolean')
		&& (entry.panelViewContainerId === undefined || typeof entry.panelViewContainerId === 'string')
		&& (entry.panelVisible === undefined || typeof entry.panelVisible === 'boolean');
}

/** New unified storage key for all per-session layout state. */
const SESSION_LAYOUT_STATE_KEY = 'sessions.layoutState';
/** Legacy key — read on startup for migration only. */
const WORKING_SETS_STORAGE_KEY = 'sessions.workingSets';

/**
 * Shared, platform-agnostic per-session layout state management. The behaviour
 * specified here is enumerated as rules **B1-B6** in
 * [baseSessionLayoutController.md](./baseSessionLayoutController.md).
 *
 * It owns the panel visibility (or, in desktop, the panel view), editor
 * working sets, persistence, and the multi-session suppression that every layout
 * needs. Auxiliary bar management is platform-specific and supplied by subclasses
 * through {@link _registerViewStateManagement} (see the desktop / mobile controllers).
 */
export abstract class BaseLayoutController extends Disposable {

	// [B3] Per-session state, keyed by session resource and persisted to storage.
	protected readonly _panelVisibilityBySession = new ResourceMap<boolean>();
	// [B6] The panel view (pane composite) each session last showed.
	protected readonly _panelViewBySession = new ResourceMap<string>();
	protected readonly _viewStateBySession = new ResourceMap<ISessionViewState>();
	protected readonly _workingSets = new ResourceMap<IEditorWorkingSet>();
	private readonly _stashLeases = new Set<{ key: URI | undefined }>();
	private readonly _unappliedWorkingSets = new ResourceSet();
	private _currentWorkingSetTarget: IEditorWorkingSetTarget | undefined;
	private readonly _legacyReferencedWorkingSetIds = new Set<string>();
	/**
	 * [B2] Whether the editor part was hidden (e.g. the user closed the Side
	 * Panel while keeping editors open) for a session, captured on switch-away so
	 * restoring the session's working set does not force the editor part open.
	 */
	protected readonly _editorPartHiddenBySession = new ResourceMap<boolean>();
	private readonly _workingSetSequencer = new Sequencer();
	private _pendingEditorWorkingSetRestore: IPendingEditorWorkingSetRestore | undefined;
	private _settledEditorWorkingSetKey: URI | undefined;
	private readonly _chatLayoutOwnerKeys = new ChatLayoutOwnerKeyRegistry();
	private readonly _replacedSessionResources = new ResourceSet();
	private _workingSetAdoptingReplacement: URI | undefined;
	protected readonly _chatLayoutContext: ChatLayoutContext | undefined;
	/** The session the main window shows, from its host. */
	protected readonly _mainWindowSession: IObservable<ISession | undefined>;
	/** The chat the main window shows, from its host. */
	protected readonly _mainWindowChat: IObservable<IChat | undefined>;
	/** The session and chat the main window shows, together. */
	private readonly _mainWindowShown: IObservable<IShownChat | undefined>;

	protected readonly activeSessionResourceObs;
	protected readonly multipleSessionsVisibleObs;
	/** Whether several chats are shown, not counting those of the panes a maximized pane hides. */
	protected readonly multipleChatsShownObs;
	/** Whether pane visibility is window-global because several chats are shown, or, in `chat`, a pane is maximized. */
	protected readonly multipleChatsVisibleObs;

	/**
	 * `> 0` while the controller is restoring a session's layout on a session
	 * switch (editor working set and/or auxiliary bar). Subclasses can use this to
	 * re-baseline responsive behaviour instead of reacting to the restore-driven
	 * part-visibility changes (see the desktop controller's [D7] sidebar logic).
	 */
	private _restoringSessionLayoutDepth = 0;

	protected get _isRestoringSessionLayout(): boolean {
		return this._restoringSessionLayoutDepth > 0;
	}

	/**
	 * Fires when a session-switch layout restore fully settles (the restore depth
	 * returns to 0, after the — possibly async — working-set apply and aux-bar
	 * restore complete). Subclasses reconcile off this instead of reacting to the
	 * transient part/editor changes *during* the restore, which race the settled
	 * state (e.g. a new session's empty working set closing the docked tabs).
	 */
	private readonly _onDidEndSessionLayoutRestore = this._register(new Emitter<void>());
	protected readonly onDidEndSessionLayoutRestore: Event<void> = this._onDidEndSessionLayoutRestore.event;

	/**
	 * [D9] `true` between the layout service's side-pane will/did toggle events.
	 * The per-session aux-bar capture skips this window, so toggling the whole
	 * side pane is never recorded as an explicit aux-bar choice.
	 */
	protected _togglingSidePane = false;

	private readonly _useModalConfigObs;

	/**
	 * Storage key for this controller's per-session layout state. Overridable so a
	 * presentation-specific controller can persist to its own key.
	 */
	protected get _layoutStateStorageKey(): string {
		return SESSION_LAYOUT_STATE_KEY;
	}

	/**
	 * Legacy key migrated on first load, or `undefined` to skip migration (a fresh
	 * sibling controller has no legacy state to migrate).
	 */
	protected get _legacyWorkingSetsStorageKey(): string | undefined {
		return WORKING_SETS_STORAGE_KEY;
	}

	protected get _legacyLayoutStateStorageKey(): string | undefined {
		return undefined;
	}

	protected get _isEditorPartVisibilityPerSession(): boolean {
		return true;
	}

	protected get _isViewStatePerSession(): boolean {
		return true;
	}

	/**
	 * The single gate for per-session panel state. When `true` [B1] the panel's
	 * *visibility* is remembered per session; when `false` the panel is governed at
	 * the workbench level (like the side pane) and its *view* is remembered per
	 * session instead [B6] — never both. Restoring the view never changes the
	 * panel's visibility.
	 */
	protected get _isPanelVisibilityPerSession(): boolean {
		return true;
	}

	protected get _isPanelViewPerSession(): boolean {
		return !this._isPanelVisibilityPerSession;
	}

	protected get _isPanelVisibilityPersisted(): boolean {
		return false;
	}

	protected get _isLayoutStateVersioned(): boolean {
		return false;
	}

	protected get _chatLayoutEnabled(): boolean {
		return this._layoutService.chatLayoutPresentation.enabled;
	}

	protected _chatLayoutActive(reader?: IReader): boolean {
		if (!this._chatLayoutContext) {
			return false;
		}
		return (reader ? this._chatLayoutContext.state.read(reader) : this._chatLayoutContext.state.get()).presentation.active;
	}

	protected _chatLayoutSuspended(reader?: IReader): boolean {
		return this._chatLayoutEnabled && !this._chatLayoutActive(reader);
	}

	protected _panelVisibilityKeyFor(shown: IShownChat, reader?: IReader): URI | undefined {
		return this._ownerKeyFor(shown, reader);
	}

	protected _isPanelVisibilitySharedAcrossChats(_shown: IShownChat, _reader?: IReader): boolean {
		return false;
	}

	protected _defaultPanelVisibility(_key: URI): boolean {
		return false;
	}

	constructor(

		@IAgentWorkbenchLayoutService protected readonly _layoutService: IAgentWorkbenchLayoutService,
		@ISessionsManagementService private readonly _sessionManagementService: ISessionsManagementService,
		@ISessionsService protected readonly _sessionsService: ISessionsService,
		@ISessionsPartService private readonly _sessionsPartService: ISessionsPartService,
		@IViewsService protected readonly _viewsService: IViewsService,
		@IPaneCompositePartService protected readonly _paneCompositePartService: IPaneCompositePartService,
		@IStorageService protected readonly _storageService: IStorageService,
		@IConfigurationService protected readonly _configurationService: IConfigurationService,
		@IEditorService protected readonly _editorService: IEditorService,
		@IEditorGroupsService protected readonly _editorGroupsService: IEditorGroupsService,
		@IUntitledTextEditorService private readonly _untitledTextEditorService: IUntitledTextEditorService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@ISessionChangesService protected readonly _sessionChangesService: ISessionChangesService,
		@IChangesViewService protected readonly _changesViewService: IChangesViewService,
		@IViewDescriptorService protected readonly _viewDescriptorService: IViewDescriptorService,
		@IContextKeyService protected readonly _contextKeyService: IContextKeyService,
		@IInstantiationService protected readonly _instantiationService: IInstantiationService,
		@ILifecycleService protected readonly _lifecycleService: ILifecycleService,
		@ILogService protected readonly _logService: ILogService,
		@ISessionEditorWorkingSetService private readonly _editorWorkingSetService: ISessionEditorWorkingSetService,
		@ISessionHostService sessionHostService: ISessionHostService,
	) {
		super();

		// What the main window shows, which its layout follows
		const mainWindowHost = getMainWindowHost(sessionHostService);
		this._mainWindowSession = mainWindowHost.session;
		this._mainWindowChat = mainWindowHost.chat;
		this._mainWindowShown = derivedOpts<IShownChat | undefined>({ equalsFn: (a, b) => a?.session === b?.session && a?.chat === b?.chat }, reader => this._shownByMainWindow(reader));

		this._chatLayoutContext = this._chatLayoutEnabled
			? this._register(new ChatLayoutContext(this._layoutService.chatLayoutPresentation, this._mainWindowSession, this._mainWindowChat))
			: undefined;

		this._register(this._editorWorkingSetService.registerStashedEditorsProvider((session, chatResource) => this._takeStashedEditors(session, chatResource)));

		// [B3] Restore persisted state (with one-time legacy migration).
		this._loadState();

		// [B4] Persist on shutdown.
		this._register(this._storageService.onWillSaveState(() => this._saveState()));
		if (this._chatLayoutContext) {
			this._register(runOnChange(this._chatLayoutContext.state, (current, previous) => {
				const shown = this._shownByMainWindow();
				const session = shown?.session;
				if (previous.presentation.active && current.presentation.active
					&& previous.owner && current.owner && shown && session
					&& isEqual(previous.owner.sessionResource, current.owner.sessionResource)
					&& !isEqual(previous.owner.chatResource, current.owner.chatResource)
					&& session.status.read(undefined) !== SessionStatus.Untitled
					&& !this._isRestoringSessionLayout) {
					this._onActiveSessionSwitched(shown, shown);
					const key = this._ownerKeyForChat(previous.owner.sessionResource, previous.owner.chatResource, session.mainChat.get().resource);
					if (key) {
						this._saveOutgoingWorkingSet(key);
					}
				}
			}));
		}

		// All session-switch logic is observable-driven.
		this.activeSessionResourceObs = derivedOpts<URI | undefined>({
			equalsFn: isEqual
		}, reader => {
			return this._mainWindowSession.read(reader)?.resource;
		});

		this.multipleSessionsVisibleObs = derived<boolean>(reader => {
			return this._sessionsService.slotPanes.read(reader).length > 1;
		});
		this.multipleChatsShownObs = this._sessionsPartService.shownChatCount.map(count => count > 1);
		this.multipleChatsVisibleObs = this._chatLayoutEnabled && this._layoutService.chatLayoutPresentation.configured === 'chat'
			? derived<boolean>(reader => this.multipleChatsShownObs.read(reader) || this._sessionsPartService.isPaneMaximized.read(reader))
			: this.multipleChatsShownObs;

		this._register(autorun(reader => {
			const panes = this._sessionsService.slotPanes.read(reader);
			if (panes.length <= 1 || this._chatLayoutActive(reader)) {
				return;
			}
			for (const pane of panes) {
				const session = pane.session.read(undefined);
				if (!session) {
					continue;
				}
				const ownerKey = this._ownerKeyFor({ session, chat: pane.chat.read(undefined) ?? session.mainChat.read(undefined) });
				if (!ownerKey) {
					continue;
				}
				if (this._isViewStatePerSession) {
					this._viewStateBySession.delete(ownerKey);
				}
				if (this._isPanelVisibilityPerSession) {
					this._panelVisibilityBySession.delete(ownerKey);
				}
			}
		}));

		// [B1] Switch between sessions — sync panel visibility
		this._register(autorun(reader => {
			if (!this._isPanelVisibilityPerSession) {
				return;
			}
			const shown = this._shownByMainWindow(reader);
			if (this.multipleChatsVisibleObs.read(reader)
				&& (!shown || !this._isPanelVisibilitySharedAcrossChats(shown, reader))) {
				return;
			}
			if (shown && this._chatLayoutSuspended(reader)) {
				return;
			}
			this._syncPanelVisibility(shown ? this._panelVisibilityKeyFor(shown, reader) : undefined);
		}));

		// [B1] Track panel visibility changes by the user
		this._register(this._layoutService.onDidChangePartVisibility(e => {
			if (!this._isPanelVisibilityPerSession || e.partId !== Parts.PANEL_PART) {
				return;
			}
			const shown = this._shownByMainWindow();
			if ((this.multipleChatsVisibleObs.get()
				&& (!shown || !this._isPanelVisibilitySharedAcrossChats(shown)))
				|| this._isCustomViewVisible()) {
				return;
			}
			const ownerKey = shown && this._panelVisibilityKeyFor(shown);
			if (ownerKey) {
				this._panelVisibilityBySession.set(ownerKey, e.visible);
			}
		}));

		this._register(this._paneCompositePartService.onDidPaneCompositeOpen(e => {
			if (!this._isPanelViewPerSession || e.viewContainerLocation !== ViewContainerLocation.Panel) {
				return;
			}
			if ((this.multipleSessionsVisibleObs.get() && !this._chatLayoutActive()) || this._isCustomViewVisible()) {
				return;
			}
			const shown = this._shownByMainWindow();
			const ownerKey = shown && this._ownerKeyFor(shown);
			if (ownerKey) {
				this._panelViewBySession.set(ownerKey, e.composite.getId());
			}
		}));

		this._register(autorun(reader => {
			if (!this._isPanelViewPerSession) {
				return;
			}
			const shown = this._shownByMainWindow(reader);
			const chatLayoutActive = this._chatLayoutActive(reader);
			if (this.multipleSessionsVisibleObs.read(reader) && !chatLayoutActive) {
				return;
			}
			if (shown && this._chatLayoutSuspended(reader)) {
				return;
			}
			this._syncPanelView(shown ? this._ownerKeyFor(shown, reader) : undefined);
		}));
		this._register(this._layoutService.onDidChangePartVisibility(e => {
			if (e.partId === Parts.CUSTOM_VIEW_GRID_PART && !e.visible) {
				const shown = this._shownByMainWindow();
				// Like the panel autorun, it leaves the bottom panel window-global while a maximized pane shows one chat.
				if (this._isPanelVisibilityPerSession && !(this.multipleChatsVisibleObs.get() && !this.multipleChatsShownObs.get())) {
					this._syncPanelVisibility(shown ? this._panelVisibilityKeyFor(shown) : undefined);
				}
				if (this._isPanelViewPerSession) {
					this._syncPanelView(shown ? this._ownerKeyFor(shown) : undefined);
				}
				return;
			}
			if (!this._isPanelViewPerSession || e.partId !== Parts.PANEL_PART || !e.visible) {
				return;
			}
			if ((this.multipleSessionsVisibleObs.get() && !this._chatLayoutActive()) || this._isCustomViewVisible()) {
				return;
			}
			const shown = this._shownByMainWindow();
			if (shown && this._chatLayoutSuspended()) {
				return;
			}
			this._syncPanelView(shown ? this._ownerKeyFor(shown) : undefined);
		}));

		// [B2] Track editor-part (docked side-pane) visibility changes by the user
		// so a session's closed/open editor state is captured at the moment it
		// changes — not lazily re-read at switch-away time, which races with the
		// incoming session's async layout restore (the switch derive lags behind
		// the raw active-session change, so by the time the previous session is
		// saved the editor part may already reflect the new session). Skipped
		// while multiple sessions are visible (the editor area is shared) and
		// during a session-switch restore (those changes are layout-driven, not
		// user choices).
		this._register(this._layoutService.onDidChangePartVisibility(e => {
			if (!this._isEditorPartVisibilityPerSession || e.partId !== Parts.EDITOR_PART || this._isRestoringSessionLayout) {
				return;
			}
			if (this.multipleSessionsVisibleObs.get() || this._isCustomViewVisible()) {
				return;
			}
			const shown = this._shownByMainWindow();
			const ownerKey = shown && this._ownerKeyFor(shown);
			if (ownerKey) {
				this._editorPartHiddenBySession.set(ownerKey, !e.visible);
			}
		}));

		// [B2] Editor working sets

		this._useModalConfigObs = observableConfigValue<'off' | 'some' | 'all'>('workbench.editor.useModal', 'all', this._configurationService);

		// Workspace folders — used to defer session switch until workspace is ready
		const workspaceFoldersObs = observableFromEvent(
			this._workspaceContextService.onDidChangeWorkspaceFolders,
			() => this._workspaceContextService.getWorkspace().folders);
		const cleanupActive = observableFromEvent(this._editorService.onDidActiveEditorChange,
			() => this._editorService.activeEditor instanceof SessionWorktreeCleanupEditorInput);

		// Publish the intended working-set owner immediately, before workspace
		// hydration allows its working set to apply. This prevents live editors
		// from opening into the outgoing owner's still-visible working set.
		const activeEditorWorkingSetTarget = derivedObservableWithCache<IEditorWorkingSetTarget>(this, (reader, lastValue) => {
			if (this._chatLayoutSuspended(reader)) {
				return lastValue ?? { shown: undefined, key: undefined, owner: undefined };
			}
			const shown = this._shownByMainWindow(reader);
			const key = shown
				? this._ownerKeyForChat(shown.session.resource, shown.chat.resource, shown.session.mainChat.read(reader).resource, reader)
				: undefined;
			if (isEqual(key, lastValue?.key)) {
				return lastValue ?? { shown, key, owner: this._editorWorkingSetOwnerFor(shown, reader) };
			}
			return { shown, key, owner: this._editorWorkingSetOwnerFor(shown, reader) };
		});

		// [B2] The active session updates before the workspace folders do; hold back
		const activeSessionForWorkingSet = derivedObservableWithCache<IEditorWorkingSetTarget>(this, (reader, lastValue) => {
			const workspaceFolders = workspaceFoldersObs.read(reader);
			const target = activeEditorWorkingSetTarget.read(reader);
			// Keep the window-wide cleanup tool alive without treating the incoming owner's editors as restored.
			if (cleanupActive.read(reader)) {
				return lastValue ?? { shown: undefined, key: undefined, owner: undefined };
			}
			// The target keeps its owner while the session switches between chats that share it; readiness follows the chat
			// the main window shows of that session now, whose workspace the folders sync to.
			const live = this._shownByMainWindow(reader);
			const readinessChat = target.shown && live && isEqual(live.session.resource, target.shown.session.resource) ? live.chat : target.shown?.chat;
			const activeSessionWorkspaceUri = readinessChat?.workspace.read(reader)?.folders[0]?.workingDirectory;

			if (
				activeSessionWorkspaceUri &&
				!workspaceFolders.some(folder => isEqual(folder.uri, activeSessionWorkspaceUri))
			) {
				return lastValue ?? { shown: undefined, key: undefined, owner: undefined };
			}

			if (isEqual(target.key, lastValue?.key)) {
				return lastValue ?? target;
			}

			return target;
		});
		let currentWorkingSetTarget = activeSessionForWorkingSet.get();
		this._settledEditorWorkingSetKey = activeEditorWorkingSetTarget.get().key;
		this._currentWorkingSetTarget = activeEditorWorkingSetTarget.get();
		this._editorWorkingSetService.setCurrentOwner(activeEditorWorkingSetTarget.get().owner);

		// Working sets are always active: browser editors dock in the shared grid
		// editor part even when `workbench.editor.useModal` is `'all'` (they
		// deliberately except themselves from the modal part), so their tabs
		// still need to be captured/restored per session in that mode.

		// [B2] Save the outgoing session's working set eagerly on the raw active
		// session change, not on the workspace-gated `activeSessionForWorkingSet`
		// derive below. The derive lags while the incoming session's workspace
		// resolves, and autoruns driven by the raw active session (e.g. the
		// desktop managed-tabs sync) async-close the outgoing session's docked
		// editors during that window. Saving here synchronously — before those
		// closes run — captures which editor was active (e.g. the Changes tab) so it
		// is restored active on return.
		this._register(runOnChange(this._mainWindowShown, (shown, previousShown) => {
			if (this._workingSetAdoptingReplacement && !isEqual(this._workingSetAdoptingReplacement, shown?.session.resource)) {
				this._workingSetAdoptingReplacement = undefined;
			}
			if (previousShown && !isEqual(previousShown.session.resource, shown?.session.resource)) {
				this._onActiveSessionSwitched(previousShown, shown);
				const wasReplaced = this._replacedSessionResources.delete(previousShown.session.resource);
				if (previousShown.session.status.read(undefined) !== SessionStatus.Untitled && !this._isRestoringSessionLayout && !wasReplaced) {
					const ownerKey = this._ownerKeyFor(previousShown);
					if (ownerKey) {
						this._saveOutgoingWorkingSet(ownerKey);
					}
				}
			}
		}));

		this._register(runOnChange(activeEditorWorkingSetTarget, (current, previous) => {
			this._currentWorkingSetTarget = current;
			const shouldApply = !!previous.shown || (!!current.key && this._workingSets.has(current.key));
			if (!shouldApply) {
				const previousPending = this._pendingEditorWorkingSetRestore;
				this._pendingEditorWorkingSetRestore = undefined;
				previousPending?.restore.dispose();
				this._editorWorkingSetService.setCurrentOwner(current.owner);
				this._settledEditorWorkingSetKey = current.key;
				return;
			}
			const pending: IPendingEditorWorkingSetRestore = {
				key: current.key,
				owner: current.owner,
				isInitialRestore: !previous.shown,
				restore: this._editorWorkingSetService.beginRestore(current.owner),
			};
			const previousPending = this._pendingEditorWorkingSetRestore;
			this._pendingEditorWorkingSetRestore = pending;
			previousPending?.restore.dispose();
			if (previous.shown && isEqual(current.key, currentWorkingSetTarget.key)) {
				const immediate = this._takePendingEditorWorkingSetRestore(current.key);
				if (immediate) {
					if (isEqual(current.key, this._settledEditorWorkingSetKey) && !cleanupActive.get()) {
						this._applyPendingEditorWorkingSetRestore(immediate);
					} else {
						immediate.restore.dispose();
						this._editorWorkingSetService.setCurrentOwner(current.owner);
						this._settledEditorWorkingSetKey = current.key;
					}
				}
			}
		}));
		this._register(toDisposable(() => this._pendingEditorWorkingSetRestore?.restore.dispose()));

		// [B2] Session changed (apply)
		this._register(runOnChange(activeSessionForWorkingSet, (current, previous) => {
			currentWorkingSetTarget = current;
			const pending = this._takePendingEditorWorkingSetRestore(current.key);
			// Skip an initial empty apply, but always complete a raw owner transition
			// that was queued while its workspace was still hydrating.
			if (!pending && !(current.key && this._workingSets.has(current.key))) {
				return;
			}
			this._applyPendingEditorWorkingSetRestore(pending ?? {
				key: current.key,
				owner: current.owner,
				isInitialRestore: !previous.shown,
				restore: this._editorWorkingSetService.beginRestore(current.owner),
			});
		}));

		// [B2] Session state changed (archive, delete)
		this._register(this._sessionManagementService.onDidChangeSessions(e => {
			const archivedSessions = e.changed.filter(session => session.isArchived.read(undefined));
			for (const session of [...e.removed, ...archivedSessions]) {
				this._forgetStashLeases(session.resource);
				this._deleteWorkingSet(session.resource);
				this._viewStateBySession.delete(session.resource);
				this._editorPartHiddenBySession.delete(session.resource);
				this._panelViewBySession.delete(session.resource);
				this._panelVisibilityBySession.delete(session.resource);
				this._onOwnerKeysForgotten([session.resource]);
				if (this._chatLayoutEnabled) {
					this._forgetPeerChatState(this._chatLayoutOwnerKeys.forgetSession(session.resource));
				}
			}
		}));
		this._register(this._sessionManagementService.onDidReplaceSession(({ from, to }) => this._onSessionReplaced(from, to)));

		this._register(this._sessionManagementService.onDidDeleteChat(({ sessionResource, chatResource, session }) => {
			if (!this._chatLayoutEnabled) {
				return;
			}
			const key = isEqual(chatResource, session.mainChat.get().resource)
				? sessionResource
				: this._chatLayoutOwnerKeys.forgetChat(sessionResource, chatResource);
			if (key) {
				this._forgetPeerChatState([key]);
			}
		}));

		this._register(this._sessionManagementService.onDidReplaceNewDraftSession(({ from, to }) => this._onSessionReplaced(from, to)));

		this._register(this._layoutService.onWillToggleSidePane(() => {
			this._togglingSidePane = true;
		}));
		this._register(this._layoutService.onDidToggleSidePane(({ before, after }) => {
			try {
				const wasVisible = before.editor || before.auxiliaryBar;
				const visible = after.editor || after.auxiliaryBar;
				this._onSidePaneToggled(wasVisible && !visible, before.auxiliaryBar, after.auxiliaryBar);
			} finally {
				this._togglingSidePane = false;
			}
		}));

		// Side-pane toggle UI (menu item, keybinding, command-palette entry).
		this._register(BaseLayoutController.registerSidePaneToggleAction());

		// Platform-specific auxiliary bar / view-state management.
		this._registerViewStateManagement();

		// Layout-specific auxiliary controllers (e.g. desktop detail/tab
		// controllers), created and owned by the layout controller so they share
		// its lifecycle and coordinate through it.
		this._registerAuxiliaryControllers();
	}

	protected _ownerKeyForChat(sessionResource: URI, chatResource: URI, mainChatResource: URI, reader?: IReader): URI | undefined {
		if (!this._chatLayoutEnabled) {
			return sessionResource;
		}
		if (!this._chatLayoutActive(reader)) {
			return undefined;
		}
		return this._chatLayoutOwnerKeys.resolveKey({ sessionResource, chatResource }, mainChatResource);
	}

	protected _ownerKeyFor(shown: IShownChat, reader?: IReader): URI | undefined {
		const mainChat = reader ? shown.session.mainChat.read(reader) : shown.session.mainChat.get();
		return this._ownerKeyForChat(shown.session.resource, shown.chat.resource, mainChat.resource, reader);
	}

	/** The session and chat the main window shows, from its host. */
	protected _shownByMainWindow(reader?: IReader): IShownChat | undefined {
		const session = reader ? this._mainWindowSession.read(reader) : this._mainWindowSession.get();
		const chat = reader ? this._mainWindowChat.read(reader) : this._mainWindowChat.get();
		return session && chat ? { session, chat } : undefined;
	}

	private _editorWorkingSetOwnerFor(shown: IShownChat | undefined, reader?: IReader): ISessionEditorWorkingSetOwner | undefined {
		return shown && {
			sessionResource: shown.session.resource,
			chatResource: this._chatLayoutActive(reader) ? shown.chat.resource : undefined,
		};
	}

	private _takePendingEditorWorkingSetRestore(key: URI | undefined): IPendingEditorWorkingSetRestore | undefined {
		const pending = this._pendingEditorWorkingSetRestore;
		if (!pending || !isEqual(pending.key, key)) {
			return undefined;
		}
		this._pendingEditorWorkingSetRestore = undefined;
		return pending;
	}

	private _applyPendingEditorWorkingSetRestore(pending: IPendingEditorWorkingSetRestore): void {
		this._withSessionLayoutRestore(async () => {
			try {
				await this._applyWorkingSet(pending.key, pending.owner, { isInitialRestore: pending.isInitialRestore });
			} finally {
				pending.restore.dispose();
				if (!this._editorWorkingSetService.restoreState.get().restoring) {
					this._settledEditorWorkingSetKey = pending.key;
				}
			}
		});
	}

	protected _registerPersistedOwnerKeys(keys: Iterable<URI>): void {
		if (!this._chatLayoutEnabled) {
			return;
		}
		for (const key of keys) {
			try {
				this._chatLayoutOwnerKeys.registerPersistedKey(key);
			} catch (error) {
				this._logService.error(error);
			}
		}
	}

	/**
	 * Hook for a layout controller to create and own its auxiliary controllers.
	 * The base implementation does nothing.
	 */
	protected _registerAuxiliaryControllers(): void { }

	/**
	 * Whether a custom view currently replaces the sessions grid. The parts it
	 * covers are force-hidden, so those transitions must not be captured as the
	 * active session's layout preference.
	 */
	protected _isCustomViewVisible(): boolean {
		return this._layoutService.isVisible(Parts.CUSTOM_VIEW_GRID_PART);
	}

	/**
	 * Registers the `Toggle Side Panel` action (menu item, keybinding, and
	 * command-palette entry). The command calls the workbench layout service
	 * directly; this controller observes the service's toggle lifecycle events.
	 */
	static registerSidePaneToggleAction(): IDisposable {
		return registerAction2(class extends Action2 {
			constructor() {
				super({
					id: TOGGLE_SIDE_PANEL_COMMAND_ID,
					title: {
						...localize2('toggleSecondarySidebar', 'Toggle Side Panel'),
						mnemonicTitle: localize({ key: 'miSidePanel', comment: ['&& denotes a mnemonic'] }, "Side Pa&&nel"),
					},
					icon: secondarySidebarToggleClosedIcon,
					toggled: {
						condition: ContextKeyExpr.or(AuxiliaryBarVisibleContext, MainEditorAreaVisibleContext)!,
						icon: secondarySidebarToggleOpenIcon,
					},
					metadata: {
						description: localize('openAndCloseSidePanel', 'Open/Show and Close/Hide the Side Panel (editor area and auxiliary bar)'),
					},
					category: Categories.View,
					f1: true,
					// In a chat window it toggles the window's editor, whatever the main window shows.
					precondition: ContextKeyExpr.or(
						ChatWindowLayoutCommandsContext,
						ContextKeyExpr.and(
							ContextKeyExpr.or(IsQuickChatSessionContext.negate(), DesktopLayoutContext),
							CustomViewVisibleContext.negate()
						)
					),
					keybinding: {
						weight: KeybindingWeight.SessionsContrib,
						primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyB
					},
					menu: [
						{
							id: AgentsWindowMenus.TitleBarSessionMenu,
							group: 'navigation',
							order: 11, // After Open in VS Code (7), Run Script (8), and Toggle Panel (10)
							when: ContextKeyExpr.and(IsAuxiliaryWindowContext.toNegated(), SessionsWelcomeVisibleContext.toNegated(), SessionActivityBarLayoutActionsContext.negate())
						},
						{
							// Replaces the title bar entry while the Session Activity Bar shows its layout actions.
							id: Menus.SessionActivityBar,
							group: SessionActivityBarGroup.SidePanel,
							order: 0,
							when: ContextKeyExpr.and(IsAuxiliaryWindowContext.toNegated(), SessionActivityBarLayoutActionsContext)
						},
						{
							id: MenuId.MenubarAppearanceMenu,
							group: '2_workbench_layout',
							order: 2,
						}
					]
				});
			}

			run(accessor: ServicesAccessor, options?: ISidePaneToggleOptions): void {
				// In a chat window, whichever key runs it: the window's editor, never the side panel of the main window.
				const chatWindow = accessor.get(IChatWindowService).activeWindow;
				if (chatWindow) {
					toggleChatWindowEditorAsSidePanel(chatWindow);
					return;
				}

				const nowVisible = accessor.get(IAgentWorkbenchLayoutService).toggleSidePane(options);

				logSidePanelToggle(accessor.get(ITelemetryService), nowVisible);

				// Announce visibility change to screen readers
				alert(nowVisible
					? localize('sidePanelVisible', "Side Panel shown")
					: localize('sidePanelHidden', "Side Panel hidden"));
			}
		});
	}

	/**
	 * Hook for subclasses to register platform-specific auxiliary bar
	 * view-state management. Runs at the end of the base constructor. The base
	 * implementation does nothing.
	 */
	protected _registerViewStateManagement(): void { }

	protected _onSessionReplaced(from: ISession, to: ISession): void {
		// `onDidReplaceSession` and `onDidReplaceNewDraftSession` fire when a draft is
		// replaced (on submit by its committed session, or pre-send by another draft),
		// so the incoming session inherits the outgoing draft's on-screen layout.
		const activeSession = this._mainWindowSession.get();
		const replacedSessionIsActive = isEqual(activeSession?.resource, from.resource) || isEqual(activeSession?.resource, to.resource);
		if (!isEqual(from.resource, to.resource) && isEqual(this._mainWindowShown.get()?.session.resource, from.resource)) {
			this._replacedSessionResources.add(from.resource);
		}

		// [B2] Carry the draft's editor-part visibility over so the delayed
		// working-set apply restores it as-left (instead of the created-session
		// default, which would reveal the docked editor) and it survives a reload.
		if (this._isEditorPartVisibilityPerSession) {
			const editorPartHidden = this._editorPartHiddenBySession.get(from.resource)
				?? (replacedSessionIsActive ? !this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow) : undefined);
			if (editorPartHidden !== undefined) {
				this._editorPartHiddenBySession.set(to.resource, editorPartHidden);
			}
		}

		// [B6] Carry the draft's remembered panel view over so the active-resource
		// sync restores it rather than falling back to the Terminal, and resync now
		// if the replacement is already active (the transfer may land after the
		// active-resource autorun that switched to the committed session).
		if (this._isPanelViewPerSession) {
			const panelView = this._panelViewBySession.get(from.resource);
			if (panelView !== undefined) {
				this._panelViewBySession.set(to.resource, panelView);
			}
			if (replacedSessionIsActive) {
				this._syncPanelView(to.resource);
			}
		}

		if (this._isPanelVisibilityPerSession) {
			const panelVisible = this._panelVisibilityBySession.get(from.resource);
			if (panelVisible !== undefined) {
				this._panelVisibilityBySession.set(to.resource, panelVisible);
			}
		}

		if (this._chatLayoutEnabled) {
			this._remapOwnerKeyState(from.resource, to.resource);
			for (const { oldKey, newKey } of this._chatLayoutOwnerKeys.remapSession({ from, to })) {
				this._remapOwnerKeyState(oldKey, newKey);
			}
		}

		if (replacedSessionIsActive && !isEqual(from.resource, to.resource) && !this._workingSets.has(to.resource)) {
			this._workingSetAdoptingReplacement = to.resource;
		}
	}

	private _remapOwnerKeyState(oldKey: URI, newKey: URI): void {
		if (isEqual(oldKey, newKey)) {
			return;
		}
		for (const lease of this._stashLeases) {
			if (lease.key && isEqual(lease.key, oldKey)) {
				lease.key = newKey;
			}
		}
		const workingSet = this._workingSets.get(oldKey);
		if (workingSet) {
			const previousAtNewKey = this._workingSets.get(newKey);
			this._workingSets.set(newKey, workingSet);
			this._workingSets.delete(oldKey);
			if (this._unappliedWorkingSets.delete(oldKey)) {
				this._unappliedWorkingSets.add(newKey);
			}
			if (previousAtNewKey && previousAtNewKey.id !== workingSet.id) {
				this._releaseWorkingSetReference(previousAtNewKey);
			}
		}
		const viewState = this._viewStateBySession.get(oldKey);
		if (viewState) {
			this._viewStateBySession.set(newKey, viewState);
			this._viewStateBySession.delete(oldKey);
		}
		const editorPartHidden = this._editorPartHiddenBySession.get(oldKey);
		if (editorPartHidden !== undefined) {
			this._editorPartHiddenBySession.set(newKey, editorPartHidden);
			this._editorPartHiddenBySession.delete(oldKey);
		}
		const panelView = this._panelViewBySession.get(oldKey);
		if (panelView !== undefined) {
			this._panelViewBySession.set(newKey, panelView);
			this._panelViewBySession.delete(oldKey);
		}
		const panelVisible = this._panelVisibilityBySession.get(oldKey);
		if (panelVisible !== undefined) {
			this._panelVisibilityBySession.set(newKey, panelVisible);
			this._panelVisibilityBySession.delete(oldKey);
		}
		this._onOwnerKeyRemapped(oldKey, newKey);
	}

	private _forgetPeerChatState(keys: readonly URI[]): void {
		for (const key of keys) {
			this._forgetStashLeases(key);
			this._deleteWorkingSet(key);
			this._viewStateBySession.delete(key);
			this._editorPartHiddenBySession.delete(key);
			this._panelViewBySession.delete(key);
			this._panelVisibilityBySession.delete(key);
		}
		this._onOwnerKeysForgotten(keys);
	}

	/**
	 * Whether the auxiliary bar currently has at least one active view container
	 * (shown as a tab). Mirrors the workbench's own container-visibility rule
	 * (`!hideIfEmpty || isViewContainerActive`, folded into `isViewContainerActive`).
	 */
	protected _hasActiveAuxViewContainers(): boolean {
		return this._viewDescriptorService
			.getViewContainersByLocation(ViewContainerLocation.AuxiliaryBar)
			.some(container => this._viewsService.isViewContainerActive(container.id));
	}

	/**
	 * Records a completed whole-side-pane toggle from the did event's before/after
	 * state while {@link _togglingSidePane} is still set.
	 */
	protected _onSidePaneToggled(_collapsed: boolean, _previousAuxiliaryBarVisible: boolean, _auxiliaryBarVisible: boolean): void { }

	/**
	 * [B4] Hook that lets a subclass snapshot the active session's view state when
	 * state is about to be persisted. The base implementation does nothing.
	 */
	protected _captureActiveSessionViewState(_sessionResource: URI): void { }

	protected _onOwnerKeyRemapped(_oldKey: URI, _newKey: URI): void { }

	protected _onOwnerKeysForgotten(_keys: readonly URI[]): void { }

	/**
	 * Runs a session-switch layout restore with {@link _isRestoringSessionLayout}
	 * held until the (possibly async) work settles, so part-visibility changes the
	 * restore causes can be re-baselined rather than reacted to.
	 */
	protected _withSessionLayoutRestore(work: () => void | Promise<unknown>): void {
		this._restoringSessionLayoutDepth++;
		const suppression = this._suppressEditorVisibilityDuringRestore();
		let settledSync = true;
		try {
			const result = work();
			if (isThenable(result)) {
				settledSync = false;
				Promise.resolve(result).catch(() => undefined).finally(() => {
					this._endSessionLayoutRestore(suppression);
				});
			}
		} finally {
			if (settledSync) {
				this._endSessionLayoutRestore(suppression);
			}
		}
	}

	private _endSessionLayoutRestore(suppression: IDisposable | undefined): void {
		this._restoringSessionLayoutDepth--;
		suppression?.dispose();
		if (this._restoringSessionLayoutDepth === 0) {
			this._onDidEndSessionLayoutRestore.fire();
		}
	}

	/**
	 * Hook to suppress editor-part auto-visibility for the whole session-switch
	 * restore. The base restore causes no layout-driven editor closes, so it
	 * returns `undefined`.
	 */
	protected _suppressEditorVisibilityDuringRestore(): IDisposable | undefined {
		return undefined;
	}

	/**
	 * Hook deciding whether {@link _applyWorkingSet} reveals the editor part when
	 * restoring a non-empty working set.
	 */
	protected _shouldRevealEditorPartOnApply(editorPartHidden: boolean, isModal: boolean): boolean {
		return !editorPartHidden && !isModal;
	}

	/**
	 * Hook deciding whether {@link _applyWorkingSet} reveals the editor part for an
	 * empty working set. The base never reveals in this case.
	 */
	protected _shouldRevealEditorPartForEmptyWorkingSet(_revealEditorPart: boolean): boolean {
		return false;
	}

	/**
	 * Hook deciding whether {@link _applyWorkingSet} actively hides the editor part
	 * when restoring a session that had it hidden. The base never hides; layouts
	 * may opt into restoring their editor part both ways.
	 */
	protected _shouldHideEditorPartOnApply(_editorPartHidden: boolean): boolean {
		return false;
	}

	/** Hook invoked before a session working set is queued for application. */
	protected _onWillApplyWorkingSet(_workingSet: IEditorWorkingSet | 'empty'): void { }

	protected _onActiveSessionSwitched(_previous: IShownChat, _shown: IShownChat | undefined): void { }

	// --- Editor part reveal ---

	/**
	 * Reveals the editor part. Editor working sets are restored into the shared
	 * editor area on session switch, which requires the editor part to be visible.
	 */
	private _revealEditorPartForWorkingSet(): void {
		this._layoutService.setPartHidden(false, Parts.EDITOR_PART);
	}

	/** Hides the editor part to restore a session that had its docked editor closed. */
	private _hideEditorPartForWorkingSet(): void {
		this._layoutService.setPartHidden(true, Parts.EDITOR_PART);
	}

	// --- Persistence [B3] ---

	private _applySessionLayoutEntries(entries: readonly ISessionLayoutEntry[]): void {
		this._registerPersistedOwnerKeys(entries.map(entry => URI.parse(entry.sessionResource)));
		for (const entry of entries) {
			const resource = URI.parse(entry.sessionResource);
			if (entry.editorWorkingSet) {
				this._workingSets.set(resource, entry.editorWorkingSet);
				this._unappliedWorkingSets.add(resource);
			}
			if (this._isEditorPartVisibilityPerSession && entry.editorPartHidden !== undefined) {
				this._editorPartHiddenBySession.set(resource, entry.editorPartHidden);
			}
			if (this._isViewStatePerSession && entry.viewState) {
				this._viewStateBySession.set(resource, entry.viewState);
			}
			if (this._isPanelViewPerSession && entry.panelViewContainerId) {
				this._panelViewBySession.set(resource, entry.panelViewContainerId);
			}
			if (this._isPanelVisibilityPersisted && typeof entry.panelVisible === 'boolean') {
				this._panelVisibilityBySession.set(resource, entry.panelVisible);
			}
		}
	}

	private _parseVersionedSessionLayoutEntries(raw: string, storageKey: string): ISessionLayoutEntry[] {
		const parsed = JSON.parse(raw) as Partial<ISessionLayoutStateSchema>;
		if (parsed.version !== SESSION_LAYOUT_STATE_SCHEMA_VERSION || !Array.isArray(parsed.entries)) {
			throw new Error(`Unsupported ${storageKey} schema: expected version ${SESSION_LAYOUT_STATE_SCHEMA_VERSION}, got version ${String(parsed.version)}`);
		}
		const invalidIndex = parsed.entries.findIndex(entry => !isValidSessionLayoutEntry(entry));
		if (invalidIndex !== -1) {
			throw new Error(`Malformed ${storageKey} entry at index ${invalidIndex}`);
		}
		return parsed.entries;
	}

	private _collectLegacyReferencedWorkingSetIds(): void {
		const legacyPresentationKey = this._legacyLayoutStateStorageKey;
		if (!legacyPresentationKey) {
			return;
		}
		const legacyPresentationRaw = this._storageService.get(legacyPresentationKey, StorageScope.WORKSPACE);
		if (!legacyPresentationRaw) {
			return;
		}
		try {
			const legacyEntries = JSON.parse(legacyPresentationRaw) as ISessionLayoutEntry[];
			for (const entry of legacyEntries) {
				if (entry.editorWorkingSet) {
					this._legacyReferencedWorkingSetIds.add(entry.editorWorkingSet.id);
				}
			}
		} catch (error) {
			this._logService.error(error);
		}
	}

	private _loadState(): void {
		this._collectLegacyReferencedWorkingSetIds();

		// Load from new key first
		const raw = this._storageService.get(this._layoutStateStorageKey, StorageScope.WORKSPACE);
		if (raw) {
			try {
				const entries = this._isLayoutStateVersioned
					? this._parseVersionedSessionLayoutEntries(raw, this._layoutStateStorageKey)
					: JSON.parse(raw) as ISessionLayoutEntry[];
				this._applySessionLayoutEntries(entries);
				return;
			} catch (error) {
				if (this._isLayoutStateVersioned) {
					this._logService.error(error);
				}
				this._storageService.remove(this._layoutStateStorageKey, StorageScope.WORKSPACE);
			}
		}

		const legacyPresentationKey = this._legacyLayoutStateStorageKey;
		if (legacyPresentationKey) {
			const legacyPresentationRaw = this._storageService.get(legacyPresentationKey, StorageScope.WORKSPACE);
			if (legacyPresentationRaw) {
				try {
					this._applySessionLayoutEntries(JSON.parse(legacyPresentationRaw) as ISessionLayoutEntry[]);
					return;
				} catch {
				}
			}
		}

		// Migrate from legacy key (sessions.workingSets)
		const legacyKey = this._legacyWorkingSetsStorageKey;
		if (!legacyKey) {
			return;
		}
		const legacyRaw = this._storageService.get(legacyKey, StorageScope.WORKSPACE);
		if (legacyRaw) {
			try {
				type LegacyEntry = { sessionResource: string; editorWorkingSet?: IEditorWorkingSet; auxiliaryBarState?: { visible: boolean; activeViewContainerId: string | undefined } };
				for (const entry of JSON.parse(legacyRaw) as LegacyEntry[]) {
					const resource = URI.parse(entry.sessionResource);
					if (entry.editorWorkingSet) {
						this._workingSets.set(resource, entry.editorWorkingSet);
						this._unappliedWorkingSets.add(resource);
					}
					if (entry.auxiliaryBarState) {
						this._viewStateBySession.set(resource, {
							auxiliaryBarVisible: entry.auxiliaryBarState.visible,
							auxiliaryBarActiveViewContainerId: entry.auxiliaryBarState.activeViewContainerId,
						});
					}
				}
			} catch {
				// ignore corrupted data
			}
			// Remove legacy key after migration
			this._storageService.remove(legacyKey, StorageScope.WORKSPACE);
		}
	}

	private _saveState(): void {
		const shown = this._shownByMainWindow();
		const activeSession = shown?.session;
		const multipleVisible = this._sessionsService.slotPanes.get().length > 1;
		const ownerKey = shown && this._ownerKeyFor(shown);

		// [B4] Capture current state for the active session (skip multiple-visible and untitled).
		if (activeSession && ownerKey && !multipleVisible && activeSession.status.read(undefined) !== SessionStatus.Untitled) {
			this._captureActiveSessionViewState(ownerKey);
		}

		// [B4] Capture working set for the active session (skip untitled)
		if (activeSession && ownerKey && activeSession.status.read(undefined) !== SessionStatus.Untitled) {
			this._saveWorkingSet(ownerKey);
		}

		// Collect all session resources across all maps
		const allResources = new ResourceMap<true>();
		this._workingSets.forEach((_, r) => allResources.set(r, true));
		if (this._isViewStatePerSession) {
			this._viewStateBySession.forEach((_, r) => allResources.set(r, true));
		}
		if (this._isEditorPartVisibilityPerSession) {
			this._editorPartHiddenBySession.forEach((_, r) => allResources.set(r, true));
		}

		if (this._isPanelViewPerSession) {
			this._panelViewBySession.forEach((_, r) => allResources.set(r, true));
		}

		if (this._isPanelVisibilityPersisted) {
			this._panelVisibilityBySession.forEach((_, r) => allResources.set(r, true));
		}

		if (allResources.size === 0) {
			this._storageService.remove(this._layoutStateStorageKey, StorageScope.WORKSPACE);
			return;
		}

		const entries: ISessionLayoutEntry[] = [];
		allResources.forEach((_, resource) => {
			entries.push({
				sessionResource: resource.toString(),
				editorWorkingSet: this._workingSets.get(resource),
				viewState: this._isViewStatePerSession ? this._viewStateBySession.get(resource) : undefined,
				editorPartHidden: this._isEditorPartVisibilityPerSession ? this._editorPartHiddenBySession.get(resource) : undefined,
				panelViewContainerId: this._isPanelViewPerSession ? this._panelViewBySession.get(resource) : undefined,
				panelVisible: this._isPanelVisibilityPersisted ? this._panelVisibilityBySession.get(resource) : undefined,
			});
		});
		const payload: ISessionLayoutEntry[] | ISessionLayoutStateSchema = this._isLayoutStateVersioned
			? { version: SESSION_LAYOUT_STATE_SCHEMA_VERSION, entries }
			: entries;
		this._storageService.store(this._layoutStateStorageKey, JSON.stringify(payload), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	// --- Panel [B1] ---

	private _syncPanelVisibility(sessionResource: URI | undefined): void {
		if (this._isCustomViewVisible()) {
			return;
		}
		if (!sessionResource) {
			this._layoutService.setPartHidden(true, Parts.PANEL_PART);
			return;
		}

		const wasVisible = this._panelVisibilityBySession.get(sessionResource);
		// Default to hidden if we have no record for this session
		this._layoutService.setPartHidden(!(wasVisible ?? this._defaultPanelVisibility(sessionResource)), Parts.PANEL_PART);
	}

	// --- Panel view [B6] ---

	/**
	 * Restores the session's remembered panel view (falling back to the Terminal),
	 * but only while the panel is already visible — opening a pane composite would
	 * otherwise reveal the panel, whose visibility is governed elsewhere.
	 */
	private _syncPanelView(sessionResource: URI | undefined): void {
		if (this._isCustomViewVisible() || !sessionResource || !this._layoutService.isVisible(Parts.PANEL_PART)) {
			return;
		}
		const viewContainerId = this._panelViewBySession.get(sessionResource) ?? TERMINAL_VIEW_ID;
		if (this._paneCompositePartService.getActivePaneComposite(ViewContainerLocation.Panel)?.getId() === viewContainerId) {
			return;
		}
		this._paneCompositePartService.openPaneComposite(viewContainerId, ViewContainerLocation.Panel);
	}

	// --- Editor working sets [B2] ---

	private async _applyWorkingSet(sessionResource: URI | undefined, owner: ISessionEditorWorkingSetOwner | undefined, options?: { readonly isInitialRestore?: boolean }): Promise<void> {
		// Restoring a session's editor working set must never pull keyboard focus
		// into the editor area. Focus during a session switch is owned by the
		// switch itself (it moves focus into the active session's chat input, or
		// leaves it on the panel); letting the editor restore grab focus would
		// steal it from the chat input whenever the target session has editors
		// open.
		const preserveFocus = true;
		const workingSetOptions = { preserveFocus, scope: 'mainWindow' } as const;
		const workingSet: IEditorWorkingSet | 'empty' = sessionResource
			? (this._workingSets.get(sessionResource) ?? 'empty')
			: 'empty';
		this._onWillApplyWorkingSet(workingSet);

		const chatLayoutSnapshot = this._chatLayoutContext?.state.get();
		const isStaleChatOwner = (): boolean => !!chatLayoutSnapshot?.owner && !this._chatLayoutContext!.isCurrent(chatLayoutSnapshot);

		return this._workingSetSequencer.queue(async () => {
			if (isStaleChatOwner() || !this._editorWorkingSetService.beginApply(owner)) {
				return;
			}
			if (sessionResource) {
				this._unappliedWorkingSets.delete(sessionResource);
			}
			if (workingSet === 'empty' && sessionResource && isEqual(sessionResource, this._workingSetAdoptingReplacement)) {
				this._workingSetAdoptingReplacement = undefined;
				return;
			}
			// When multiple sessions are visible, applying a working set must never
			// change the visibility of the editor part: the editor area is shared
			// across the visible sessions and its visibility is controlled by the
			// user (and by direct editor open/close events outside this path).
			if (this._sessionsService.slotPanes.get().length > 1) {
				const suppression = this._layoutService.suppressEditorPartAutoVisibility();
				try {
					await this._editorGroupsService.applyWorkingSet(workingSet, workingSetOptions);
				} finally {
					suppression.dispose();
				}
				return;
			}

			const isModal = this._useModalConfigObs.get() === 'all';
			// The user may have hidden the editor part for this session (e.g. by
			// closing the Side Panel while keeping editors open). Restore it as
			// left instead of forcing the editor part back open on switch. A
			// draft→committed submit records the draft's editor-part visibility onto
			// the committed session (see `_onSessionReplaced`), so this restores the
			// submitted layout too.
			const editorPartHidden = this._isEditorPartVisibilityPerSession && sessionResource
				? this._editorPartHiddenBySession.get(sessionResource) === true
				: false;
			const revealEditorPart = !options?.isInitialRestore
				&& this._shouldRevealEditorPartOnApply(editorPartHidden, isModal);
			// Restore a session that had its (docked) editor part closed by actively
			// hiding it, so returning from a session that had it open does not leave
			// it visible. Mutually exclusive with revealing.
			const hideEditorPart = !options?.isInitialRestore
				&& !revealEditorPart
				&& this._shouldHideEditorPartOnApply(editorPartHidden);

			if (workingSet === 'empty') {
				await this._editorGroupsService.applyWorkingSet(workingSet, workingSetOptions);
				if (isStaleChatOwner()) {
					return;
				}
				if (this._shouldRevealEditorPartForEmptyWorkingSet(revealEditorPart) && !this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
					this._revealEditorPartForWorkingSet();
				} else if (hideEditorPart && this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
					this._hideEditorPartForWorkingSet();
				}
				return;
			}

			// On the initial restore after a reload, preserve the editor part
			// visibility that the workbench already restored.
			if (options?.isInitialRestore) {
				const suppression = this._layoutService.suppressEditorPartAutoVisibility();
				try {
					await this._editorGroupsService.applyWorkingSet(workingSet, workingSetOptions);
				} finally {
					suppression.dispose();
				}
				if (isStaleChatOwner()) {
					return;
				}
				if (this._shouldHideEditorPartOnApply(editorPartHidden) && this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
					this._hideEditorPartForWorkingSet();
				}
				return;
			}

			if (revealEditorPart && !this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				this._revealEditorPartForWorkingSet();
			} else if (hideEditorPart && this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				this._hideEditorPartForWorkingSet();
			}

			const result = await this._editorGroupsService.applyWorkingSet(workingSet, workingSetOptions);
			if (isStaleChatOwner()) {
				return;
			}
			if (revealEditorPart && result && !this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				this._revealEditorPartForWorkingSet();
			} else if (hideEditorPart && this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				this._hideEditorPartForWorkingSet();
			}
		});
	}

	private _saveOutgoingWorkingSet(sessionResource: URI): void {
		this._discardEmptyUntitledEditorsWithPath();
		this._saveWorkingSet(sessionResource);
	}

	/**
	 * Discards empty untitled editors that are bound to a file path (for example a link to a
	 * file that does not exist). Such editors are always dirty, so applying a working set keeps
	 * them open and they would otherwise be captured into every session's working set and
	 * reappear after being closed. Discarding disposes the inputs, which are skipped when the
	 * working set is serialized. Untitled editors with content are never discarded.
	 */
	private _discardEmptyUntitledEditorsWithPath(): void {
		const ownedGroups = this._editorGroupsService.parts
			.filter(part => !part.isTransient && part.windowId === mainWindow.vscodeWindowId)
			.flatMap(part => part.groups);
		const ownedGroupIds = new Set(ownedGroups.map(group => group.id));
		const externalResources = new ResourceSet();
		for (const group of this._editorGroupsService.groups) {
			if (ownedGroupIds.has(group.id)) {
				continue;
			}
			for (const editor of group.editors) {
				const resources = EditorResourceAccessor.getCanonicalUri(editor, { supportSideBySide: SideBySideEditor.BOTH });
				for (const resource of URI.isUri(resources) ? [resources] : [resources?.primary, resources?.secondary]) {
					if (resource) {
						externalResources.add(resource);
					}
				}
			}
		}
		for (const group of ownedGroups) {
			for (const editor of group.editors) {
				const resource = editor.resource;
				if (!resource || externalResources.has(resource) || !this._untitledTextEditorService.isUntitledWithAssociatedResource(resource)) {
					continue;
				}
				const model = this._untitledTextEditorService.get(resource);
				if (model?.isResolved() && model.textEditorModel.getValueLength() === 0) {
					model.revert().catch(onUnexpectedError);
				}
			}
		}
	}

	private _saveWorkingSet(sessionResource: URI): void {
		if (this._pendingEditorWorkingSetRestore && isEqual(this._pendingEditorWorkingSetRestore.key, sessionResource)
			&& !isEqual(this._settledEditorWorkingSetKey, sessionResource)) {
			return;
		}
		const mainEditors = this._editorGroupsService.mainPart.groups.flatMap(group => group.editors);
		if (this._workingSets.has(sessionResource) && this._unappliedWorkingSets.has(sessionResource) && mainEditors.length > 0 && mainEditors.every(editor => editor instanceof EmptyFileEditorInput)) {
			return;
		}
		this._deleteWorkingSet(sessionResource);

		// Note: the editor part's hidden state is captured eagerly by the [B2]
		// part-visibility listener at the moment the user changes it, not here —
		// re-reading it lazily at switch-away time races with the incoming
		// session's async layout restore and could record the wrong value.

		if (mainEditors.length > 0) {
			const workingSetName = `session-working-set:${sessionResource.toString()}`;
			const workingSet = this._editorGroupsService.saveWorkingSet(workingSetName, { scope: 'mainWindow' });
			this._workingSets.set(sessionResource, workingSet);
			this._unappliedWorkingSets.add(sessionResource);
		}
	}

	private _takeStashedEditors(session: ISession, chatResource: URI): IStashedSessionEditors | undefined {
		const key = this._ownerKeyForChat(session.resource, chatResource, session.mainChat.get().resource);
		const workingSet = key && this._workingSets.get(key);
		if (!key || !workingSet) {
			return undefined;
		}
		const resolved = this._editorGroupsService.resolveWorkingSet(workingSet);
		if (!resolved) {
			return undefined;
		}

		this._workingSets.delete(key);
		const lease: { key: URI | undefined } = { key };
		this._stashLeases.add(lease);
		let settled = false;
		return {
			editors: resolved.editors,
			activeEditor: resolved.activeEditor,
			accept: () => {
				if (!settled) {
					settled = true;
					this._stashLeases.delete(lease);
					resolved.dispose();
					this._releaseWorkingSetReference(workingSet);
				}
			},
			dispose: () => {
				if (settled) {
					return;
				}
				settled = true;
				this._stashLeases.delete(lease);
				resolved.dispose();
				if (!lease.key || this._workingSets.has(lease.key)) {
					this._releaseWorkingSetReference(workingSet);
				} else {
					this._workingSets.set(lease.key, workingSet);
					this._reapplyRolledBackWorkingSet(lease.key);
				}
			}
		};
	}

	private _reapplyRolledBackWorkingSet(key: URI): void {
		const target = this._currentWorkingSetTarget;
		if (!target?.owner || !isEqual(target.key, key)) {
			return;
		}
		const mainEditors = this._editorGroupsService.mainPart.groups.flatMap(group => group.editors);
		if (mainEditors.some(editor => !(editor instanceof EmptyFileEditorInput))) {
			return;
		}
		this._applyPendingEditorWorkingSetRestore({
			key,
			owner: target.owner,
			isInitialRestore: false,
			restore: this._editorWorkingSetService.beginRestore(target.owner),
		});
	}

	private _forgetStashLeases(key: URI): void {
		for (const lease of this._stashLeases) {
			if (lease.key && isEqual(lease.key, key)) {
				lease.key = undefined;
			}
		}
	}

	private _deleteWorkingSet(sessionResource: URI): void {
		const existingWorkingSet = this._workingSets.get(sessionResource);
		if (!existingWorkingSet) {
			return;
		}

		this._workingSets.delete(sessionResource);
		this._releaseWorkingSetReference(existingWorkingSet);
	}

	private _isWorkingSetStillReferenced(workingSet: IEditorWorkingSet): boolean {
		if (this._legacyReferencedWorkingSetIds.has(workingSet.id)) {
			return true;
		}
		for (const tracked of this._workingSets.values()) {
			if (tracked.id === workingSet.id) {
				return true;
			}
		}
		return false;
	}

	private _releaseWorkingSetReference(workingSet: IEditorWorkingSet): void {
		if (!this._isWorkingSetStillReferenced(workingSet)) {
			this._editorGroupsService.deleteWorkingSet(workingSet);
		}
	}
}
