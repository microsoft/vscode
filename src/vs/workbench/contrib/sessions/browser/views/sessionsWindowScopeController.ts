/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableSignal, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { basename, extname, IExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { observableConfigValue, observableContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { hasWorkspaceFileExtension, WorkbenchMode, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { isPhoneLayout } from '../../../../browser/parts/sessions/mobileLayout.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IAgentsModeService, IAgentsModeStartSession } from '../../../../services/agentsMode/common/agentsMode.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchLayoutService } from '../../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../../services/lifecycle/common/lifecycle.js';
import { IChat, ISession } from '../../../../services/sessions/common/session.js';
import { IWorkbenchWorkspaceContextService } from '../../../../services/workspaces/common/workbenchWorkspaceContextService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { SESSIONS_LIST_WORKSPACES_FILTER_SETTING } from '../../common/chatConstants.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../common/sessionWorkspaces.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsService } from '../sessionsService.js';
import { SESSIONS_LIST_FILTER_CHIPS_SETTING } from '../../common/sessionConfig.js';
import { IInboxWorkspaceFilter, SessionsListFilters } from './sessionsListFilters.js';

/** Whether the Sessions view shows the experimental filter row, which shows the bar in an Agents-mode folder window. */
export function isSessionsFilterRowShown(layoutService: IWorkbenchLayoutService, filterChips: boolean): boolean {
	return !isPhoneLayout(layoutService) && filterChips;
}

/**
 * Whether the Sessions view shows its workspace and environment bar: with AI features available, where the workspaces filter
 * is on in a {@link SessionsWindowScopeController.isScopeBarWindow bar window}, or the filter row is on in an Agents-mode window
 * with folders of its own, or in an Agents-mode window opened for a session, whose bar is the only way back to the session.
 */
function isScopeBarShown(state: { readonly aiAvailable: boolean; readonly workspacesFilter: boolean; readonly scopeBarWindow: boolean; readonly folderAgentsMode: boolean; readonly filterRowShown: boolean; readonly sessionAgentsMode: boolean }): boolean {
	return state.aiAvailable && ((state.workspacesFilter && state.scopeBarWindow) || (state.folderAgentsMode && state.filterRowShown) || state.sessionAgentsMode);
}

/**
 * Where the bar starts when the window enters Agents mode: the first folder of the window's own workspace, also of a
 * multi-root workspace, or All Workspaces in an empty window.
 */
function getAgentsModeStartWorkspace(windowFolders: readonly URI[]): IInboxWorkspaceFilter | undefined {
	// TEMPORARY: a multi-root workspace starts on its first folder, as the Agents window has no multi-root workspaces
	// to pick yet. Revisit once it has them; starting on All Workspaces for more than one folder is the alternative.
	const folder = windowFolders.at(0);
	return folder && SessionsListFilters.toLocalInboxWorkspace(folder);
}

/** The `.code-workspace` file an empty window was opened in Agents mode for, if it was opened for one. */
function getAgentsModeStartWorkspaceFile(agentsModeService: IAgentsModeService): URI | undefined {
	const { windowFolders, startScope } = agentsModeService;
	return windowFolders.length === 0 && startScope && hasWorkspaceFileExtension(startScope) ? startScope : undefined;
}

/**
 * The workspace of the folder or `.code-workspace` file an empty window was opened in Agents mode for, as the bar picks it.
 * A workspace file is named `name`, else by its file name.
 */
function toAgentsModeStartScopeWorkspace(startScope: URI, name: string | undefined): IInboxWorkspaceFilter {
	return hasWorkspaceFileExtension(startScope)
		? SessionsListFilters.toLocalInboxWorkspaceRow(startScope, name ?? basename(startScope).slice(0, -extname(startScope).length))
		: SessionsListFilters.toLocalInboxWorkspace(startScope);
}

/** The session a window opened in Agents mode for a session offers in its bar, until the user removes it. */
export interface IAgentsModeWindowSession {
	readonly resource: URI;
	/** The nested session it was opened for, if any, which the list shows alone. */
	readonly chat?: URI;
	/** The session's title when it was last known, for the bar before the session is listed. */
	readonly label: string;
}

/**
 * Starts the bar of a window entering Agents mode on the window's own folder, or an empty window on all sessions, where the
 * bar will show. It writes the window's stored pick as the window is about to enter: the switch then creates the Chat view's
 * Sessions list, and the Sessions view may open later, and the filters of every view of the window follow the stored pick.
 * Going back into the mode after a declined workspace switch keeps the pick the user made in the mode. Where the bar won't
 * show, {@link SessionsWindowScopeController} fixes the pick instead, which is not the user's and must not replace theirs.
 *
 * An empty window opened in Agents mode for a folder, a `.code-workspace` file or a session enters the mode before any
 * view exists: once per window, it starts there, unless the window already has a pick of its own, and starts a new session
 * in the folder or opens the session. A window opened for a session offers it in its bar until the user removes it, and
 * keeps the user's pick when it goes back into the mode.
 */
export class SessionsAgentsModeStartPick extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsAgentsModeStartPick';

	/** Set once the window started on what it was opened in Agents mode for: All Workspaces stores no pick, so it would start again. */
	private static readonly START_PICKED_STORAGE_KEY = 'sessions.agentsModeStartScopePicked';
	/** Set once the window started on a session, for the window's life: also after a restart and after the session is removed. */
	private static readonly SESSION_WINDOW_STORAGE_KEY = 'sessions.agentsModeSessionWindow';
	private static readonly WINDOW_SESSION_STORAGE_KEY = 'sessions.agentsModeWindowSession';
	/** How long the window waits for the session it was opened for to be listed before it gives up opening it. */
	private static readonly START_SESSION_TIMEOUT = 10_000;

	/** Whether the window was opened in Agents mode for a session. */
	static isSessionWindow(storageService: IStorageService): boolean {
		return storageService.getBoolean(SessionsAgentsModeStartPick.SESSION_WINDOW_STORAGE_KEY, StorageScope.WORKSPACE, false);
	}

	/** The session the window offers in its bar, until the user removes it. */
	static readWindowSession(storageService: IStorageService, logService: ILogService): IAgentsModeWindowSession | undefined {
		const raw = storageService.get(SessionsAgentsModeStartPick.WINDOW_SESSION_STORAGE_KEY, StorageScope.WORKSPACE);
		if (raw === undefined) {
			return undefined;
		}
		try {
			const value: unknown = JSON.parse(raw);
			if (!isStoredWindowSession(value)) {
				throw new Error('Invalid window session.');
			}
			return { resource: URI.parse(value.resource), chat: value.chat !== undefined ? URI.parse(value.chat) : undefined, label: value.label };
		} catch (error) {
			logService.warn('Unable to restore the window session.', error);
			return undefined;
		}
	}

	/** Fires when the session the window offers in its bar changes. */
	static onDidChangeWindowSession(storageService: IStorageService, disposables: DisposableStore): Event<unknown> {
		return storageService.onDidChangeValue(StorageScope.WORKSPACE, SessionsAgentsModeStartPick.WINDOW_SESSION_STORAGE_KEY, disposables);
	}

	/**
	 * Removes the session the window offers in its bar: where the window's pick is that session or one of its nested sessions,
	 * it picks All Workspaces first, so the bar never shows a session it no longer offers. The window never starts on it again.
	 */
	static removeWindowSession(storageService: IStorageService, logService: ILogService, extUri: IExtUri): void {
		const windowSession = SessionsAgentsModeStartPick.readWindowSession(storageService, logService);
		if (windowSession) {
			SessionsListFilters.unpickStoredInboxSession(storageService, logService, extUri, windowSession.resource);
		}
		storageService.remove(SessionsAgentsModeStartPick.WINDOW_SESSION_STORAGE_KEY, StorageScope.WORKSPACE);
	}

	private static storeWindowSession(storageService: IStorageService, session: IAgentsModeWindowSession): void {
		const value: IStoredWindowSession = { resource: session.resource.toString(), chat: session.chat?.toString(), label: session.label };
		storageService.store(SessionsAgentsModeStartPick.WINDOW_SESSION_STORAGE_KEY, JSON.stringify(value), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private readonly startSessionWait = this._register(new MutableDisposable());

	constructor(
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
	) {
		super();
		this.startOnce();
		this._register(agentsModeService.onWillChange(({ active, resumed }) => {
			// A window opened for a session keeps the user's pick when it goes back into the mode, whatever it is
			if (SessionsAgentsModeStartPick.isSessionWindow(storageService)) {
				return;
			}
			const windowFolders = agentsModeService.windowFolders;
			// Read with the editor configuration from before the switch, while the controller reads it after: they agree only
			// while neither the workspaces filter nor the filter chips setting has an Agents-mode default
			const barShown = isScopeBarShown({
				aiAvailable: !!contextKeyService.getContextKeyValue<boolean>(ChatContextKeys.enabled.key) && !chatEntitlementService.sentiment.hidden,
				workspacesFilter: !!configurationService.getValue<boolean>(SESSIONS_LIST_WORKSPACES_FILTER_SETTING),
				scopeBarWindow: true,
				folderAgentsMode: windowFolders.length > 0,
				filterRowShown: isSessionsFilterRowShown(layoutService, !!configurationService.getValue<boolean>(SESSIONS_LIST_FILTER_CHIPS_SETTING)),
				sessionAgentsMode: false,
			});
			if (active && !resumed && barShown) {
				SessionsListFilters.pickStoredInboxWorkspace(storageService, logService, uriIdentityService.extUri, getAgentsModeStartWorkspace(windowFolders));
			}
		}));
		// A deleted session is no longer offered, and a pick of it becomes All Workspaces; an archived one stays
		this._register(sessionsManagementService.onDidDeleteSession(session => this.onDidDelete(session.resource)));
		this._register(sessionsManagementService.onDidDeleteChat(({ chatResource }) => this.onDidDelete(chatResource)));
	}

	/**
	 * Starts an empty window opened in Agents mode for a folder, a `.code-workspace` file or a session there, once per window:
	 * the window keeps its configuration over a reload. A session start writes the session the window offers and picks it;
	 * a folder start picks the folder unless the window already has a pick of its own.
	 */
	private startOnce(): void {
		const { startScope, startSession } = this.agentsModeService;
		if (!this.agentsModeService.isActive || (!startScope && !startSession)
			|| this.storageService.getBoolean(SessionsAgentsModeStartPick.START_PICKED_STORAGE_KEY, StorageScope.WORKSPACE, false)) {
			return;
		}
		if (startSession) {
			SessionsAgentsModeStartPick.storeWindowSession(this.storageService, { resource: startSession.session, chat: startSession.chat, label: '' });
			SessionsListFilters.pickStoredInboxSession(this.storageService, { resource: startSession.session.toString(), chat: startSession.chat?.toString() });
			this.storageService.store(SessionsAgentsModeStartPick.SESSION_WINDOW_STORAGE_KEY, true, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			this.storageService.store(SessionsAgentsModeStartPick.START_PICKED_STORAGE_KEY, true, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			this.openStartSession(startSession).catch(onUnexpectedError);
		} else if (startScope) {
			if (!SessionsListFilters.hasStoredInboxScope(this.storageService, this.logService)) {
				const workspaceFile = getAgentsModeStartWorkspaceFile(this.agentsModeService);
				const name = workspaceFile && this.sessionWorkspacesService.getWorkspace(workspaceFile)?.name;
				SessionsListFilters.pickStoredInboxWorkspace(this.storageService, this.logService, this.uriIdentityService.extUri, toAgentsModeStartScopeWorkspace(startScope, name));
			}
			this.storageService.store(SessionsAgentsModeStartPick.START_PICKED_STORAGE_KEY, true, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			this.openNewStartSession(startScope).catch(onUnexpectedError);
		}
	}

	/**
	 * Starts a new session in the folder an empty window was opened in Agents mode for, or in the default folder of its
	 * `.code-workspace` file with that workspace selected, once the window has restored. A workspace file the workspaces
	 * service does not know is opened in it first, as the new session's workspace picker only selects a workspace it knows.
	 * The pick of such a file was made under the file's name before it was read, so while it is still picked, it is labelled
	 * by the workspace's name.
	 */
	private async openNewStartSession(startScope: URI): Promise<void> {
		await this.lifecycleService.when(LifecyclePhase.Restored);
		const workspaceFile = getAgentsModeStartWorkspaceFile(this.agentsModeService);
		if (!workspaceFile) {
			await this.sessionsService.openNewSession({ folderUri: startScope, cancelRestore: true });
			return;
		}
		const workspace = this.sessionWorkspacesService.getWorkspace(workspaceFile) ?? await this.sessionWorkspacesService.openWorkspace(workspaceFile);
		SessionsListFilters.relabelStoredInboxWorkspaceRow(this.storageService, this.logService, this.uriIdentityService.extUri, workspaceFile, workspace.name);
		const folderUri = workspace.folders.at(0);
		if (folderUri) {
			await this.sessionsService.openNewSession({ folderUri, workspaceConfig: { uri: workspace.uri, name: workspace.name, folders: workspace.folders }, cancelRestore: true });
		}
	}

	/**
	 * Opens the session, or its nested session, an empty window was opened in Agents mode for, once the window has restored
	 * and the session is listed, and keeps its title for the bar. A session not listed in time is gone, as a deleted one.
	 */
	private async openStartSession(start: IAgentsModeStartSession): Promise<void> {
		await this.lifecycleService.when(LifecyclePhase.Restored);
		const found = await this.waitForStartSession(start);
		if (found === 'timeout') {
			this.logService.info('[SessionsAgentsModeStartPick] The session the window was opened for is not listed, so the window no longer offers it.');
			SessionsAgentsModeStartPick.removeWindowSession(this.storageService, this.logService, this.uriIdentityService.extUri);
			return;
		}
		if (!found) {
			return;
		}
		const windowSession = SessionsAgentsModeStartPick.readWindowSession(this.storageService, this.logService);
		if (windowSession) {
			SessionsAgentsModeStartPick.storeWindowSession(this.storageService, { ...windowSession, label: (found.chat ?? found.session).title.get() });
		}
		if (found.chat) {
			await this.sessionsService.openChat(found.session, found.chat.resource);
		} else {
			await this.sessionsService.openSession(found.session.resource);
		}
	}

	private findStartSession(start: IAgentsModeStartSession): { readonly session: ISession; readonly chat?: IChat } | undefined {
		if (start.chat) {
			return this.sessionsManagementService.getSessionForChatResource(start.chat);
		}
		const session = this.sessionsManagementService.getSession(start.session);
		return session && { session };
	}

	/** The session to open, once listed: `'timeout'` when it is not listed in time, `undefined` when this is disposed first. */
	private waitForStartSession(start: IAgentsModeStartSession): Promise<{ readonly session: ISession; readonly chat?: IChat } | 'timeout' | undefined> {
		const found = this.findStartSession(start);
		if (found) {
			return Promise.resolve(found);
		}
		return new Promise(resolve => {
			const store = new DisposableStore();
			const finish = (value: { readonly session: ISession; readonly chat?: IChat } | 'timeout') => {
				resolve(value);
				this.startSessionWait.clear();
			};
			store.add(this.sessionsManagementService.onDidChangeSessions(() => {
				const listed = this.findStartSession(start);
				if (listed) {
					finish(listed);
				}
			}));
			disposableTimeout(() => finish('timeout'), SessionsAgentsModeStartPick.START_SESSION_TIMEOUT, store);
			store.add(toDisposable(() => resolve(undefined)));
			this.startSessionWait.value = store;
		});
	}

	private onDidDelete(resource: URI): void {
		const windowSession = SessionsAgentsModeStartPick.readWindowSession(this.storageService, this.logService);
		const extUri = this.uriIdentityService.extUri;
		if (windowSession && (extUri.isEqual(windowSession.resource, resource) || !!windowSession.chat && extUri.isEqual(windowSession.chat, resource))) {
			SessionsAgentsModeStartPick.removeWindowSession(this.storageService, this.logService, extUri);
		}
	}
}

interface IStoredWindowSession {
	readonly resource: string;
	readonly chat?: string;
	readonly label: string;
}

function isStoredWindowSession(value: unknown): value is IStoredWindowSession {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const { resource, chat, label } = value as Partial<Record<keyof IStoredWindowSession, unknown>>;
	return typeof resource === 'string' && resource.length > 0 && (chat === undefined || (typeof chat === 'string' && chat.length > 0)) && typeof label === 'string';
}

/**
 * Decides whether the Sessions view shows its workspace and environment bar, and scopes the window to the workspace picked in
 * it while the bar shows and while a window with folders of its own is in Agents mode: All Workspaces scopes it to no
 * workspace. A window has one Sessions view, which creates this. On dispose, or once the pick no longer scopes the window,
 * it scopes the window back, unless something else changed the scope since. When the window enters Agents mode, it starts
 * the pick on the window's own folder. An empty window opened in Agents mode for a folder or a `.code-workspace` file treats
 * it as its own, and one opened for a session offers the session in its bar and scopes the window to the session's folder
 * while it is picked: {@link SessionsAgentsModeStartPick} starts them there.
 */
export class SessionsWindowScopeController extends Disposable {

	/**
	 * Whether this window is one that shows the bar: the Agents window and empty editor windows. Folder and multi-root editor
	 * windows keep their own folders as their scope, so they show no bar. The Inbox grouping shows the bar in these windows
	 * even while {@link SESSIONS_LIST_WORKSPACES_FILTER_SETTING} is off.
	 */
	readonly isScopeBarWindow: IObservable<boolean>;

	/**
	 * Whether an editable bar scopes the window in every grouping: the workspaces filter is on in a bar window, or the
	 * experimental row is on in an Agents-mode folder window. Both require AI features to be available.
	 */
	readonly barShown: IObservable<boolean>;

	/**
	 * Whether the bar's workspace pick scopes the window and the view's lists in every grouping: while {@link barShown}, and
	 * while a window with folders of its own is in Agents mode, which starts it on its folder, also with the bar hidden.
	 */
	readonly scopesWindow: IObservable<boolean>;

	/**
	 * Whether the pick is fixed: it {@link scopesWindow scopes the window} while the bar is not {@link barShown shown}, so
	 * the user cannot change it. The Inbox bar shows it read-only and Reset Filters keeps it.
	 */
	readonly scopePickFixed: IObservable<boolean>;

	/**
	 * The window's own folders while the pick {@link scopesWindow scopes the window}, which the bar offers also before they
	 * have sessions; empty otherwise.
	 */
	readonly windowWorkspaces: IObservable<readonly IInboxWorkspaceFilter[]>;

	/** The session the window was opened in Agents mode for, which the bar offers until the user removes it. */
	readonly windowSession: IObservable<IAgentsModeWindowSession | undefined>;

	private readonly scopeBarFilters = observableValue<SessionsListFilters | undefined>(this, undefined);
	private readonly scopeBarPickChanged = observableSignal(this);
	private readonly scopeBarFiltersListener = this._register(new MutableDisposable());
	/** The `.code-workspace` file an empty window was opened for, as read from the file while the workspaces service does not know it. */
	private readonly resolvedStartWorkspace = observableValue<IRecentSessionWorkspace | undefined>(this, undefined);

	constructor(
		filterRowShown: IObservable<boolean>,
		@IWorkbenchWorkspaceContextService workspaceContextService: IWorkbenchWorkspaceContextService,
		@IConfigurationService configurationService: IConfigurationService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IStorageService private readonly storageService: IStorageService,
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
		@ISessionsManagementService sessionsManagementService: ISessionsManagementService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		const startWorkspaceFile = getAgentsModeStartWorkspaceFile(agentsModeService);
		if (startWorkspaceFile && !sessionWorkspacesService.getWorkspace(startWorkspaceFile)) {
			sessionWorkspacesService.resolveWorkspaceFile(startWorkspaceFile).then(workspace => this.resolvedStartWorkspace.set(workspace, undefined), onUnexpectedError);
		}
		const enabled = observableConfigValue<boolean>(SESSIONS_LIST_WORKSPACES_FILTER_SETTING, false, configurationService);
		const chatEnabled = observableContextKey<boolean>(ChatContextKeys.enabled.key, contextKeyService);
		// One signal for every switch of the window, so its state is read live and consistently: switching delegates fires
		// several events, and state derived from each of them separately would be stale while the others are delivered.
		const windowChanged = observableSignalFromEvent(this, Event.any<unknown>(workspaceContextService.onDidChangeWorkbenchState, workspaceContextService.onDidChangeWorkbenchMode, agentsModeService.onDidChange));
		this.isScopeBarWindow = derived(this, reader => {
			windowChanged.read(reader);
			return workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents || workspaceContextService.getWorkbenchState() === WorkbenchState.EMPTY;
		});
		const aiAvailable = derived(this, reader => !!chatEnabled.read(reader) && !chatEntitlementService.sentimentObs.read(reader).hidden);
		const inFolderAgentsMode = derived(this, reader => {
			windowChanged.read(reader);
			return agentsModeService.isActive && (agentsModeService.windowFolders.length > 0 || !!agentsModeService.startScope);
		});
		const windowSessionChanged = observableSignalFromEvent(this, SessionsAgentsModeStartPick.onDidChangeWindowSession(storageService, this._store));
		this.windowSession = derived(this, reader => {
			windowSessionChanged.read(reader);
			return SessionsAgentsModeStartPick.readWindowSession(storageService, logService);
		});
		const inSessionAgentsMode = derived(this, reader => {
			windowChanged.read(reader);
			windowSessionChanged.read(reader);
			return agentsModeService.isActive && SessionsAgentsModeStartPick.isSessionWindow(storageService);
		});
		this.barShown = derived(this, reader => isScopeBarShown({
			aiAvailable: aiAvailable.read(reader),
			workspacesFilter: enabled.read(reader),
			scopeBarWindow: this.isScopeBarWindow.read(reader),
			folderAgentsMode: inFolderAgentsMode.read(reader),
			filterRowShown: filterRowShown.read(reader),
			sessionAgentsMode: inSessionAgentsMode.read(reader),
		}));
		this.scopesWindow = derived(this, reader => this.barShown.read(reader) || (inFolderAgentsMode.read(reader) && aiAvailable.read(reader)));
		this.scopePickFixed = derived(this, reader => this.scopesWindow.read(reader) && !this.barShown.read(reader));
		this.windowWorkspaces = derived(this, reader => {
			if (!this.scopesWindow.read(reader)) {
				return [];
			}
			const { windowFolders } = agentsModeService;
			if (windowFolders.length > 0) {
				return windowFolders.map(folder => SessionsListFilters.toLocalInboxWorkspace(folder));
			}
			const start = this.getAgentsModeStartWorkspace(reader);
			return start ? [start] : [];
		});

		// A fixed pick stays on the window's own folder: also after a restore in the mode or the setting turning off, as the pick
		// may have been widened while the bar showed. Runs before the scope below, so the window is not scoped to a stale pick first.
		// Not unfixed on dispose: the filters' list goes away with the view, and unfixing would update a list whose context key
		// service is already disposed. Replacing the filters unfixes the old ones, which then read their stored pick again
		let previousFilters: SessionsListFilters | undefined;
		let wasFixed = false;
		this._register(autorun(reader => {
			const filters = this.scopeBarFilters.read(reader);
			const sameFilters = previousFilters === filters;
			if (previousFilters && !sameFilters) {
				previousFilters.setInboxScopeFixed(false);
			}
			previousFilters = filters;
			if (!filters) {
				wasFixed = false;
				return;
			}
			const fixed = this.scopePickFixed.read(reader);
			if (fixed) {
				filters.setInboxScopeFixed(true);
				filters.pickInboxWorkspace(this.getAgentsModeStartWorkspace(reader));
			} else {
				// The bar shows in the mode, as the setting turned on: it starts on the window's own folder, as when the
				// window enters the mode with the setting on, rather than on the pick from before the mode. Kept while
				// unfixing, so the scope never moves to the pick from before, not even for a moment
				filters.setInboxScopeFixed(false, sameFilters && wasFixed && this.barShown.read(reader));
			}
			wasFixed = fixed;
		}));

		const sessionsChanged = observableSignalFromEvent(this, sessionsManagementService.onDidChangeSessions);
		let owned = false;
		let lastScope: URI | undefined;
		let written: { readonly mode: WorkbenchMode; readonly scope: URI | undefined } | undefined;
		const reset = () => {
			if (owned) {
				owned = false;
				written = undefined;
				if (uriIdentityService.extUri.isEqual(workspaceContextService.getWorkbenchScope(), lastScope)) {
					workspaceContextService.resetWorkbenchScope();
				}
			}
		};
		this._register(autorun(reader => {
			const filters = this.scopeBarFilters.read(reader);
			if (!filters || !this.scopesWindow.read(reader)) {
				reset();
				return;
			}
			this.scopeBarPickChanged.read(reader);
			// Each mode has its own scope, so the pick applies again to the mode the window switched to
			windowChanged.read(reader);
			const { workspace, session: pickedSession } = filters.inboxScope;
			if (pickedSession) {
				// A session scopes the window to its folder, a quick chat or a session not listed to no folder
				sessionsChanged.read(reader);
				const session = (pickedSession.chat !== undefined ? sessionsManagementService.getSessionForChatResource(URI.parse(pickedSession.chat))?.session : undefined)
					?? sessionsManagementService.getSession(URI.parse(pickedSession.resource));
				lastScope = session && !session.isQuickChat?.read(reader) ? session.workspace.read(reader)?.uri : undefined;
			} else {
				// A workspace file scopes the window to its default folder: the window's scope is a folder
				lastScope = workspace && workspace !== 'none'
					? workspace.workspaceRow ? this.readWorkspace(URI.parse(workspace.resource), reader)?.folders.at(0) : URI.parse(workspace.resource)
					: undefined;
			}
			const mode = workspaceContextService.getWorkbenchMode();
			// Skips only a write this controller already made in this mode: a pick equal to the mode's default scope is still set explicitly
			const unchanged = owned && written?.mode === mode && uriIdentityService.extUri.isEqual(written.scope, lastScope)
				&& uriIdentityService.extUri.isEqual(workspaceContextService.getWorkbenchScope(), lastScope);
			owned = true;
			if (!unchanged) {
				written = { mode, scope: lastScope };
				workspaceContextService.setWorkbenchScope(lastScope);
			}
		}));
		this._register(toDisposable(reset));
	}

	/** The workspace of a `.code-workspace` file as the workspaces service knows it, else as read from the file the window was opened for. */
	private readWorkspace(workspaceFile: URI, reader: IReader | undefined): IRecentSessionWorkspace | undefined {
		this.sessionWorkspacesService.workspaces.read(reader);
		const resolved = this.resolvedStartWorkspace.read(reader);
		return this.sessionWorkspacesService.getWorkspace(workspaceFile)
			?? (resolved && this.uriIdentityService.extUri.isEqual(resolved.uri, workspaceFile) ? resolved : undefined);
	}

	/**
	 * Where the bar starts when the window enters Agents mode: the window's first folder, also of a multi-root workspace,
	 * else the folder or `.code-workspace` file an empty window was opened in the mode for, or All Workspaces.
	 */
	private getAgentsModeStartWorkspace(reader?: IReader): IInboxWorkspaceFilter | undefined {
		const { windowFolders, startScope } = this.agentsModeService;
		// TEMPORARY: a multi-root workspace starts on its first folder, as the Agents window has no multi-root workspaces
		// to pick yet. Revisit once it has them; starting on All Workspaces for more than one folder is the alternative.
		const folder = windowFolders.at(0);
		if (folder) {
			return SessionsListFilters.toLocalInboxWorkspace(folder);
		}
		return startScope && toAgentsModeStartScopeWorkspace(startScope, this.readWorkspace(startScope, reader)?.name);
	}

	/** Sets the filters of the view's bar, whose workspace pick scopes the window while {@link scopesWindow}. */
	setScopeBarFilters(filters: SessionsListFilters): void {
		this.scopeBarFiltersListener.value = filters.onDidChange(() => this.scopeBarPickChanged.trigger(undefined));
		this.scopeBarFilters.set(filters, undefined);
	}

	/**
	 * Removes the session the window was opened for from the bar: a pick of it, or of one of its nested sessions, becomes
	 * All Workspaces.
	 */
	removeWindowSession(): void {
		const windowSession = this.windowSession.get();
		const filters = this.scopeBarFilters.get();
		if (windowSession && filters?.isInboxScopeSession({ resource: windowSession.resource })) {
			filters.setInboxWorkspace(undefined);
		}
		SessionsAgentsModeStartPick.removeWindowSession(this.storageService, this.logService, this.uriIdentityService.extUri);
	}
}
