/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { Event } from '../../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { combinedDisposable, IDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, IReader, observableFromEvent, observableSignal } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize2 } from '../../../../../nls.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ActiveEditorContext, AuxiliaryBarVisibleContext, IsAuxiliaryWindowContext, IsSessionsWindowContext, IsTopRightEditorGroupContext, MainEditorAreaVisibleContext } from '../../../../../workbench/common/contextkeys.js';
import { GroupModelChangeKind, isEditorCommandsContext } from '../../../../../workbench/common/editor.js';
import { EditorInput } from '../../../../../workbench/common/editor/editorInput.js';
import { ActiveMultiDiffEditorHasFileListContext, MultiDiffEditorFileListEnabledContext, MultiDiffEditorFileListPositionContext, MultiDiffEditorFileListViewModeContext, toggleMultiDiffEditorFileList } from '../../../../../workbench/contrib/multiDiffEditor/common/multiDiffEditor.js';
import { IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { IAgentWorkbenchLayoutService, ISidePaneState, ISidePaneToggleEvent } from '../../../../browser/workbench.js';
import { DesktopChangesEditorTransitionContext, DesktopLayoutContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { HasDockedDetailsContext } from '../../../../common/agentsWindowContextKeys.js';
import { DockedEditorInput } from '../../../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { ISessionWorkspace, isSessionCreated, SessionStatus, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionChangesService } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { SessionChangesEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { EmptyFileEditorInput } from '../../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { ChatEditorInput } from '../../../../../workbench/contrib/sessions/browser/chatEditor/chatEditor.js';
import { DetailPanelTarget, DesktopDetailPanelCoordinator } from './desktopDetailPanelCoordinator.js';
import { DesktopDockedTabsCoordinator } from './desktopDockedTabsCoordinator.js';
import { FilesDetailsState, getFilesDetailsState, getFloatingMarkdownDetailsState, getLayoutWorkspace, isChangesEditorInput, isEditorWithoutDockedDetails, isMainPartEmpty, isQuickChatShown } from './desktopSharedHelpers.js';
import { IDesktopLayoutContext, DesktopLayoutStrategy } from './desktopLayoutStrategy.js';
import { ISidePaneVisibilityState, SessionVisibilityProfile, DesktopVisibilityProfileStore } from './desktopVisibilityProfileStore.js';
import { ISessionEditorWorkingSetService } from '../../common/sessionEditorWorkingSet.js';
import { IShownChat } from '../../../../../workbench/services/sessions/common/sessionPane.js';

/** Command that toggles the desktop detail panel (auxiliary bar) from the editor header. */
export const TOGGLE_DETAILS_COMMAND_ID = 'workbench.action.agentSessions.toggleDetails';
const desktopHeaderToggleDetailsOrder = 10;

/**
 * Whether Toggle Details toggles the changed files list of the multi diff editor shown in
 * the editor area instead of the detail panel. Evaluated against an editor group's context.
 * The detail panel is hidden while a multi diff editor is active, whether docked or floating.
 */
const toggleMultiDiffEditorFileListContext = ContextKeyExpr.and(
	MainEditorAreaVisibleContext,
	ActiveMultiDiffEditorHasFileListContext)!;

/**
 * Behaviour for the **Existing Session** lifecycle stage — a created, workspace-backed
 * session:
 *  - the shared Existing Session Editor visibility profile, applied on entry and captured
 *    while the user adjusts it;
 *  - detecting a New→Existing submit and, at that moment, capturing the *current* on-screen
 *    composition into **both** the New and Existing profiles so the view never jumps;
 *  - the detail-panel mapping while an Existing Session is active;
 *  - the Toggle Details command (kind-agnostic — it also applies while a New Session's docked
 *    tabs are visible — hosted here since Existing is the steady-state default);
 *  - owning (constructing/disposing) the shared {@link DesktopDockedTabsCoordinator}, whose
 *    managed-tabs reconcile pipeline and detail-only editor-area collapse must stay
 *    single-instance across the New→Existing submit transition — see its doc comment.
 */
export class DesktopExistingSessionStrategy extends DesktopLayoutStrategy {

	private _managedTabs: DesktopDockedTabsCoordinator | undefined;
	/** Whether Details are hidden for a side chat tab of a Quick Chat; see {@link _syncSideChatDetailVisibility}. */
	private _detailsHiddenForSideChat = false;

	constructor(
		ctx: IDesktopLayoutContext,
		private readonly _visibilityStore: DesktopVisibilityProfileStore,
		private readonly _detailPanel: DesktopDetailPanelCoordinator,
		@IAgentWorkbenchLayoutService private readonly _layoutService: IAgentWorkbenchLayoutService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupsService: IEditorGroupsService,
		@ISessionChangesService private readonly _sessionChangesService: ISessionChangesService,
		@ISessionEditorWorkingSetService private readonly _editorWorkingSetService: ISessionEditorWorkingSetService,
	) {
		super(ctx);

		this._registerVisibility();
		this._registerEmptyGroupClose();
		this._registerDetailPanel();
		this._register(this._registerToggleDetailsAction());
	}

	/** Toggle the detail panel and return whether it is now visible. */
	toggleDetails(): boolean {
		const nowVisible = !this._layoutService.isVisible(Parts.AUXILIARYBAR_PART);
		const activeEditor = this._editorService.activeEditor;
		if (nowVisible && this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)
			&& activeEditor && isChangesEditorInput(activeEditor, this._sessionChangesService)
			&& !this._detailPanel.hasChangesDetails.get()) {
			return false;
		}
		this._layoutService.setPartHidden(!nowVisible, Parts.AUXILIARYBAR_PART);
		return nowVisible;
	}

	private _registerEmptyGroupClose(): void {
		// Close the whole pane before detail synchronization can persist its combined width as Editor-only.
		this._register(this._editorService.onDidEditorsChange(event => {
			if (!event || event.event.kind !== GroupModelChangeKind.EDITOR_CLOSE) {
				return;
			}

			const shown = this._ctx.shownByMainWindow();
			if (this._ctx.isRestoringSessionLayout
				|| this._otherSessionShown()
				|| this._layoutService.isEditorPartAutoVisibilitySuppressed()
				|| !shown
				|| isQuickChatShown(shown)
				|| !isSessionCreated(shown.session)
				|| !getLayoutWorkspace(shown)
				|| !isMainPartEmpty(this._editorGroupsService)) {
				return;
			}

			this._layoutService.hideSidePane();
		}));
	}

	/**
	 * Constructs and owns the shared managed-tabs coordinator, and registers this strategy's
	 * "activate Changes on submit" supplement to it. Deferred to `LifecyclePhase.Restored` by
	 * the controller (mirrors the original managed-tabs/editor-collapse strategies' timing) so
	 * the reconcile pipeline only starts once the workbench's restored editor group exists.
	 */
	registerManagedTabs(managedTabs: DesktopDockedTabsCoordinator): void {
		this._managedTabs = managedTabs;
		this._registerManagedTabsSupplement();
	}

	private get managedTabs(): DesktopDockedTabsCoordinator {
		if (!this._managedTabs) {
			throw new Error('DesktopExistingSessionStrategy: managed tabs accessed before registerManagedTabs()');
		}
		return this._managedTabs;
	}

	// --- Side-pane visibility ------------------------------------------------------------

	private _registerVisibility(): void {
		let initialized = false;
		let wasExistingActive = false;
		let previousQuickChatResource: URI | undefined;
		let previousIsCreated: boolean | undefined;
		let previousSession: ISession | undefined;
		let previousOwnerKey: URI | undefined;
		let wasSuspended = false;
		let togglingSidePane = false;
		let draftCompositionChosen = false;
		let pendingComposition: { readonly ownerKey: URI; readonly state: ISidePaneVisibilityState; readonly reveal: boolean } | undefined;
		this._register(autorun(reader => {
			const shown = this._ctx.shownByMainWindow(reader);
			const activeSession = shown?.session;
			const isQuickChat = isQuickChatShown(shown, reader);
			const perChatLayout = this._ctx.chatLayoutActive(reader) && !this._ctx.sharedChatLayout;
			const restoringWorkingSet = perChatLayout && this._editorWorkingSetService.restoreState.read(reader).restoring;

			if (this._ctx.chatLayoutSuspended(reader)) {
				pendingComposition = undefined;
				wasSuspended = true;
				return;
			}
			const resuming = wasSuspended;
			wasSuspended = false;

			const wasQuickChatActive = previousQuickChatResource !== undefined;
			const isWorkspaceConversion = !isQuickChat && !!shown && isEqual(previousQuickChatResource, shown.chat.resource);
			previousQuickChatResource = isQuickChat ? shown?.chat.resource : undefined;
			if (isWorkspaceConversion && !this._ctx.sharedChatLayout) {
				this._captureExistingProfile();
			}

			const ownerKey = this._ctx.chatLayoutActive(reader) && shown ? this._ctx.ownerKeyFor(shown, reader) : undefined;

			// A maximized pane resuming from the phone layout restores its composition as a lone pane does, once its working set is restored.
			if (this._multipleLayoutOwnersVisible(reader, resuming || (!!pendingComposition && isEqual(pendingComposition.ownerKey, ownerKey)))) {
				pendingComposition = undefined;
				if (!this._ctx.chatLayoutActive(reader) || this._ctx.sharedChatLayout) {
					const workspace = shown?.chat.workspace.read(reader);
					const isCreated = isSessionCreated(activeSession, reader);
					if ((!isWorkspaceConversion || this._ctx.sharedChatLayout) && shown && !isQuickChat && workspace && isCreated === true) {
						const resolved = this._resolveComposition(shown, ownerKey);
						this._ctx.withSessionLayoutRestore(() => this._apply(resolved, !ownerKey));
					}
				}
				wasExistingActive = false;
				previousOwnerKey = ownerKey;
				return;
			}

			if (!shown || !activeSession) {
				pendingComposition = undefined;
				previousOwnerKey = ownerKey;
				return;
			}

			if (isQuickChat) {
				pendingComposition = undefined;
				wasExistingActive = false;
				previousOwnerKey = ownerKey;
				return;
			}

			const isCreated = isSessionCreated(activeSession, reader);
			const sessionChanged = previousSession !== undefined && !isEqual(previousSession.resource, activeSession.resource);
			const ownerChanged = !sessionChanged && ownerKey !== undefined && (resuming || !isEqual(previousOwnerKey, ownerKey));
			const isSubmit = !wasQuickChatActive && previousIsCreated === false && isCreated
				&& (previousSession === activeSession || isSessionCreated(previousSession));
			if (isSubmit && !this._ctx.sharedChatLayout && (this._ctx.chatLayoutActive(reader) || draftCompositionChosen)) {
				this._captureExistingProfile();
			}

			if (isCreated) {
				if ((this._ctx.sharedChatLayout && (isSubmit || isWorkspaceConversion))
					|| (!isSubmit && !isWorkspaceConversion && (!initialized || !wasExistingActive || wasQuickChatActive || sessionChanged || ownerChanged))) {
					const compositionKey = this._ctx.chatLayoutActive(reader) ? this._ctx.compositionKeyFor(shown, reader) : undefined;
					const revealSavedComposition = !this._ctx.sharedChatLayout && initialized && !!compositionKey && this._ctx.compositionStore.get(compositionKey) !== undefined;
					const state = this._resolveComposition(shown, ownerKey);
					if (perChatLayout && ownerKey) {
						pendingComposition = { ownerKey, state, reveal: revealSavedComposition || this._layoutService.isSidePaneVisible() };
						if (restoringWorkingSet && shown.chat.status.read(reader) !== SessionStatus.Untitled) {
							this._ctx.withSessionLayoutRestore(() => this._apply({ editorVisible: false, auxiliaryBarVisible: false }));
						}
					} else {
						this._ctx.withSessionLayoutRestore(() => this._apply(state, false, revealSavedComposition));
					}
				}
				wasExistingActive = true;
			} else {
				pendingComposition = undefined;
				wasExistingActive = false;
			}

			if (pendingComposition && !restoringWorkingSet && isEqual(pendingComposition.ownerKey, ownerKey)) {
				const { state, reveal } = pendingComposition;
				pendingComposition = undefined;
				this._ctx.withSessionLayoutRestore(() => this._apply(state, false, reveal));
			}

			if (isCreated !== false || !isEqual(previousSession?.resource, activeSession.resource)) {
				draftCompositionChosen = false;
			}
			previousIsCreated = isCreated;
			previousSession = activeSession;
			previousOwnerKey = ownerKey;
			initialized = true;
		}));

		this._register(this._layoutService.onDidChangePartVisibility(e => {
			if (e.partId !== Parts.EDITOR_PART && e.partId !== Parts.AUXILIARYBAR_PART) {
				return;
			}
			if (togglingSidePane || (e.partId === Parts.AUXILIARYBAR_PART && this._detailPanel.changingVisibility)) {
				return;
			}
			if (!this._ctx.isRestoringSessionLayout && !this._layoutService.isEditorPartAutoVisibilitySuppressed() && this._isDraftActive()) {
				draftCompositionChosen = true;
			}
			this._captureExistingProfileIfApplicable();
		}));
		this._register(this._layoutService.onWillToggleSidePane(() => {
			pendingComposition = undefined;
			togglingSidePane = true;
			this._capturePreHideComposition();
		}));
		this._register(this._layoutService.onDidRevealSidePane(() => {
			pendingComposition = undefined;
		}));
		this._register(this._layoutService.onDidToggleSidePane(e => {
			try {
				if (this._isDraftActive()) {
					draftCompositionChosen = true;
				}
				this._correctToggleReopen(e);
				this._captureExistingProfileIfApplicable();
			} finally {
				togglingSidePane = false;
			}
		}));
	}

	private _isDraftActive(): boolean {
		const shown = this._ctx.shownByMainWindow();
		return !!shown && !isQuickChatShown(shown) && !isSessionCreated(shown.session);
	}

	private _capturePreHideComposition(): void {
		if (!this._ctx.chatLayoutActive() || this._ctx.chatLayoutSuspended()
			|| (this._ctx.multipleChatsVisibleObs.get() && !this._ctx.sharedChatLayout)
			|| !this._layoutService.isSidePaneVisible()) {
			return;
		}
		const ownerKey = this._activeOwnerKey();
		if (!ownerKey) {
			return;
		}
		this._ctx.compositionStore.setPreHide(ownerKey, {
			editor: this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow),
			auxiliaryBar: this._detailPanel.intendedVisible,
		});
	}

	private _correctToggleReopen(e: ISidePaneToggleEvent): void {
		const wasFullyHidden = !e.before.editor && !e.before.auxiliaryBar;
		const nowVisible = e.after.editor || e.after.auxiliaryBar;
		if (!wasFullyHidden || !nowVisible || this._ctx.chatLayoutSuspended()
			|| (this._ctx.multipleChatsVisibleObs.get() && !this._ctx.sharedChatLayout)) {
			return;
		}
		let composition = this._getToggleReopenComposition();
		if (!composition || (!composition.editor && !composition.auxiliaryBar)) {
			return;
		}
		const shown = this._ctx.shownByMainWindow();
		if (this._ctx.chatLayoutActive() && !this._ctx.sharedChatLayout
			&& shown && isSessionCreated(shown.session)
			&& shown.chat.status.get() !== SessionStatus.Untitled
			&& !composition.editor && composition.auxiliaryBar) {
			composition = { editor: true, auxiliaryBar: true };
		}
		if (composition.editor !== e.after.editor || composition.auxiliaryBar !== e.after.auxiliaryBar) {
			this._layoutService.restoreSidePaneComposition(composition);
		}
	}

	private _getToggleReopenComposition(): ISidePaneState | undefined {
		const shown = this._ctx.shownByMainWindow();
		const activeSession = shown?.session;
		if (!shown || !activeSession || isQuickChatShown(shown)) {
			return undefined;
		}
		const ownerKey = this._ctx.chatLayoutActive() ? this._ctx.compositionKeyFor(shown) : undefined;
		if (ownerKey) {
			const saved = this._ctx.compositionStore.getPreHide(ownerKey) ?? this._ctx.compositionStore.get(ownerKey);
			if (saved) {
				return saved;
			}
		}
		if (!isSessionCreated(activeSession)) {
			return undefined;
		}
		const state = this._visibilityStore.get(SessionVisibilityProfile.Existing);
		return { editor: state.editorVisible, auxiliaryBar: state.auxiliaryBarVisible };
	}

	private _activeOwnerKey(): URI | undefined {
		const shown = this._ctx.shownByMainWindow();
		return shown && !isQuickChatShown(shown) ? this._ctx.compositionKeyFor(shown) : undefined;
	}

	private _resolveComposition(shown: IShownChat, ownerKey: URI | undefined): { readonly editorVisible: boolean; readonly auxiliaryBarVisible: boolean } {
		if (!ownerKey) {
			return this._visibilityStore.get(SessionVisibilityProfile.Existing);
		}
		const compositionKey = this._ctx.compositionKeyFor(shown);
		const stored = compositionKey && this._ctx.compositionStore.get(compositionKey);
		if (stored) {
			return { editorVisible: stored.editor, auxiliaryBarVisible: stored.auxiliaryBar };
		}
		const state = this._visibilityStore.get(SessionVisibilityProfile.Existing);
		// Defaults applied to a closed side pane are never shown, so recording them would make a
		// later visit reveal a pane that this owner never had open.
		if (compositionKey && (this._ctx.sharedChatLayout || this._layoutService.isSidePaneVisible())) {
			this._ctx.compositionStore.set(compositionKey, { editor: state.editorVisible, auxiliaryBar: state.auxiliaryBarVisible });
		}
		return state;
	}

	private _captureExistingProfileIfApplicable(): void {
		if (this._ctx.isRestoringSessionLayout || this._ctx.chatLayoutSuspended()) {
			return;
		}
		const shown = this._ctx.shownByMainWindow();
		const activeSession = shown?.session;
		if (this._ctx.multipleChatsVisibleObs.get()) {
			const ownerKey = shown && this._ctx.chatLayoutActive() ? this._ctx.ownerKeyFor(shown) : undefined;
			if (!ownerKey || !this._ctx.sharedChatLayout) {
				return;
			}
		}
		if (!shown || !activeSession || isQuickChatShown(shown) || !isSessionCreated(activeSession)
			|| (this._ctx.sharedChatLayout && !shown.chat.workspace.get())
			|| this._layoutService.isEditorMaximized() || this._layoutService.isVisible(Parts.CUSTOM_VIEW_GRID_PART)) {
			return;
		}
		this._captureExistingProfile();
	}

	private _captureExistingProfile(): void {
		if (this._ctx.chatLayoutSuspended()) {
			return;
		}
		const state = {
			editorVisible: this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow),
			auxiliaryBarVisible: this._detailPanel.intendedVisible,
		};

		if (this._ctx.chatLayoutActive()) {
			const shown = this._ctx.shownByMainWindow();
			const ownerKey = shown && this._ctx.compositionKeyFor(shown);
			if (ownerKey) {
				this._ctx.compositionStore.set(ownerKey, { editor: state.editorVisible, auxiliaryBar: state.auxiliaryBarVisible });
			}
			return;
		}
		this._visibilityStore.set(SessionVisibilityProfile.Existing, state);
	}

	private _apply(state: { readonly editorVisible: boolean; readonly auxiliaryBarVisible: boolean }, revealOnly = false, revealSavedComposition = false): void {
		const draftDetailsOnly = !state.editorVisible && state.auxiliaryBarVisible
			&& this._ctx.shownByMainWindow()?.chat.status.get() === SessionStatus.Untitled;
		if (this._ctx.chatLayoutActive() && !this._ctx.sharedChatLayout
			&& !draftDetailsOnly
			&& (!state.editorVisible || !this._editorGroupsService.mainPart.groups.some(group => group.editors.some(editor => !(editor instanceof DockedEditorInput))))) {
			state = { editorVisible: false, auxiliaryBarVisible: false };
		}
		this._detailPanel.resetTransientVisibility();
		const sidePaneVisible = this._layoutService.isSidePaneVisible();
		const suppression = this._layoutService.suppressEditorPartAutoVisibility();
		try {
			if (!revealOnly && !state.editorVisible && this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				this._layoutService.setPartHidden(true, Parts.EDITOR_PART);
			}
			if (!revealOnly && !state.auxiliaryBarVisible && this._layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
				this._layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			}
			if ((sidePaneVisible || revealSavedComposition) && state.auxiliaryBarVisible && !this._layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
				this._layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);
			}
			if ((sidePaneVisible || revealSavedComposition) && state.editorVisible && !this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				this._layoutService.setPartHidden(false, Parts.EDITOR_PART);
			}
		} finally {
			suppression.dispose();
		}
	}

	// --- Detail panel ----------------------------------------------------------------------

	private _registerDetailPanel(): void {
		const layoutRestored = observableSignal(this);
		const activeEditorObs = observableFromEvent(this, this._editorService.onDidActiveEditorChange, () => this._editorService.activeEditor);
		const mainPartEmptyObs = observableFromEvent(this, Event.any(this._editorService.onDidActiveEditorChange, this._editorService.onDidEditorsChange, this._editorService.onDidCloseEditor), () => isMainPartEmpty(this._editorGroupsService));
		const editorPartVisibleObs = observableFromEvent(this, this._layoutService.onDidChangePartVisibility, () => this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow));
		const editorMaximizedObs = observableFromEvent(this, this._layoutService.onDidChangeEditorMaximized, () => this._layoutService.isEditorMaximized());
		const detailVisibleObs = observableFromEvent(this, this._layoutService.onDidChangePartVisibility, () => this._layoutService.isVisible(Parts.AUXILIARYBAR_PART));
		const floatingDetailsObs = observableFromEvent(this, this._layoutService.onDidChangeAuxiliaryBarFloating, () => this._layoutService.isAuxiliaryBarFloating());
		let initialized = false;
		let wasExistingActive = false;
		let activeSessionKey: string | undefined;
		let pendingSessionKey: string | undefined;
		let pendingOutgoingEditor: EditorInput | undefined;
		let previousActiveEditor: EditorInput | undefined;
		let previousEditorPartVisible = false;
		let previousEditorSessionKey: string | undefined;
		let previousQuickChatResource: URI | undefined;

		const sync = (reader: IReader | undefined) => {
			layoutRestored.read(reader);
			if (this._ctx.chatLayoutSuspended(reader)) {
				return;
			}
			const shown = this._ctx.shownByMainWindow(reader);
			const activeSession = shown?.session;
			const isQuickChat = isQuickChatShown(shown, reader);
			const isWorkspaceConversion = !isQuickChat && !!shown && isEqual(previousQuickChatResource, shown.chat.resource);
			if (!isWorkspaceConversion) {
				previousQuickChatResource = isQuickChat ? shown?.chat.resource : undefined;
			}
			const workspace = shown?.chat.workspace.read(reader);
			if (!shown || !activeSession
				|| isQuickChat
				|| !workspace
				|| !isSessionCreated(activeSession, reader)) {
				wasExistingActive = false;
				previousActiveEditor = undefined;
				previousEditorPartVisible = false;
				previousEditorSessionKey = undefined;
				this._syncSideChatDetailVisibility(isQuickChat && activeEditorObs.read(reader) instanceof ChatEditorInput && editorPartVisibleObs.read(reader));
				return;
			}
			previousQuickChatResource = undefined;
			// The session's own rules decide its Details from now on.
			this._detailsHiddenForSideChat = false;

			const sessionKey = this._ctx.ownerKeyFor(shown, reader)?.toString();
			const sessionChanged = activeSessionKey !== undefined && activeSessionKey !== sessionKey;
			if (!wasExistingActive || sessionChanged) {
				activeSessionKey = sessionKey;
				wasExistingActive = true;
				if (initialized && !isWorkspaceConversion) {
					pendingSessionKey = sessionKey;
					pendingOutgoingEditor = this._editorService.activeEditor;
				}
				initialized = true;
			}
			if (isWorkspaceConversion) {
				pendingSessionKey = undefined;
				pendingOutgoingEditor = undefined;
				this._detailPanel.resetTransientVisibility();
			}

			const activeEditor = activeEditorObs.read(reader);
			const mainPartEmpty = mainPartEmptyObs.read(reader);
			const editorMaximized = editorMaximizedObs.read(reader);
			const editorPartVisible = editorPartVisibleObs.read(reader);
			if (mainPartEmpty && editorPartVisible) {
				// Revealing the side pane shows the editor before the detail; re-evaluate once the
				// detail appears so it stays hidden beside an empty editor group.
				detailVisibleObs.read(reader);
			}
			if (pendingSessionKey && activeEditor && activeEditor !== pendingOutgoingEditor) {
				pendingSessionKey = undefined;
				pendingOutgoingEditor = undefined;
			}
			if (pendingSessionKey) {
				return;
			}

			const emptyFilesShown = activeEditor instanceof EmptyFileEditorInput
				&& editorPartVisible
				&& (activeEditor !== previousActiveEditor || !previousEditorPartVisible || sessionKey !== previousEditorSessionKey);
			previousActiveEditor = activeEditor;
			previousEditorPartVisible = editorPartVisible;
			previousEditorSessionKey = sessionKey;
			const target = this._computeTarget(reader, activeEditor, mainPartEmpty, editorMaximized, editorPartVisible, workspace, floatingDetailsObs.read(reader));
			if (target === DetailPanelTarget.EditorHidden && activeEditor && isChangesEditorInput(activeEditor, this._sessionChangesService)) {
				detailVisibleObs.read(reader);
			} else if (target === DetailPanelTarget.EditorHidden) {
				this._detailPanel.detailsRevealed.read(reader);
			}
			const revealOnly = this._multipleLayoutOwnersVisible(reader);
			if (!isWorkspaceConversion) {
				this._syncDetailVisibility(target, revealOnly, emptyFilesShown);
			}
			this._detailPanel.sync(target);
		};

		this._register(autorun(sync));
		this._register(this._ctx.onDidEndSessionLayoutRestore(() => {
			const shown = this._ctx.shownByMainWindow();
			if (pendingSessionKey && (!shown || this._ctx.ownerKeyFor(shown)?.toString() !== pendingSessionKey)) {
				return;
			}
			pendingSessionKey = undefined;
			pendingOutgoingEditor = undefined;
			layoutRestored.trigger(undefined);
		}));
	}

	/**
	 * A Quick Chat does not choose its Details by its active tab, but beside a side chat tab, which shows a chat, they have
	 * nothing to show: they hide while it is the active tab of the shown editor area, and come back once another tab is.
	 */
	private _syncSideChatDetailVisibility(sideChatActive: boolean): void {
		if (this._ctx.isRestoringSessionLayout) {
			return;
		}
		if (sideChatActive) {
			if (this._layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
				this._detailPanel.setHiddenTransiently(true, true);
				this._detailsHiddenForSideChat = true;
			}
			return;
		}
		if (this._detailsHiddenForSideChat) {
			this._detailsHiddenForSideChat = false;
			if (this._detailPanel.hiddenByEditor && this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
				this._detailPanel.setHiddenTransiently(false);
			}
		}
	}

	private _syncDetailVisibility(target: DetailPanelTarget, revealOnly: boolean, emptyFilesShown: boolean): void {
		const detailVisible = this._layoutService.isVisible(Parts.AUXILIARYBAR_PART);
		if (emptyFilesShown && !detailVisible) {
			this._detailPanel.setHiddenTransiently(false);
			return;
		}
		if (this._ctx.isRestoringSessionLayout || target === DetailPanelTarget.Preserve) {
			return;
		}

		if (target === DetailPanelTarget.Hidden || target === DetailPanelTarget.EditorHidden || target === DetailPanelTarget.FilesHidden) {
			const hiddenByEditor = target === DetailPanelTarget.EditorHidden || target === DetailPanelTarget.FilesHidden;
			if ((hiddenByEditor || !revealOnly) && detailVisible) {
				this._detailPanel.setHiddenTransiently(true, hiddenByEditor);
			}
			return;
		}

		if (!this._detailPanel.hiddenTransiently || (revealOnly && !this._detailPanel.hiddenByEditor) || !this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow)) {
			return;
		}
		this._detailPanel.setHiddenTransiently(false);
	}

	private _computeTarget(reader: IReader | undefined, activeEditor: EditorInput | undefined, mainPartEmpty: boolean, editorMaximized: boolean, editorPartVisible: boolean, workspace: ISessionWorkspace, floatingDetails: boolean): DetailPanelTarget {
		if (mainPartEmpty) {
			return this._ctx.isRestoringSessionLayout ? DetailPanelTarget.Preserve : DetailPanelTarget.Hidden;
		}

		if (activeEditor && floatingDetails) {
			switch (getFloatingMarkdownDetailsState(activeEditor, workspace)) {
				case FilesDetailsState.Active:
					return DetailPanelTarget.FilesForced;
				case FilesDetailsState.Available:
					return editorPartVisible ? DetailPanelTarget.FilesHidden : DetailPanelTarget.Changes;
			}
		}

		if (activeEditor && isEditorWithoutDockedDetails(activeEditor)) {
			return editorPartVisible ? DetailPanelTarget.EditorHidden : DetailPanelTarget.Changes;
		}

		if (editorMaximized) {
			return DetailPanelTarget.Changes;
		}

		if (!activeEditor) {
			return DetailPanelTarget.Changes;
		}

		if (isChangesEditorInput(activeEditor, this._sessionChangesService)) {
			return editorPartVisible && !this._detailPanel.hasChangesDetails.read(reader)
				? DetailPanelTarget.EditorHidden
				: DetailPanelTarget.ChangesForced;
		}

		switch (getFilesDetailsState(activeEditor, workspace)) {
			case FilesDetailsState.Active:
				return DetailPanelTarget.FilesForced;
			case FilesDetailsState.Available:
				return editorPartVisible ? DetailPanelTarget.FilesHidden : DetailPanelTarget.Changes;
		}

		return editorPartVisible ? DetailPanelTarget.EditorHidden : DetailPanelTarget.Changes;
	}

	// --- Managed-tabs supplement (submit "activate Changes" nuance) ------------------------

	private _registerManagedTabsSupplement(): void {
		let previousSessionKey: string | undefined;
		let previousIsCreated: boolean | undefined;
		let previousSession: ISession | undefined;
		let changesActivationPendingForSession: string | undefined;

		this._register(autorun(reader => {
			const shown = this._ctx.shownByMainWindow(reader);
			const session = shown?.session;
			const isQuickChat = isQuickChatShown(shown, reader);
			const isCreated = session && !isQuickChat ? isSessionCreated(session, reader) : false;
			const sessionKey = shown && this._ctx.ownerKeyFor(shown, reader)?.toString();

			const isSubmit = !isQuickChat && previousIsCreated === false && isCreated
				&& (previousSession === session || isSessionCreated(previousSession));
			if (isSubmit) {
				changesActivationPendingForSession = sessionKey;
			} else if (sessionKey !== previousSessionKey) {
				changesActivationPendingForSession = undefined;
			}

			if (shown && !isQuickChat && isCreated) {
				const target = this.managedTabs.readTarget(reader);
				const hasChanges = shown.chat.changes.read(reader).length > 0;
				const ensureChangesActive = changesActivationPendingForSession === sessionKey && hasChanges;
				if (ensureChangesActive) {
					changesActivationPendingForSession = undefined;
				}
				if (isSubmit || ensureChangesActive) {
					this.managedTabs.queueReconcile(target, {
						openDefaultsIfEmpty: isSubmit && this._layoutService.isSidePaneVisible(),
						ensureChangesActive,
					});
				}
			}

			previousIsCreated = session && !isQuickChat ? isCreated : undefined;
			previousSession = session;
			previousSessionKey = sessionKey;
		}));
	}

	private _registerToggleDetailsAction(): IDisposable {
		const that = this;
		const action = registerAction2(class extends Action2 {
			constructor() {
				super({
					id: TOGGLE_DETAILS_COMMAND_ID,
					title: localize2('toggleDetails', "Toggle Details"),
					icon: Codicon.listSelection,
					f1: false,
					toggled: ContextKeyExpr.or(
						ContextKeyExpr.and(toggleMultiDiffEditorFileListContext, MultiDiffEditorFileListEnabledContext),
						ContextKeyExpr.and(toggleMultiDiffEditorFileListContext.negate(), AuxiliaryBarVisibleContext)),
					keybinding: {
						weight: KeybindingWeight.SessionsContrib,
						primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyL,
						when: ContextKeyExpr.and(
							IsSessionsWindowContext,
							IsAuxiliaryWindowContext.toNegated(),
							DesktopLayoutContext)
					},
					// The primary action of both split buttons below.
					menu: [Menus.DetailsToggle, Menus.MultiDiffFileListToggle].map(id => ({
						id,
						group: 'navigation',
						order: 1,
					}))
				});
			}

			run(accessor: ServicesAccessor, ...args: unknown[]): void {
				// The editor title toolbar passes the group it renders in; the keybinding targets the active editor.
				const context = args.find(isEditorCommandsContext);
				const group = context
					? accessor.get(IEditorGroupsService).getGroup(context.groupId)
					: accessor.get(IEditorService).activeEditorPane?.group;
				if (group?.scopedContextKeyService.contextMatchesRules(toggleMultiDiffEditorFileListContext)) {
					toggleMultiDiffEditorFileList(accessor.get(IStorageService));
					return;
				}

				that.toggleDetails();
			}
		});

		const splitButtonWhen = ContextKeyExpr.and(
			IsSessionsWindowContext,
			IsAuxiliaryWindowContext.toNegated(),
			IsTopRightEditorGroupContext,
			DesktopLayoutContext,
			MainEditorAreaVisibleContext);

		return combinedDisposable(
			action,
			MenuRegistry.appendMenuItems([
				// Toggle Details with a dropdown of the details positions, also while the details float.
				{
					id: MenuId.EditorTitleLayout, item: {
						submenu: Menus.DetailsToggle,
						title: localize2('detailsPosition', "Details Position"),
						icon: Codicon.listSelection,
						isSplitButton: { excludePrimaryActionFromDropdown: true },
						group: 'navigation',
						order: desktopHeaderToggleDetailsOrder,
						// Not every tab type has a detail panel to show/hide (e.g. browser and
						// search tabs), so only surface the toggle for tab types that do.
						when: ContextKeyExpr.and(
							splitButtonWhen,
							toggleMultiDiffEditorFileListContext.negate(),
							ContextKeyExpr.or(
								HasDockedDetailsContext,
								// The Changes tab also keeps the toggle while a session switch replaces the
								// Changes editor, matching the changeset picker in the header.
								ActiveEditorContext.isEqualTo(SessionChangesEditorInput.EDITOR_ID),
								DesktopChangesEditorTransitionContext))
					}
				},
				// In a multi diff editor with a changed files list, Toggle Details shows or hides that list instead, with a dropdown
				// that switches the list between a list and a tree, and puts it on either side of the diffs.
				{
					id: MenuId.EditorTitleLayout, item: {
						submenu: Menus.MultiDiffFileListToggle,
						title: localize2('filesViewAndPosition', "Files View & Position"),
						icon: Codicon.listSelection,
						isSplitButton: { excludePrimaryActionFromDropdown: true },
						group: 'navigation',
						order: desktopHeaderToggleDetailsOrder,
						when: ContextKeyExpr.and(splitButtonWhen, toggleMultiDiffEditorFileListContext),
					}
				},
				...([
					['multiDiffEditor.viewFileListAsList', localize2('fileListViewAsList', "View as List"), 'list', 1],
					['multiDiffEditor.viewFileListAsTree', localize2('fileListViewAsTree', "View as Tree"), 'tree', 2],
				] as const).map(([id, title, viewMode, order]) => ({
					id: Menus.MultiDiffFileListToggle, item: {
						command: { id, title, toggled: MultiDiffEditorFileListViewModeContext.isEqualTo(viewMode) },
						group: '1_view',
						order,
					}
				})),
				...([
					['multiDiffEditor.positionFileListLeft', localize2('fileListPositionLeft', "Left"), 'left', 1],
					['multiDiffEditor.positionFileListRight', localize2('fileListPositionRight', "Right"), 'right', 2],
				] as const).map(([id, title, position, order]) => ({
					id: Menus.MultiDiffFileListToggle, item: {
						command: { id, title, toggled: MultiDiffEditorFileListPositionContext.isEqualTo(position) },
						group: '2_organize',
						order,
					}
				})),
			]));
	}
}
