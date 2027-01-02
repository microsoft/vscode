/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { AGENT_HOST_SCHEME, fromAgentHostUri } from '../../../../platform/agentHost/common/agentHostUri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, getWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IAgentHostTerminalProfileInfo, IAgentHostTerminalService } from '../../../../workbench/contrib/terminal/browser/agentHostTerminalService.js';
import { ITerminalGroupService, ITerminalInstance, ITerminalLocationOptions, ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { TerminalLocation } from '../../../../platform/terminal/common/terminal.js';
import { IPathService } from '../../../../workbench/services/path/common/pathService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { IWorkbenchLayoutService, Parts } from '../../../../workbench/services/layout/browser/layoutService.js';
import { isAgentHostProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getMainWindowHost, ISessionHost, ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { IChat, ISession, isSessionArchiveConfirmed, ISessionWorkspace } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsProvidersService } from '../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ITerminalProfileService, TERMINAL_VIEW_ID, TerminalCommandId } from '../../../../workbench/contrib/terminal/common/terminal.js';
import { TerminalContextKeys } from '../../../../workbench/contrib/terminal/common/terminalContextKey.js';
import { ActivePanelContext, IsAuxiliaryWindowContext, PanelVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { Menus, SessionActivityBarGroup } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { CustomViewVisibleContext } from '../../../common/agentsWindowContextKeys.js';
import { ISessionTaskRunnerRegistry } from '../../chat/browser/sessionTaskRunner.js';
import { AgentHostSessionTaskRunner } from './agentHostSessionTaskRunner.js';
import { ChatWindowTerminals, IChatWindowTerminalsService } from './chatWindowTerminals.js';
import './chatWindowTerminalActions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';

interface ISessionTerminalInfo {
	/** The cwd to use for terminal matching/creation. For agent host sessions this is the unwrapped file URI. */
	readonly cwd: URI;
	/** When set, the terminal should be created on the agent host rather than locally. */
	readonly agentHostCwd?: URI;
}

interface IPendingTerminalOperation {
	count: number;
	replaced: boolean;
}

/** The address of the local agent host, which runs on this machine; see {@link IAgentHostTerminalService.createTerminalForEntry}. */
const LOCAL_AGENT_HOST_ADDRESS = '__local__';

interface ITrackedTerminalScope {
	readonly sessionId: string;
	readonly key: string;
	readonly agentHostAddress: string | undefined;
}

/**
 * Returns the session's filesystem working directory for terminal matching and creation.
 * Returns `undefined` when no filesystem working directory is available.
 */
function getSessionTerminalInfo(session: ISession | undefined, reader?: IReader): ISessionTerminalInfo | undefined {
	if (!session) {
		return undefined;
	}
	const workspace = reader ? session.workspace.read(reader) : session.workspace.get();
	return getWorkspaceTerminalInfo(workspace);
}

function getWorkspaceTerminalInfo(workspace: ISessionWorkspace | undefined): ISessionTerminalInfo | undefined {
	if (workspace?.isVirtualWorkspace !== false) {
		return undefined;
	}
	const folder = workspace.folders[0];
	const cwd = folder?.workingDirectory;
	if (!cwd) {
		return undefined;
	}
	// eslint-disable-next-line local/code-agent-host-uri-mapping -- extracts terminal cwd while retaining the wrapped agentHostCwd for host routing
	const terminalCwd = fromAgentHostUri(cwd);
	if (terminalCwd.scheme !== Schemas.file && terminalCwd.scheme !== Schemas.vscodeRemote) {
		return undefined;
	}
	if (cwd.scheme === AGENT_HOST_SCHEME) {
		return { cwd: terminalCwd, agentHostCwd: cwd };
	}
	return { cwd };
}

function getSessionWorktreeCwd(session: ISession): URI | undefined {
	const worktree = session.workspace.get()?.folders[0]?.gitRepository?.workTreeUri;
	return worktree?.scheme === AGENT_HOST_SCHEME ? undefined : worktree;
}

/**
 * Manages terminal instances in the sessions window, ensuring:
 * - A terminal exists for the active session's worktree (or repository if no worktree)
 *   while the terminal view is visible. Sessions whose terminal is never shown
 *   do not get one, so they don't keep idle shells alive.
 * - Terminals are tracked per session id and shown/hidden based on that association.
 * - Terminals created before session-id tracking fall back to initial cwd matching
 *   until they are associated with a session in this window.
 * - Terminals for archived/removed sessions are closed using their tracked
 *   session id association.
 */
export class SessionsTerminalContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsTerminal';

	private _activeKey: string | undefined;
	private _activeAgentHostAddress: string | undefined;
	private _activeSessionId: string | undefined;
	private readonly _sessionTerminals = new Map<string, Set<number>>();
	private readonly _trackedTerminalScopes = new Map<number, ITrackedTerminalScope>();
	private readonly _customViewTerminalOwners = new Map<number, string>();
	private readonly _customViewActiveTerminalIds = new Map<string, number>();
	/** Panel terminals of the covered session, moved to the background while custom views are shown. */
	private readonly _terminalsHiddenForCustomView = new Set<number>();
	private readonly _sessionTerminalLaunchConfigs = new WeakSet<ITerminalInstance['shellLaunchConfig']>();
	private _activeCustomViewId: string | undefined;
	/** The custom view whose terminals the panel shows. Set once its terminal view is shown; until then nothing moves. */
	private _isolatedCustomViewId: string | undefined;
	/** Whether moving the panel to {@link _isolatedCustomViewId}'s terminals finished, rather than being cancelled or failing. */
	private _customViewIsolationComplete = false;
	/** The custom view whose terminal is being created, which owns it even if another view shows once it exists. */
	private _customViewTerminalCreation: string | undefined;
	private _customViewTerminalGeneration = 0;
	/** Terminals that chat windows show, which the terminal panel leaves to them. */
	private readonly _chatWindowTerminalIds = new Set<number>();
	/** In-flight terminal work for drafts, retained only until each operation settles. */
	private readonly _pendingTerminalOperations = new Map<string, IPendingTerminalOperation>();
	/**
	 * Set while the terminal view is open without terminals: it creates one
	 * itself, which becomes the active session's terminal.
	 */
	private _terminalViewOpenedEmpty = false;
	/**
	 * Set while Show All Terminals shows every terminal, with the main window's session it ran in. Neither the session's
	 * reconciliation nor a custom view moves other terminals out of the panel then, until the session or the custom view
	 * changes or the terminal view is hidden.
	 */
	private _showAllTerminals: { readonly sessionId: string | undefined } | undefined;
	/** The Agent Host profile set as the default profile for the active session, if any. */
	private readonly _defaultProfileOverride: IObservable<IAgentHostTerminalProfileInfo | undefined>;
	private readonly _sessionTerminalGenerations = new Map<string, number>();

	/**
	 * Session ids already processed as archived. The archive cleanup runs only
	 * on the not-archived → archived transition: the provider keeps archived
	 * sessions cached and re-emits them in `changed` on every sync, so acting on
	 * the current archived state would re-run the cwd cleanup each time and sweep
	 * terminals the user opened afterwards. See #313510, #318645.
	 */
	private readonly _archivedSessionIds = new Set<string>();

	/** The host of the main window, whose terminal panel this manages. */
	private readonly _mainWindowHost: ISessionHost;

	constructor(
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@ISessionHostService sessionHostService: ISessionHostService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@ITerminalService private readonly _terminalService: ITerminalService,
		@IAgentHostTerminalService private readonly _agentHostTerminalService: IAgentHostTerminalService,
		@ILogService private readonly _logService: ILogService,
		@IPathService private readonly _pathService: IPathService,
		@IFileService private readonly _fileService: IFileService,
		@ITerminalProfileService private readonly _terminalProfileService: ITerminalProfileService,
		@ICustomViewService private readonly _customViewService: ICustomViewService,
		@IViewsService private readonly _viewsService: IViewsService,
		@ITerminalGroupService private readonly _terminalGroupService: ITerminalGroupService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
	) {
		super();
		this._mainWindowHost = getMainWindowHost(sessionHostService);
		const userHome = this._pathService.userHome();

		// Seed with sessions that are already archived (e.g. restored archived
		// from a previous window) so they are not treated as newly archived on
		// their first change event.
		for (const session of this._sessionsManagementService.getSessions()) {
			if (session.isArchived.get()) {
				this._archivedSessionIds.add(session.sessionId);
			}
		}

		this._defaultProfileOverride = derived(reader => {
			if (this._customViewService.activeCustomView.read(reader)) {
				return;
			}
			const session = this._mainWindowHost.session.read(reader);
			if (!session || session.providerId === LOCAL_AGENT_HOST_PROVIDER_ID) {
				return; // no need to override local default profiles with the local AH
			}

			const address = this._getSessionAgentHostAddress(session);
			if (!address) {
				return;
			}

			const profiles = this._agentHostTerminalService.profiles.read(reader);
			return profiles.find(p => p.address === address) ?? this._agentHostTerminalService.getProfileForConnection(address);
		});

		this._register(autorun(reader => {
			const profile = this._defaultProfileOverride.read(reader);
			if (profile) {
				reader.store.add(this._terminalProfileService.overrideDefaultProfile(
					profile.extensionIdentifier, profile.profileId,
				));
			}
		}));

		// Keep the default cwd in sync with the active session's working directory
		// so that "New Terminal" uses it automatically.
		// This is a little hacky but I don't see any better approach.
		this._register(autorun(reader => {
			const customView = this._customViewService.activeCustomView.read(reader);
			this._switchCustomViewTerminals(customView?.id);
			if (customView) {
				this._terminalService.setPanelDefaultCwd(userHome);
				this._agentHostTerminalService.setDefaultCwd(undefined);
				return;
			}
			this._terminalService.setPanelDefaultCwd(undefined);
			const session = this._mainWindowHost.session.read(reader);
			const remoteConnectionStatus = session?.remoteConnectionStatus?.read(reader);
			const remoteHostAvailable = remoteConnectionStatus === undefined || remoteConnectionStatus.kind === 'connected';
			if (session?.loading.read(reader) || session?.isArchived.read(reader) || session?.worktreePending?.read(reader) || !remoteHostAvailable) {
				this._agentHostTerminalService.setDefaultCwd(undefined);
				return;
			}
			const info = this._getActiveSessionTerminalInfo(session, this._mainWindowHost.chat.read(reader), reader);
			this._agentHostTerminalService.setDefaultCwd(info?.cwd);
		}));

		// React to active session changes — use worktree/repo for background sessions, home dir otherwise
		this._register(autorun(reader => {
			if (this._showAllTerminals && this._showAllTerminals.sessionId !== this._mainWindowHost.session.read(reader)?.sessionId) {
				this._showAllTerminals = undefined;
			}
			if (this._customViewService.activeCustomView.read(reader)) {
				const session = this._mainWindowHost.session.read(reader);
				// Opening a custom view leaves the session's terminals in place, so only work still in flight has to run again once it closes.
				if (session && this._pendingTerminalOperations.has(session.sessionId)) {
					this._invalidateTerminalOperations(session.sessionId);
					this._resetActiveSessionTerminalState();
				}
				return;
			}
			const session = this._mainWindowHost.session.read(reader);
			const isArchived = session?.isArchived.read(reader);
			const worktreePending = session?.worktreePending?.read(reader);
			const remoteConnectionStatus = session?.remoteConnectionStatus?.read(reader);
			const remoteHostAvailable = remoteConnectionStatus === undefined || remoteConnectionStatus.kind === 'connected';
			const remoteHostPermanentlyUnavailable = remoteConnectionStatus?.kind === 'disconnected' || remoteConnectionStatus?.kind === 'incompatible';
			const preserveActiveTerminalState = !remoteHostPermanentlyUnavailable
				&& !remoteHostAvailable
				&& this._activeSessionId === session?.sessionId;
			if (session && !isArchived && this._archivedSessionIds.delete(session.sessionId)) {
				this._invalidateTerminalOperations(session.sessionId);
			}
			if (session?.loading.read(reader) || isArchived || worktreePending || !remoteHostAvailable) {
				if (session && (isArchived || worktreePending || !remoteHostAvailable)) {
					this._invalidateTerminalOperations(session.sessionId);
				}
				if (!preserveActiveTerminalState) {
					this._activeKey = undefined;
					this._activeAgentHostAddress = undefined;
					this._activeSessionId = undefined;
				}
				return;
			}
			const chat = this._mainWindowHost.chat.read(reader);
			const info = this._getActiveSessionTerminalInfo(session, chat, reader);
			this._onActiveSessionChanged(session, chat, info);
		}));

		// Terminals are created lazily: when the terminal view is shown, give the
		// active session the terminal it skipped while the view was hidden.
		this._register(this._viewsService.onDidChangeViewVisibility(e => {
			if (e.id !== TERMINAL_VIEW_ID) {
				return;
			}
			// The view creates a terminal when it opens empty; that terminal becomes
			// the session's terminal, so do not create a second one.
			this._terminalViewOpenedEmpty = e.visible && this._terminalGroupService.groups.length === 0;
			if (!e.visible) {
				this._showAllTerminals = undefined;
			}
			if (e.visible && this._activeCustomViewId) {
				this._showCustomViewTerminals(this._activeCustomViewId, this._terminalViewOpenedEmpty);
				return;
			}
			if (!e.visible && !this._activeCustomViewId) {
				this._hideCustomViewTerminalsLeftInPanel();
			}
			if (e.visible && !this._terminalViewOpenedEmpty) {
				this._onTerminalViewShown();
			}
		}));
		// A custom view only hides the panel's grid node, so the terminal view can stay visible behind it, and showing the
		// panel there again does not change the view's visibility.
		this._register(layoutService.onDidChangePartVisibility(e => {
			// The workbench can show the session's panel before this contribution learns that the custom view closed.
			const customViewId = this._customViewService.activeCustomView.get()?.id;
			if (e.partId === Parts.PANEL_PART && e.visible && customViewId && customViewId === this._activeCustomViewId && this._viewsService.isViewVisible(TERMINAL_VIEW_ID)) {
				this._showCustomViewTerminals(customViewId, false);
			}
		}));
		this._register(this._terminalService.onDidCreateInstance(instance => {
			const customViewId = this._customViewTerminalCreation ?? this._activeCustomViewId;
			if (customViewId && this._couldBeTerminalViewShell(instance) && !this._sessionTerminalLaunchConfigs.has(instance.shellLaunchConfig)) {
				const createdByEmptyTerminalView = this._terminalViewOpenedEmpty && !this._customViewTerminalCreation;
				this._customViewTerminalOwners.set(instance.instanceId, customViewId);
				this._terminalViewOpenedEmpty = false;
				queueMicrotask(() => {
					if (this._activeCustomViewId !== customViewId) {
						const available = this._getAvailableTerminal(instance, 'hide a terminal created for an inactive custom view');
						if (available) {
							this._terminalService.moveToBackground(available);
						}
					} else if (createdByEmptyTerminalView) {
						void this._restoreInsteadOfTerminalViewShell(customViewId, instance).catch(error => {
							this._logService.error('[SessionsTerminal] Failed to restore custom-view terminals', error);
						});
					}
				});
				return;
			}
			if (this._terminalViewOpenedEmpty && this._couldBeTerminalViewShell(instance)) {
				this._terminalViewOpenedEmpty = false;
				// The terminal group fires this event before it registers the instance,
				// synchronously after it; until then the terminal service does not know it.
				queueMicrotask(() => this._adoptTerminalViewTerminal(instance));
			}
		}));

		// Repeated New Session actions replace one draft with another. Transfer
		// the old draft's terminals when both drafts use the same cwd and backend;
		// otherwise release them, like those of a discarded draft, so a later
		// session in their cwd and backend reuses them instead of creating new ones.
		this._register(this._sessionsManagementService.onDidReplaceNewDraftSession(({ from, to }) => {
			this._onDidReplaceNewDraftSession(from, to);
		}));

		// A discarded draft no longer owns its terminals: release them so the
		// next session in the same cwd reuses them instead of creating new ones.
		this._register(this._sessionsManagementService.onDidDiscardNewSession(session => {
			this._onDidDiscardNewSession(session);
		}));

		// When a session is replaced (untitled → committed graduation), transfer
		// tracked terminals from the old session id to the new one so they are
		// not orphaned and closed by the removal cleanup.
		this._register(this._sessionsManagementService.onDidReplaceSession(({ from, to }) => {
			this._transferTerminals(from.sessionId, to.sessionId);
		}));

		// Clean up tracked terminal ids when terminals are externally disposed
		// (e.g. user closes a terminal tab) so the map doesn't hold stale entries.
		this._register(this._terminalService.onDidDisposeInstance(instance => {
			this._removeTerminalFromTrackedSessions(instance.instanceId);
			const customViewId = this._customViewTerminalOwners.get(instance.instanceId);
			if (customViewId && this._customViewActiveTerminalIds.get(customViewId) === instance.instanceId) {
				this._customViewActiveTerminalIds.delete(customViewId);
			}
			this._customViewTerminalOwners.delete(instance.instanceId);
			this._terminalsHiddenForCustomView.delete(instance.instanceId);
			this._chatWindowTerminalIds.delete(instance.instanceId);
		}));

		// Hide restored terminals from a previous window session that don't
		// belong to the current active session. These arrive asynchronously
		// during reconnection and would otherwise flash in the foreground.
		this._register(this._terminalService.onDidCreateInstance(instance => {
			// Skip hidden tool terminals — managed by the chat tool lifecycle
			if (instance.shellLaunchConfig.hideFromUser) {
				return;
			}
			if (instance.shellLaunchConfig.attachPersistentProcess && this._isolatedCustomViewId) {
				queueMicrotask(() => {
					if (this._isolatedCustomViewId && !this._customViewTerminalOwners.has(instance.instanceId)) {
						const available = this._getAvailableTerminal(instance, 'hide a restored session terminal while a custom view is active');
						if (available) {
							this._terminalService.moveToBackground(available);
						}
					}
				});
				return;
			}
			if (instance.shellLaunchConfig.attachPersistentProcess && this._activeKey) {
				instance.getInitialCwd().then(cwd => {
					if (cwd.toLowerCase() !== this._activeKey) {
						const availableInstance = this._getAvailableTerminal(instance, `hide restored terminal for ${cwd}`);
						if (!availableInstance) {
							return;
						}
						this._terminalService.moveToBackground(availableInstance);
						this._logService.trace(`[SessionsTerminal] Hid restored terminal ${availableInstance.instanceId} (cwd: ${cwd})`);
					}
				});
			}
		}));

		// Clean up terminals for archived/removed sessions using their tracked
		// session-to-terminal associations.
		//
		// Archive disposes session-owned terminals; restore creates a fresh terminal after worktree readiness.
		//
		// The archive cleanup runs only on the not-archived → archived transition.
		// The provider keeps archived sessions cached and re-emits them in
		// `changed` on every sync; acting on the current archived state would
		// re-run the cwd cleanup each time and sweep terminals the user opened
		// after archiving.
		//
		// Removal protects the active terminal because `removed` also represents untitled → committed graduation.

		this._register(this._sessionsManagementService.onDidChangeSessions(e => {
			// Only act on the not-archived → archived transition; ignore re-emits
			// of sessions already known to be archived. Keep the tracked set in
			// sync: record sessions that arrive already-archived (e.g. restored
			// from a previous window) so they never count as a fresh transition,
			// and drop ids that were un-archived or removed.
			for (const session of e.added) {
				if (session.isArchived.get()) {
					this._archivedSessionIds.add(session.sessionId);
				}
			}
			const justArchived: ISession[] = [];
			for (const session of e.changed) {
				if (isSessionArchiveConfirmed(session)) {
					if (!this._archivedSessionIds.has(session.sessionId)) {
						this._archivedSessionIds.add(session.sessionId);
						this._invalidateTerminalOperations(session.sessionId);
						justArchived.push(session);
					}
				} else {
					if (this._archivedSessionIds.delete(session.sessionId)) {
						this._invalidateTerminalOperations(session.sessionId);
					}
				}
			}
			for (const session of e.removed) {
				this._archivedSessionIds.delete(session.sessionId);
			}
			if (e.removed.length === 0 && justArchived.length === 0) {
				return;
			}
			this._logService.trace(`[SessionsTerminal] onDidChangeSessions cleanup (removed: ${e.removed.length}, justArchived: ${justArchived.length}, trackedSessions: ${this._sessionTerminals.size}, activeKey: ${this._activeKey ?? '<none>'})`);
			for (const session of e.removed) {
				void this._closeTerminalsForSession(session.sessionId, `session removed (${session.sessionId})`).finally(() => this._sessionTerminals.delete(session.sessionId));
			}
			for (const session of justArchived) {
				void this._closeArchivedSessionTerminals(session);
			}
		}));

		// This contribution starts once the window is restored, so the terminal view can already show in a custom view.
		// The shells it shows there were created for that view.
		const customViewId = this._activeCustomViewId;
		if (customViewId && layoutService.isVisible(Parts.PANEL_PART) && this._viewsService.isViewVisible(TERMINAL_VIEW_ID)) {
			for (const instance of this._terminalService.foregroundInstances) {
				if (this._isPanelTerminal(instance) && this._couldBeTerminalViewShell(instance)) {
					this._customViewTerminalOwners.set(instance.instanceId, customViewId);
				}
			}
			this._showCustomViewTerminals(customViewId, false);
		}
	}

	/** While a custom view replaces the session content, the panel's terminals belong to that view, not to the hidden session. */
	private _isCustomViewActive(): boolean {
		return !!this._customViewService.activeCustomView.get();
	}

	private _switchCustomViewTerminals(customViewId: string | undefined): void {
		if (customViewId === this._activeCustomViewId) {
			return;
		}
		this._rememberActiveCustomViewTerminal();
		this._activeCustomViewId = customViewId;
		this._customViewTerminalGeneration++;
		this._showAllTerminals = undefined;
		// Opening a custom view leaves the panel's terminals alone: the panel starts hidden there, and moving a terminal
		// in or out of the panel recreates its terminal group and lays it out again. The terminals swap only once the
		// terminal view is shown in a custom view, and leaving custom views swaps them back only if they did.
		if (!customViewId && this._isolatedCustomViewId) {
			this._releaseCustomViewTerminals();
		}
	}

	private _rememberActiveCustomViewTerminal(): void {
		const activeTerminal = this._terminalService.activeInstance;
		if (this._isolatedCustomViewId && activeTerminal && this._customViewTerminalOwners.get(activeTerminal.instanceId) === this._isolatedCustomViewId) {
			this._customViewActiveTerminalIds.set(this._isolatedCustomViewId, activeTerminal.instanceId);
		}
	}

	private _isPanelTerminal(instance: ITerminalInstance): boolean {
		return instance.target === TerminalLocation.Panel && !instance.shellLaunchConfig.hideFromUser && !this._chatWindowTerminalIds.has(instance.instanceId);
	}

	private _resetActiveSessionTerminalState(): void {
		this._activeKey = undefined;
		this._activeAgentHostAddress = undefined;
		this._activeSessionId = undefined;
	}

	private _showCustomViewTerminals(customViewId: string, viewOpenedEmpty: boolean): void {
		void this._isolateCustomViewTerminals(customViewId, viewOpenedEmpty).catch(error => {
			this._logService.error('[SessionsTerminal] Failed to show custom-view terminals', error);
		});
	}

	/**
	 * Shows the terminals of the custom view whose terminal view was shown and moves the other terminals out of the
	 * panel. Its own terminal is shown before the others leave, so the panel never runs out of terminals, which would
	 * close it (`terminal.integrated.hideOnLastClosed`).
	 */
	private async _isolateCustomViewTerminals(customViewId: string, viewOpenedEmpty: boolean): Promise<void> {
		if (this._isolatedCustomViewId === customViewId && this._customViewIsolationComplete) {
			return;
		}
		this._rememberActiveCustomViewTerminal();
		this._isolatedCustomViewId = customViewId;
		this._customViewIsolationComplete = false;
		// The covered session's terminals leave the panel, so the session reconciles them again when the custom view closes.
		const session = this._mainWindowHost.session.get();
		if (session) {
			this._invalidateTerminalOperations(session.sessionId);
		}
		this._resetActiveSessionTerminalState();
		if (viewOpenedEmpty) {
			// The terminal view creates the custom view's terminal itself, and the view gets its earlier terminals back then.
			this._customViewIsolationComplete = true;
			return;
		}
		const generation = ++this._customViewTerminalGeneration;
		let shown = await this._restoreCustomViewTerminals(customViewId, generation);
		if (!shown && generation === this._customViewTerminalGeneration) {
			const created = await this._createCustomViewTerminal(customViewId);
			if (generation === this._customViewTerminalGeneration) {
				this._terminalService.setActiveInstance(created);
				shown = created;
			} else if (this._activeCustomViewId !== customViewId) {
				const available = this._getAvailableTerminal(created, 'hide a terminal created for an inactive custom view');
				if (available) {
					this._terminalService.moveToBackground(available);
				}
			}
		}
		// Show All Terminals keeps the others in the panel. The isolation stays incomplete, so it runs again once that ends.
		if (!shown || generation !== this._customViewTerminalGeneration || this._showAllTerminals) {
			return;
		}
		for (const instance of this._terminalService.foregroundInstances) {
			if (!this._isPanelTerminal(instance) || this._customViewTerminalOwners.get(instance.instanceId) === customViewId) {
				continue;
			}
			if (!this._customViewTerminalOwners.has(instance.instanceId)) {
				this._terminalsHiddenForCustomView.add(instance.instanceId);
			}
			this._terminalService.moveToBackground(instance);
		}
		this._customViewIsolationComplete = true;
	}

	/** Creates a terminal of the custom view, which stays its own if the custom view changes or closes meanwhile. */
	private async _createCustomViewTerminal(customViewId: string): Promise<ITerminalInstance> {
		const previousCreation = this._customViewTerminalCreation;
		this._customViewTerminalCreation = customViewId;
		try {
			const created = await this._terminalService.createTerminal({ location: TerminalLocation.Panel });
			this._customViewTerminalOwners.set(created.instanceId, customViewId);
			return created;
		} finally {
			this._customViewTerminalCreation = previousCreation;
		}
	}

	/**
	 * The terminal view creates a terminal when it opens without any, also in a custom view whose terminals were moved
	 * to the background, such as by the session it covered. Brings those back instead of collecting another shell.
	 */
	private async _restoreInsteadOfTerminalViewShell(customViewId: string, shell: ITerminalInstance): Promise<void> {
		const generation = this._customViewTerminalGeneration;
		const restored = await this._restoreCustomViewTerminals(customViewId, generation, shell.instanceId);
		if (restored && generation === this._customViewTerminalGeneration && !shell.isDisposed) {
			await this._terminalService.safeDisposeTerminal(shell);
		}
	}

	/** Returns the panel to the covered session after its terminals were moved out for a custom view. */
	private _releaseCustomViewTerminals(): void {
		this._isolatedCustomViewId = undefined;
		this._customViewIsolationComplete = false;
		// The session's panel is visible again by now. Return its terminals before hiding the custom views', so the panel
		// never runs out of terminals, which would close it and overwrite the session's panel visibility.
		for (const instanceId of this._terminalsHiddenForCustomView) {
			const instance = this._terminalService.getInstanceFromId(instanceId);
			if (instance && !instance.isDisposed) {
				void this._terminalService.showBackgroundTerminal(instance, true);
			}
		}
		this._terminalsHiddenForCustomView.clear();
		const toHide = this._terminalService.foregroundInstances.filter(instance => this._isPanelTerminal(instance) && this._customViewTerminalOwners.has(instance.instanceId));
		// Without other terminals to show, the session's reconciliation hides them once it has shown or created the session's
		// terminal. When it cannot, they leave as soon as the terminal view does not show them.
		const othersShown = this._terminalService.foregroundInstances.some(instance => this._isPanelTerminal(instance) && !toHide.includes(instance));
		if (othersShown || (!this._canReconcileSessionTerminals() && !this._viewsService.isViewVisible(TERMINAL_VIEW_ID))) {
			for (const instance of toHide) {
				this._terminalService.moveToBackground(instance);
			}
		}
	}

	/**
	 * Hides custom-view terminals that remained in the panel after the custom views closed, because they were the only
	 * terminals the terminal view showed and the session could not replace them.
	 */
	private _hideCustomViewTerminalsLeftInPanel(): void {
		for (const instance of this._terminalService.foregroundInstances) {
			if (this._isPanelTerminal(instance) && this._customViewTerminalOwners.has(instance.instanceId)) {
				this._terminalService.moveToBackground(instance);
			}
		}
	}

	/** Whether the main window's session can reconcile its terminals now, showing or creating its own and hiding others. */
	private _canReconcileSessionTerminals(): boolean {
		const session = this._mainWindowHost.session.get();
		if (!session || session.loading.get() || session.isArchived.get() || session.worktreePending?.get() || !this._isSessionRemoteHostAvailable(session)) {
			return false;
		}
		const chat = this._mainWindowHost.chat.get();
		return !this._getWorkingDirectoryWait(session, chat, this._getActiveSessionTerminalInfo(session, chat));
	}

	/** Shows the custom view's terminals, except {@link exceptInstanceId}, and activates the one last active in it. Returns the activated terminal, if any. */
	private async _restoreCustomViewTerminals(customViewId: string, generation: number, exceptInstanceId?: number): Promise<ITerminalInstance | undefined> {
		let terminalToActivate: ITerminalInstance | undefined;
		const activeTerminalId = this._customViewActiveTerminalIds.get(customViewId);
		for (const [instanceId, owner] of this._customViewTerminalOwners) {
			if (generation !== this._customViewTerminalGeneration) {
				return undefined;
			}
			if (owner !== customViewId || instanceId === exceptInstanceId) {
				continue;
			}
			const instance = this._terminalService.getInstanceFromId(instanceId);
			if (!instance || instance.isDisposed) {
				this._customViewTerminalOwners.delete(instanceId);
				continue;
			}
			await this._terminalService.showBackgroundTerminal(instance, true);
			const available = this._getAvailableTerminal(instance, 'restore a custom-view terminal');
			if (!available) {
				continue;
			}
			if (generation !== this._customViewTerminalGeneration) {
				if (this._customViewTerminalOwners.get(instanceId) !== this._isolatedCustomViewId) {
					this._terminalService.moveToBackground(available);
				}
				return undefined;
			}
			if (!terminalToActivate || instanceId === activeTerminalId) {
				terminalToActivate = available;
			}
		}
		if (terminalToActivate && generation === this._customViewTerminalGeneration) {
			this._terminalService.setActiveInstance(terminalToActivate);
		}
		return terminalToActivate;
	}

	/**
	 * Ensures a terminal exists for the given cwd. When a session is provided,
	 * tracked terminals for that session id are preferred; otherwise the method
	 * falls back to matching untracked terminals by initial cwd for backward
	 * compatibility before creating a new terminal. Sets newly created terminals
	 * as active and optionally focuses them.
	 *
	 * When {@link session} is provided and the session is backed by an agent
	 * host, the terminal is created on the agent host instead of locally.
	 */
	async ensureTerminal(cwd: URI, focus: boolean, session?: ISession): Promise<ITerminalInstance[]> {
		if (!session) {
			return this._ensureTerminal(cwd, focus, session);
		}
		if (!this._isSessionRemoteHostAvailable(session)) {
			return [];
		}

		const generation = this._getTerminalOperationGeneration(session.sessionId);
		this._beginTerminalOperation(session.sessionId);
		try {
			return await this._ensureTerminal(cwd, focus, session, generation);
		} finally {
			this._endTerminalOperation(session.sessionId);
		}
	}

	/**
	 * Gives the active session the terminal it skipped while the terminal view
	 * was hidden, reusing a terminal in its cwd when there is one. Opening the
	 * view keeps the active terminal when it is one of the session's, such as
	 * the terminal of a task that opened the view.
	 */
	private async _onTerminalViewShown(): Promise<ISession | undefined> {
		if (this._isCustomViewActive()) {
			return undefined;
		}
		const session = this._mainWindowHost.session.get();
		if (!session || session.loading.get() || session.isArchived.get() || session.worktreePending?.get() || !this._isSessionRemoteHostAvailable(session)) {
			return undefined;
		}
		this._activeKey = undefined;
		this._activeAgentHostAddress = undefined;
		this._activeSessionId = undefined;
		await this._onActiveSessionChanged(session, this._mainWindowHost.chat.get(), undefined, true);
		return session;
	}

	/**
	 * Whether the terminal could be the one the terminal view creates when it
	 * opens empty: a shell in the panel that no editor, task, extension or
	 * restored terminal session asked for. It may run on a custom pty, since
	 * an Agent Host profile can be the default profile; the custom ptys of
	 * tasks, extensions and revived Agent Host terminals carry the flags below.
	 */
	private _couldBeTerminalViewShell(instance: ITerminalInstance): boolean {
		const config = instance.shellLaunchConfig;
		return instance.target === TerminalLocation.Panel
			&& !config.hideFromUser
			&& !config.isFeatureTerminal
			&& !config.isExtensionOwnedTerminal
			&& config.type !== 'Task'
			&& !config.extHostTerminalId
			&& !config.attachPersistentProcess;
	}

	/**
	 * Makes the terminal the terminal view created when it opened empty the
	 * active session's terminal, then shows the session's terminals.
	 */
	private _adoptTerminalViewTerminal(instance: ITerminalInstance): void {
		if (this._isCustomViewActive() || this._customViewTerminalOwners.has(instance.instanceId)) {
			return;
		}
		const session = this._mainWindowHost.session.get();
		const sessionId = this._activeSessionId;
		const key = this._activeKey;
		const agentHostAddress = this._activeAgentHostAddress;
		const available = this._getAvailableTerminal(instance, 'adopt the terminal view terminal');
		if (available && session && sessionId === session.sessionId && key !== undefined && this._getTrackedTerminalsForSession(sessionId).length === 0) {
			if (this._isTerminalViewShellOnBackend(available, agentHostAddress)) {
				this._logService.trace(`[SessionsTerminal] Adopting terminal ${available.instanceId} the terminal view created for session ${sessionId}`);
				this._trackTerminalsForSession(sessionId, [available], { sessionId, key, agentHostAddress });
			} else {
				this._logService.trace(`[SessionsTerminal] Not adopting terminal ${available.instanceId}; it does not run where session ${sessionId} runs its terminals`);
			}
		}
		this._onTerminalViewShown();
	}

	/**
	 * Whether the terminal the terminal view created runs on the given backend:
	 * the session's Agent Host, or a local shell for a local session. A custom
	 * pty whose Agent Host is unknown runs on neither.
	 */
	private _isTerminalViewShellOnBackend(instance: ITerminalInstance, agentHostAddress: string | undefined): boolean {
		const instanceAgentHostAddress = this._agentHostTerminalService.getAgentHostAddress(instance);
		if (instanceAgentHostAddress !== undefined) {
			return instanceAgentHostAddress === agentHostAddress;
		}
		return !instance.shellLaunchConfig.customPtyImplementation
			&& (agentHostAddress === undefined || agentHostAddress === LOCAL_AGENT_HOST_ADDRESS);
	}

	private async _ensureTerminal(cwd: URI, focus: boolean, session?: ISession, generation?: number, requireCwdMatch = false, location?: ITerminalLocationOptions, createIfMissing = true): Promise<ITerminalInstance[]> {
		if (session && this._isTerminalOperationCancelled(session, generation)) {
			return [];
		}

		const key = cwd.fsPath.toLowerCase();
		const agentHostAddress = this._getSessionAgentHostAddress(session);
		let existing = session ? this._getTrackedTerminalsForSession(session.sessionId) : [];
		if (requireCwdMatch && existing.length > 0) {
			existing = await this._filterTerminalsForScope(existing, key, agentHostAddress);
		}
		if (existing.length === 0) {
			// Only terminals on this session's backend, so a session never runs commands on another host.
			existing = await this._filterTerminalsForScope(await this._findTerminalsForKey(key, { excludeTracked: !!session }), key, agentHostAddress);
			if (session && this._isTerminalOperationCancelled(session, generation)) {
				return [];
			}
		}

		if (existing.length === 0 && !createIfMissing) {
			return [];
		}

		if (existing.length === 0) {
			try {
				const instance = await this._createTerminalForSession(cwd, session, location);
				const createdInstance = this._getAvailableTerminal(instance, `activate created terminal for ${cwd.fsPath}`);
				if (!createdInstance) {
					return [];
				}
				if (session && this._isTerminalOperationCancelled(session, generation)) {
					await this._terminalService.safeDisposeTerminal(createdInstance);
					if (!createdInstance.isDisposed) {
						this._trackTerminalsForSession(session.sessionId, [createdInstance]);
					}
					return [];
				}
				existing = [createdInstance];
				// A terminal created where it shows, such as in a chat window, is not the panel's.
				if (!location) {
					this._terminalService.setActiveInstance(createdInstance);
				}
				this._logService.trace(`[SessionsTerminal] Created terminal ${createdInstance.instanceId} for ${cwd.fsPath}`);
			} catch (e) {
				this._logService.trace(`[SessionsTerminal] Cannot create terminal for ${cwd.fsPath}: ${e}`);
				return [];
			}
		}

		if (session) {
			this._trackTerminalsForSession(session.sessionId, existing, { sessionId: session.sessionId, key, agentHostAddress });
		}

		if (focus) {
			await this._terminalService.focusActiveInstance();
		}

		return existing;
	}

	private async _filterTerminalsForScope(instances: readonly ITerminalInstance[], key: string, agentHostAddress: string | undefined): Promise<ITerminalInstance[]> {
		const result: ITerminalInstance[] = [];
		for (const instance of instances) {
			if (await this._terminalMatchesScope(instance, key, agentHostAddress)) {
				result.push(instance);
			}
		}
		return result;
	}

	private _isTerminalOperationCancelled(session: ISession, generation = this._getTerminalOperationGeneration(session.sessionId)): boolean {
		return this._pendingTerminalOperations.get(session.sessionId)?.replaced === true
			|| this._getTerminalOperationGeneration(session.sessionId) !== generation
			|| this._archivedSessionIds.has(session.sessionId)
			|| session.isArchived.get()
			|| session.worktreePending?.get() === true
			|| !this._isSessionRemoteHostAvailable(session);
	}

	private _isSessionRemoteHostAvailable(session: ISession): boolean {
		const status = session.remoteConnectionStatus?.get();
		return status === undefined || status.kind === 'connected';
	}

	private _getTerminalOperationGeneration(sessionId: string): number {
		return this._sessionTerminalGenerations.get(sessionId) ?? 0;
	}

	private _invalidateTerminalOperations(sessionId: string): void {
		this._sessionTerminalGenerations.set(sessionId, this._getTerminalOperationGeneration(sessionId) + 1);
	}

	/**
	 * Creates a terminal for the given cwd. If the session is backed by an
	 * agent host, creates an agent host terminal; otherwise creates a local one.
	 */
	private async _createTerminalForSession(cwd: URI, session: ISession | undefined, location?: ITerminalLocationOptions): Promise<ITerminalInstance> {
		const address = session && this._getSessionAgentHostAddress(session);
		if (address) {
			const instance = await this._agentHostTerminalService.createTerminalForEntry(address, { cwd, location });
			if (instance) {
				this._customViewTerminalOwners.delete(instance.instanceId);
				return instance;
			}
		}
		const config = { cwd };
		if (session) {
			this._sessionTerminalLaunchConfigs.add(config);
		}
		try {
			return await this._terminalService.createTerminal({ config, location });
		} finally {
			this._sessionTerminalLaunchConfigs.delete(config);
		}
	}

	/**
	 * Returns the agent host address for the given session's provider,
	 * or `undefined` if the session is not backed by an agent host.
	 */
	private _getSessionAgentHostAddress(session: ISession | undefined): string | undefined {
		if (!session) {
			return undefined;
		}
		const provider = this._sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		if (!provider || !isAgentHostProvider(provider)) {
			return undefined;
		}
		return provider.remoteAddress ?? LOCAL_AGENT_HOST_ADDRESS;
	}

	private _getActiveSessionTerminalInfo(session: ISession | undefined, chat: IChat | undefined, reader?: IReader): ISessionTerminalInfo | undefined {
		if (!session) {
			return undefined;
		}
		const workspace = chat && (reader ? chat.workspace.read(reader) : chat.workspace.get());
		const info = getWorkspaceTerminalInfo(workspace);
		if (info || workspace) {
			return info;
		}
		const provider = this._sessionsProvidersService.getProvider(session.providerId, session.sessionId);
		if (!provider || !isAgentHostProvider(provider) || !provider.remoteAddress) {
			return undefined;
		}
		const workingDirectory = provider.getWorkingDirectory(session.sessionId, reader);
		const cwd = workingDirectory ? URI.parse(workingDirectory) : undefined;
		return cwd?.scheme === Schemas.file ? { cwd, agentHostCwd: cwd } : undefined;
	}

	/** What the session's terminals wait for before they can start, if anything: its filesystem or remote working directory. */
	private _getWorkingDirectoryWait(session: ISession, chat: IChat | undefined, info: ISessionTerminalInfo | undefined): string | undefined {
		if (info) {
			return undefined;
		}
		if (chat?.workspace.get()?.isVirtualWorkspace === false) {
			return 'a filesystem working directory';
		}
		const agentHostAddress = this._getSessionAgentHostAddress(session);
		return agentHostAddress && agentHostAddress !== LOCAL_AGENT_HOST_ADDRESS ? 'the remote working directory' : undefined;
	}

	private async _onActiveSessionChanged(session: ISession | undefined, chat: IChat | undefined, info = this._getActiveSessionTerminalInfo(session, chat), keepActiveTerminal = false): Promise<void> {
		if (!session) {
			return;
		}
		const targetAgentHostAddress = this._getSessionAgentHostAddress(session);
		const workingDirectoryWait = this._getWorkingDirectoryWait(session, chat, info);
		if (workingDirectoryWait) {
			this._logService.trace(`[SessionsTerminal] Waiting for ${workingDirectoryWait} for ${session.sessionId}`);
			return;
		}

		this._beginTerminalOperation(session.sessionId);
		try {
			const generation = this._getTerminalOperationGeneration(session.sessionId);
			// A legacy session's worktree checkout may not be materialized yet (it is
			// recreated lazily on the first send). Launching a local terminal into a
			// missing cwd fails with "starting directory does not exist", so defer
			// until the directory exists; a later session refresh retries.
			if (info?.cwd && !info.agentHostCwd && info.cwd.scheme === Schemas.file && !(await this._fileService.exists(info.cwd))) {
				return;
			}
			if (this._isTerminalOperationCancelled(session, generation) || this._isCustomViewActive()) {
				return;
			}
			const targetPath = info?.cwd ?? await this._pathService.userHome();
			if (this._isTerminalOperationCancelled(session, generation) || this._isCustomViewActive()) {
				return;
			}
			const targetKey = targetPath.fsPath.toLowerCase();
			if (this._activeKey === targetKey && this._activeAgentHostAddress === targetAgentHostAddress && this._activeSessionId === session.sessionId) {
				return;
			}
			this._activeKey = targetKey;
			this._activeAgentHostAddress = targetAgentHostAddress;
			this._activeSessionId = session.sessionId;

			// Only create a terminal when the user can see it; otherwise reuse the
			// session's existing terminals and let the view create one when shown.
			const createIfMissing = this._viewsService.isViewVisible(TERMINAL_VIEW_ID);
			const instances = await this._ensureTerminal(targetPath, false, session, generation, true, undefined, createIfMissing);

			// If the active session or key changed while we were awaiting, a newer
			// call has taken over — skip the visibility update to avoid flicker.
			if (this._activeKey !== targetKey || this._activeAgentHostAddress !== targetAgentHostAddress || this._activeSessionId !== session.sessionId) {
				return;
			}
			await this._updateTerminalVisibility(session, targetKey, targetAgentHostAddress, instances.map(instance => instance.instanceId), generation, keepActiveTerminal);
		} finally {
			this._endTerminalOperation(session.sessionId);
		}
	}

	/**
	 * Finds all terminal instances whose initial cwd (lower-cased) matches
	 * the given key.
	 */
	private async _findTerminalsForKey(key: string, options?: { excludeTracked?: boolean }): Promise<ITerminalInstance[]> {
		const result: ITerminalInstance[] = [];
		for (const instance of this._terminalService.instances) {
			// Skip hidden tool terminals — managed by the chat tool lifecycle
			if (instance.shellLaunchConfig.hideFromUser || this._customViewTerminalOwners.has(instance.instanceId)) {
				continue;
			}
			if (options?.excludeTracked && this._isTerminalTracked(instance.instanceId)) {
				continue;
			}
			try {
				const cwd = await this._getInitialCwd(instance);
				if (cwd.toLowerCase() === key) {
					result.push(instance);
				}
			} catch {
				// ignore terminals whose cwd cannot be resolved
			}
		}
		return result;
	}

	/**
	 * The working directory `instance` started in. Until the shell of an Agent Host terminal starts, such as that of a
	 * task that opens the terminal view, its host has not reported one yet: the one it was created to start in, then.
	 */
	private async _getInitialCwd(instance: ITerminalInstance): Promise<string> {
		const cwd = await instance.getInitialCwd();
		// An Agent Host terminal reports its host's working directory as a URI, not as the path the keys use.
		if (cwd && this._agentHostTerminalService.getAgentHostAddress(instance) !== undefined && /^[a-z][a-z\d+.-]*:\/\//i.test(cwd)) {
			return URI.parse(cwd).fsPath;
		}
		return cwd || (this._agentHostTerminalService.getRequestedCwd(instance)?.fsPath ?? '');
	}

	private _trackTerminalsForSession(sessionId: string, instances: readonly ITerminalInstance[], scope?: ITrackedTerminalScope): void {
		if (instances.length === 0) {
			return;
		}
		let terminalIds = this._sessionTerminals.get(sessionId);
		if (!terminalIds) {
			terminalIds = new Set<number>();
			this._sessionTerminals.set(sessionId, terminalIds);
		}
		for (const instance of instances) {
			terminalIds.add(instance.instanceId);
			if (scope) {
				this._trackedTerminalScopes.set(instance.instanceId, scope);
			}
		}
	}

	private _beginTerminalOperation(sessionId: string): void {
		const operation = this._pendingTerminalOperations.get(sessionId);
		if (operation) {
			operation.count++;
			return;
		}
		this._pendingTerminalOperations.set(sessionId, { count: 1, replaced: false });
	}

	private _endTerminalOperation(sessionId: string): void {
		const operation = this._pendingTerminalOperations.get(sessionId);
		if (!operation) {
			return;
		}
		operation.count--;
		if (operation.count > 0) {
			return;
		}
		this._pendingTerminalOperations.delete(sessionId);
	}

	private _onDidReplaceNewDraftSession(from: ISession, to: ISession): void {
		const pendingOperation = this._pendingTerminalOperations.get(from.sessionId);
		if (pendingOperation) {
			pendingOperation.replaced = true;
		}

		const fromCwd = getSessionTerminalInfo(from)?.cwd.fsPath.toLowerCase();
		const toCwd = getSessionTerminalInfo(to)?.cwd.fsPath.toLowerCase();
		const fromAgentHostAddress = this._getSessionAgentHostAddress(from);
		const toAgentHostAddress = this._getSessionAgentHostAddress(to);
		if (fromCwd === toCwd && fromAgentHostAddress === toAgentHostAddress) {
			this._transferTerminals(from.sessionId, to.sessionId);
		} else {
			this._releaseTerminals(from.sessionId, 'replaced');
		}
	}

	private _onDidDiscardNewSession(session: ISession): void {
		const pendingOperation = this._pendingTerminalOperations.get(session.sessionId);
		if (pendingOperation) {
			pendingOperation.replaced = true;
		}
		this._releaseTerminals(session.sessionId, 'discarded');
	}

	/**
	 * Releases the terminals of a draft that no longer owns them. They keep
	 * their scope, so only a later session in the same cwd and on the same
	 * backend reuses them, and the panel shows them only for such a session.
	 */
	private _releaseTerminals(sessionId: string, reason: 'discarded' | 'replaced'): void {
		const terminalIds = this._sessionTerminals.get(sessionId);
		if (!terminalIds) {
			return;
		}
		// Those a chat window shows stay the draft's: as the window moves on to another session, it gives them back to the
		// panel, rather than taking them for that session, and no other session reuses them meanwhile.
		const released = [...terminalIds].filter(id => !this._chatWindowTerminalIds.has(id));
		released.forEach(id => terminalIds.delete(id));
		if (released.length > 0) {
			this._logService.trace(`[SessionsTerminal] Released ${released.length} terminal(s) of ${reason} session ${sessionId}`);
		}
		if (terminalIds.size === 0) {
			this._sessionTerminals.delete(sessionId);
		}
	}

	private _transferTerminals(fromSessionId: string, toSessionId: string): void {
		// A session can be replaced by one with the same id (e.g. a draft that
		// graduates in place): its terminals already belong to the target.
		if (fromSessionId === toSessionId) {
			return;
		}
		const terminalIds = this._sessionTerminals.get(fromSessionId);
		if (terminalIds && terminalIds.size > 0) {
			let targetIds = this._sessionTerminals.get(toSessionId);
			if (!targetIds) {
				targetIds = new Set<number>();
				this._sessionTerminals.set(toSessionId, targetIds);
			}
			for (const id of terminalIds) {
				targetIds.add(id);
			}
			this._logService.trace(`[SessionsTerminal] Transferred ${terminalIds.size} terminal(s) from session ${fromSessionId} to ${toSessionId}`);
		}
		this._sessionTerminals.delete(fromSessionId);
	}

	private _getTrackedTerminalsForSession(sessionId: string): ITerminalInstance[] {
		const terminalIds = this._sessionTerminals.get(sessionId);
		if (!terminalIds) {
			return [];
		}

		const result: ITerminalInstance[] = [];
		for (const instanceId of [...terminalIds]) {
			const instance = this._terminalService.getInstanceFromId(instanceId);
			if (!instance || instance.isDisposed || instance.shellLaunchConfig.hideFromUser) {
				terminalIds.delete(instanceId);
				continue;
			}
			result.push(instance);
		}

		if (terminalIds.size === 0) {
			this._sessionTerminals.delete(sessionId);
		}

		return result;
	}

	private _isTerminalTracked(instanceId: number): boolean {
		for (const [sessionId, terminalIds] of this._sessionTerminals) {
			if (terminalIds.has(instanceId)) {
				const instance = this._terminalService.getInstanceFromId(instanceId);
				if (!instance || instance.isDisposed) {
					terminalIds.delete(instanceId);
					this._trackedTerminalScopes.delete(instanceId);
					if (terminalIds.size === 0) {
						this._sessionTerminals.delete(sessionId);
					}
					continue;
				}
				return true;
			}
		}
		return false;
	}

	private _removeTerminalFromTrackedSessions(instanceId: number): void {
		// Also of a terminal no session tracks any longer, such as one of a discarded draft.
		this._trackedTerminalScopes.delete(instanceId);
		for (const [sessionId, terminalIds] of this._sessionTerminals) {
			terminalIds.delete(instanceId);
			if (terminalIds.size === 0) {
				this._sessionTerminals.delete(sessionId);
			}
		}
	}

	private _getAvailableTerminal(instance: ITerminalInstance, action: string): ITerminalInstance | undefined {
		const currentInstance = this._terminalService.getInstanceFromId(instance.instanceId);
		if (!currentInstance || currentInstance.isDisposed) {
			this._logService.trace(`[SessionsTerminal] Cannot ${action}; terminal ${instance.instanceId} is no longer available`);
			return undefined;
		}
		return currentInstance;
	}

	/**
	 * Shows background terminals that belong to the active session and hides
	 * foreground terminals that belong to other sessions. When the active
	 * session has no tracked terminals yet, falls back to initial cwd matching
	 * for compatibility with restored terminals from previous sessions.
	 */
	private async _terminalMatchesScope(instance: ITerminalInstance, key: string, agentHostAddress: string | undefined): Promise<boolean> {
		if (this._customViewTerminalOwners.has(instance.instanceId)) {
			return false;
		}
		const trackedScope = this._trackedTerminalScopes.get(instance.instanceId);
		if (trackedScope) {
			return trackedScope.key === key && trackedScope.agentHostAddress === agentHostAddress;
		}
		// Terminals this contribution did not create, such as task and manually
		// created terminals, match by the backend they run on and their cwd.
		const instanceAgentHostAddress = this._agentHostTerminalService.getAgentHostAddress(instance);
		if (instanceAgentHostAddress !== undefined) {
			if (instanceAgentHostAddress !== agentHostAddress) {
				return false;
			}
		} else if (instance.shellLaunchConfig.customPtyImplementation || (agentHostAddress !== undefined && agentHostAddress !== LOCAL_AGENT_HOST_ADDRESS)) {
			// A terminal of an unknown backend, or a local terminal for a remote host.
			return false;
		}
		try {
			return (await this._getInitialCwd(instance)).toLowerCase() === key;
		} catch {
			return false;
		}
	}

	private async _updateTerminalVisibility(activeSession: ISession, activeKey: string, activeAgentHostAddress: string | undefined, forceForegroundTerminalIds: number[], generation: number, keepActiveTerminal = false): Promise<void> {
		const toShow: ITerminalInstance[] = [];
		const toHide: ITerminalInstance[] = [];
		const trackedTerminalIds = new Set(this._getTrackedTerminalsForSession(activeSession.sessionId).map(instance => instance.instanceId));

		for (const instance of [...this._terminalService.instances]) {
			if (this._isTerminalOperationCancelled(activeSession, generation) || this._isCustomViewActive()) {
				return;
			}
			// Skip hidden tool terminals — managed by the chat tool lifecycle
			if (instance.shellLaunchConfig.hideFromUser || this._chatWindowTerminalIds.has(instance.instanceId)) {
				continue;
			}
			const currentInstance = this._getAvailableTerminal(instance, 'update terminal visibility');
			if (!currentInstance) {
				continue;
			}

			const isForeground = this._terminalService.foregroundInstances.includes(currentInstance);
			const matchesActiveScope = await this._terminalMatchesScope(currentInstance, activeKey, activeAgentHostAddress);
			if (this._isTerminalOperationCancelled(activeSession, generation) || this._isCustomViewActive()) {
				return;
			}
			const isForceVisible = forceForegroundTerminalIds.includes(currentInstance.instanceId) && matchesActiveScope;
			let belongsToActiveSession = trackedTerminalIds.has(currentInstance.instanceId) && matchesActiveScope;
			if (!belongsToActiveSession && !this._isTerminalTracked(currentInstance.instanceId)) {
				belongsToActiveSession = matchesActiveScope;
			}
			if ((belongsToActiveSession || isForceVisible) && !isForeground) {
				toShow.push(currentInstance);
			} else if (!belongsToActiveSession && !isForceVisible && isForeground) {
				toHide.push(currentInstance);
			}
		}

		for (const instance of toShow) {
			if (this._isTerminalOperationCancelled(activeSession, generation) || this._isCustomViewActive()) {
				return;
			}
			const availableInstance = this._getAvailableTerminal(instance, 'show background terminal');
			if (availableInstance) {
				await this._terminalService.showBackgroundTerminal(availableInstance, true);
			}
		}
		for (const instance of toHide) {
			if (this._isTerminalOperationCancelled(activeSession, generation) || this._isCustomViewActive()) {
				return;
			}
			if (this._showAllTerminals?.sessionId === activeSession.sessionId) {
				break;
			}
			const availableInstance = this._getAvailableTerminal(instance, 'move terminal to background');
			if (availableInstance) {
				this._logService.debug(`[SessionsTerminal] Hiding terminal ${availableInstance.instanceId} (does not belong to active key ${activeKey})`);
				this._terminalService.moveToBackground(availableInstance);
			}
		}

		// Set the terminal with the most recent command as active, unless the terminal view
		// opens on one of the session's terminals, such as that of a task that opened it.
		const foreground = this._terminalService.foregroundInstances;
		const activeInstance = this._terminalService.activeInstance;
		if (keepActiveTerminal && activeInstance && foreground.includes(activeInstance) && !this._chatWindowTerminalIds.has(activeInstance.instanceId)
			&& await this._terminalMatchesScope(activeInstance, activeKey, activeAgentHostAddress)) {
			return;
		}
		let mostRecent: ITerminalInstance | undefined;
		let mostRecentTimestamp = -1;
		for (const instance of foreground) {
			if (this._chatWindowTerminalIds.has(instance.instanceId)) {
				continue;
			}
			if (!await this._terminalMatchesScope(instance, activeKey, activeAgentHostAddress)) {
				continue;
			}
			if (this._isTerminalOperationCancelled(activeSession, generation) || this._isCustomViewActive()) {
				return;
			}
			const cmdDetection = instance.capabilities.get(TerminalCapability.CommandDetection);
			const lastCmd = cmdDetection?.commands.at(-1);
			if (lastCmd && lastCmd.timestamp > mostRecentTimestamp) {
				mostRecentTimestamp = lastCmd.timestamp;
				mostRecent = instance;
			}
		}
		let targetInstance = mostRecent;
		if (!targetInstance && (toShow.length > 0 || toHide.length > 0)) {
			targetInstance = foreground.find(instance =>
				!this._standaloneTerminalIds.has(instance.instanceId) &&
				(trackedTerminalIds.has(instance.instanceId) || forceForegroundTerminalIds.includes(instance.instanceId))
			) ?? foreground.find(instance => !this._standaloneTerminalIds.has(instance.instanceId));
		}
		if (targetInstance) {
			this._terminalService.setActiveInstance(targetInstance);
		}
	}

	/**
	 * Disposes (kills) terminals associated with the given session id. Used
	 * when a session is removed: removal is an explicit user action, so the pty
	 * is torn down.
	 *
	 * Never disposes the terminal the user is currently working in. Removal also
	 * covers session *graduation* (untitled → committed via `onDidReplaceSession`,
	 * which surfaces the skeleton in `removed`): the focused (active) instance is
	 * therefore protected while it shows in the main window. One a chat window of
	 * the removed session shows, which closes with the session, or one hidden in
	 * the background, such as by that window, is not protected: nothing would
	 * show it again.
	 *
	 * {@link reason} is logged for each killed terminal so unexpected disposals in
	 * the agents window can be diagnosed from the logs. See #313510, #318645.
	 */
	private async _closeTerminalsForSession(sessionId: string, reason: string): Promise<void> {
		const activeInstance = this._terminalService.activeInstance;
		const protectedInstanceId = activeInstance && !this._chatWindowTerminalIds.has(activeInstance.instanceId) && this._terminalService.foregroundInstances.includes(activeInstance) ? activeInstance.instanceId : undefined;
		for (const instance of this._getTrackedTerminalsForSession(sessionId)) {
			if (protectedInstanceId !== undefined && instance.instanceId === protectedInstanceId) {
				this._logService.info(`[SessionsTerminal] Skipping active terminal ${instance.instanceId} for session ${sessionId} (user is working in it)`);
				continue;
			}
			const availableInstance = this._getAvailableTerminal(instance, `close removed session terminal for session ${sessionId}`);
			if (!availableInstance) {
				continue;
			}
			this._logService.info(`[SessionsTerminal] Killing terminal ${availableInstance.instanceId} (session: ${sessionId}, reason: ${reason})`);
			await this._terminalService.safeDisposeTerminal(availableInstance);
			this._removeTerminalFromTrackedSessions(availableInstance.instanceId);
		}
	}

	private async _closeArchivedSessionTerminals(session: ISession): Promise<void> {
		const cleanupGeneration = this._getTerminalOperationGeneration(session.sessionId);
		const terminals = new Map(this._getTrackedTerminalsForSession(session.sessionId).map(instance => [instance.instanceId, instance]));
		const untrackedWorktreeTerminalIds = new Set<number>();
		const worktreeCwd = getSessionWorktreeCwd(session);
		const anotherLiveSessionSharesWorktree = worktreeCwd && this._sessionsManagementService.getSessions().some(candidate =>
			candidate.sessionId !== session.sessionId
			&& !candidate.isArchived.get()
			&& isEqual(getSessionWorktreeCwd(candidate), worktreeCwd)
		);
		if (worktreeCwd && !anotherLiveSessionSharesWorktree) {
			for (const instance of await this._findUntrackedTerminalsForResource(worktreeCwd)) {
				if (instance.instanceId === this._terminalService.activeInstance?.instanceId) {
					continue;
				}
				terminals.set(instance.instanceId, instance);
				untrackedWorktreeTerminalIds.add(instance.instanceId);
			}
		}
		if (!this._isArchiveCleanupCurrent(session.sessionId, cleanupGeneration)) {
			return;
		}

		for (const instance of terminals.values()) {
			if (!this._isArchiveCleanupCurrent(session.sessionId, cleanupGeneration)) {
				return;
			}
			if (untrackedWorktreeTerminalIds.has(instance.instanceId)
				&& (this._isTerminalTracked(instance.instanceId)
					|| this._terminalService.activeInstance?.instanceId === instance.instanceId)) {
				continue;
			}
			const availableInstance = this._getAvailableTerminal(instance, `close archived session terminal for session ${session.sessionId}`);
			if (!availableInstance) {
				continue;
			}
			this._logService.info(`[SessionsTerminal] Killing terminal ${availableInstance.instanceId} (session archived: ${session.sessionId})`);
			await this._terminalService.safeDisposeTerminal(availableInstance);
			if (availableInstance.isDisposed) {
				this._removeTerminalFromTrackedSessions(availableInstance.instanceId);
			}
			if (!this._isArchiveCleanupCurrent(session.sessionId, cleanupGeneration)) {
				await this._ensureActiveSessionTerminalAfterLateArchiveCleanup(session.sessionId);
				return;
			}
		}
	}

	private _isArchiveCleanupCurrent(sessionId: string, generation: number): boolean {
		return this._archivedSessionIds.has(sessionId)
			&& this._getTerminalOperationGeneration(sessionId) === generation;
	}

	private async _ensureActiveSessionTerminalAfterLateArchiveCleanup(sessionId: string): Promise<void> {
		const activeSession = this._mainWindowHost.session.get();
		if (!activeSession
			|| activeSession.sessionId !== sessionId
			|| activeSession.isArchived.get()
			|| activeSession.loading.get()
			|| activeSession.worktreePending?.get()) {
			return;
		}
		this._activeKey = undefined;
		this._activeAgentHostAddress = undefined;
		this._activeSessionId = undefined;
		await this._onActiveSessionChanged(activeSession, this._mainWindowHost.chat.get());
	}

	private async _findUntrackedTerminalsForResource(resource: URI): Promise<ITerminalInstance[]> {
		const result: ITerminalInstance[] = [];
		for (const instance of this._terminalService.instances) {
			if (!instance.shellLaunchConfig.attachPersistentProcess
				|| instance.shellLaunchConfig.hideFromUser
				|| this._isTerminalTracked(instance.instanceId)
				|| this._customViewTerminalOwners.has(instance.instanceId)) {
				continue;
			}
			try {
				if (isEqual(URI.file(await instance.getInitialCwd()), resource)
					&& !this._isTerminalTracked(instance.instanceId)
					&& !this._customViewTerminalOwners.has(instance.instanceId)) {
					result.push(instance);
				}
			} catch {
				// Ignore terminals whose cwd cannot be resolved.
			}
		}
		return result;
	}

	async dumpTracking(): Promise<void> {
		console.log(`[SessionsTerminal] Active key: ${this._activeKey ?? '<none>'}`);
		console.log(`[SessionsTerminal] Session terminals: ${JSON.stringify([...this._sessionTerminals.entries()].map(([sessionId, terminalIds]) => [sessionId, [...terminalIds]]))}`);
		// Foreground terminals are attached to the terminal view, which is not necessarily visible.
		console.log(`[SessionsTerminal] Terminal view visible: ${this._viewsService.isViewVisible(TERMINAL_VIEW_ID)}`);
		console.log('[SessionsTerminal] === All Terminals ===');
		for (const instance of this._terminalService.instances) {
			let cwd = '<unknown>';
			try { cwd = await instance.getInitialCwd(); } catch { /* ignored */ }
			const isForeground = this._terminalService.foregroundInstances.includes(instance);
			console.log(`  ${instance.instanceId} - ${cwd} - ${isForeground ? 'foreground' : 'background'}`);
		}
	}

	/**
	 * The terminals a chat window shows `session` with, in their order: the session's terminals in its working directory
	 * that no other chat window shows, or a new one there, created at `location`, in the chat window, rather than in the
	 * panel of the main window and moved. While the main window shows the session too, its panel keeps all but one of them.
	 */
	async getChatWindowTerminals(session: ISession, chat: IChat | undefined, location?: ITerminalLocationOptions): Promise<readonly ITerminalInstance[]> {
		const cwd = this._getActiveSessionTerminalInfo(session, chat)?.cwd ?? await this._pathService.userHome();
		const instances = await this._ensureTerminal(cwd, false, session, undefined, true, location);
		if (!instances.length) {
			return [];
		}
		const free = instances.filter(instance => !this._chatWindowTerminalIds.has(instance.instanceId));
		if (free.length) {
			const taken = this._mainWindowHost.session.get()?.sessionId === session.sessionId ? free.slice(0, 1) : free;
			// Taken at once, so that a chat window that asks meanwhile does not take them too.
			taken.forEach(terminal => this.setShownInChatWindow(terminal, true));
			return taken;
		}
		// Each chat window of the session has terminals of its own: the session's terminals are all in other windows.
		const created = await this._createChatWindowTerminal(session, cwd, location);
		return created ? [created] : [];
	}

	/** A new terminal of `session`, in its working directory, with its profile, created at `location`, in a chat window. */
	async createChatWindowTerminal(session: ISession, chat: IChat | undefined, location?: ITerminalLocationOptions): Promise<ITerminalInstance | undefined> {
		const cwd = this._getActiveSessionTerminalInfo(session, chat)?.cwd ?? await this._pathService.userHome();
		return this._createChatWindowTerminal(session, cwd, location);
	}

	private async _createChatWindowTerminal(session: ISession, cwd: URI, location: ITerminalLocationOptions | undefined): Promise<ITerminalInstance | undefined> {
		const created = this._getAvailableTerminal(await this._createTerminalForSession(cwd, session, location), `chat window terminal for ${cwd.fsPath}`);
		if (created) {
			this._trackTerminalsForSession(session.sessionId, [created], { sessionId: session.sessionId, key: cwd.fsPath.toLowerCase(), agentHostAddress: this._getSessionAgentHostAddress(session) });
			this.setShownInChatWindow(created, true);
		}
		return created;
	}

	/** Leaves `instance` to the chat window that shows it, out of the terminal panel, or gives it back to the panel. */
	setShownInChatWindow(instance: ITerminalInstance, shown: boolean): void {
		if (shown) {
			this._chatWindowTerminalIds.add(instance.instanceId);
		} else {
			this._chatWindowTerminalIds.delete(instance.instanceId);
		}
	}

	getChatWindowTerminalOwner(instance: ITerminalInstance): string | undefined {
		for (const [sessionId, terminalIds] of this._sessionTerminals) {
			if (terminalIds.has(instance.instanceId)) {
				return sessionId;
			}
		}
		return undefined;
	}

	trackChatWindowTerminal(session: ISession, instance: ITerminalInstance): void {
		this.setShownInChatWindow(instance, true);
		if (instance.isDisposed || this._sessionTerminals.get(session.sessionId)?.has(instance.instanceId)) {
			return;
		}
		// The session the window shows takes it, also from another session, such as a task terminal of the same working
		// directory and task that the window reused. Without its scope: such a terminal may run in another working directory
		// or on another host than the session's, which matching the session's terminals checks then.
		this._removeTerminalFromTrackedSessions(instance.instanceId);
		this._trackedTerminalScopes.delete(instance.instanceId);
		this._trackTerminalsForSession(session.sessionId, [instance]);
	}

	/**
	 * Shows every terminal in the terminal view, also those of other sessions. Foreground terminals are only attached to
	 * the panel, which can be hidden, so this opens the terminal view too.
	 */
	async showAllTerminals(): Promise<void> {
		this._showAllTerminals = { sessionId: this._mainWindowHost.session.get()?.sessionId };
		// A custom view whose terminals the panel shows isolates them again once Show All Terminals ends.
		this._customViewIsolationComplete = false;
		// Shown before the view opens, so that it does not open empty and create a terminal.
		for (const instance of this._terminalService.instances) {
			if (!this._terminalService.foregroundInstances.includes(instance)) {
				await this._terminalService.showBackgroundTerminal(instance, true);
				this._logService.trace(`[SessionsTerminal] Moved terminal ${instance.instanceId} to foreground`);
			}
		}
		await this._viewsService.openView(TERMINAL_VIEW_ID, true);
	}
}

registerWorkbenchContribution2(SessionsTerminalContribution.ID, SessionsTerminalContribution, WorkbenchPhase.AfterRestored);

/** The terminals of chat windows, showing the terminals of the sessions that {@link SessionsTerminalContribution} tracks. */
class SessionsChatWindowTerminals extends ChatWindowTerminals {
	constructor(
		@ITerminalService terminalService: ITerminalService,
		@ITerminalGroupService terminalGroupService: ITerminalGroupService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IChatWindowService chatWindowService: IChatWindowService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ISessionHostService sessionHostService: ISessionHostService,
	) {
		super(getWorkbenchContribution<SessionsTerminalContribution>(SessionsTerminalContribution.ID), terminalService, terminalGroupService, editorGroupsService, chatWindowService, sessionsManagementService, sessionHostService);
	}
}

registerSingleton(IChatWindowTerminalsService, SessionsChatWindowTerminals, InstantiationType.Delayed);

/** Shows the terminals of the sessions of chat windows in the windows, from the start: such as the terminals of restored windows. */
class ChatWindowTerminalsContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsChatWindowTerminals';

	constructor(@IChatWindowTerminalsService _chatWindowTerminalsService: IChatWindowTerminalsService) { }
}

registerWorkbenchContribution2(ChatWindowTerminalsContribution.ID, ChatWindowTerminalsContribution, WorkbenchPhase.AfterRestored);

/**
 * Registers an {@link AgentHostSessionTaskRunner} with the
 * {@link ISessionTaskRunnerRegistry}. Lives next to the other agent-host
 * terminal wiring so that the runner is removed together with the rest of
 * the sessions terminal contribution if the agents app shuts down.
 */
class RegisterAgentHostSessionTaskRunnerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.registerAgentHostTaskRunner';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@ISessionTaskRunnerRegistry registry: ISessionTaskRunnerRegistry,
	) {
		super();
		const runner = instantiationService.createInstance(AgentHostSessionTaskRunner);
		this._register(registry.register(runner));
	}
}

registerWorkbenchContribution2(RegisterAgentHostSessionTaskRunnerContribution.ID, RegisterAgentHostSessionTaskRunnerContribution, WorkbenchPhase.BlockStartup);

class DumpTerminalTrackingAction extends Action2 {

	constructor() {
		super({
			id: 'agentSession.dumpTerminalTracking',
			title: localize2('dumpTerminalTracking', "Dump Terminal Tracking"),
			f1: true,
		});
	}

	override async run(): Promise<void> {
		const contribution = getWorkbenchContribution<SessionsTerminalContribution>(SessionsTerminalContribution.ID);
		await contribution.dumpTracking();
	}
}

registerAction2(DumpTerminalTrackingAction);

class ShowAllTerminalsAction extends Action2 {

	constructor() {
		super({
			id: 'agentSession.showAllTerminals',
			title: localize2('showAllTerminals', "Show All Terminals"),
			f1: true,
		});
	}

	override async run(): Promise<void> {
		const contribution = getWorkbenchContribution<SessionsTerminalContribution>(SessionsTerminalContribution.ID);
		await contribution.showAllTerminals();
	}
}

registerAction2(ShowAllTerminalsAction);

// Reveals the terminal in the panel, creating one when there is none; the panel toggle follows it.
// Checked while the panel shows the terminal, when activating the entry hides the panel.
MenuRegistry.appendMenuItem(Menus.SessionActivityBar, {
	command: {
		id: TerminalCommandId.Focus,
		title: localize('sessionActivityBar.terminal', "Terminal"),
		icon: Codicon.terminal,
		precondition: CustomViewVisibleContext.negate(),
		toggled: ContextKeyExpr.and(PanelVisibleContext, ActivePanelContext.isEqualTo(TERMINAL_VIEW_ID)),
	},
	group: SessionActivityBarGroup.Panel,
	order: 0,
	when: ContextKeyExpr.and(
		IsAuxiliaryWindowContext.toNegated(),
		ContextKeyExpr.or(TerminalContextKeys.processSupported, TerminalContextKeys.terminalHasBeenCreated),
	),
});
