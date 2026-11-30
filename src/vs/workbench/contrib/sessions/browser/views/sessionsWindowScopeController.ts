/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableSignal, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { basename, extname } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { observableConfigValue, observableContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { hasWorkspaceFileExtension, WorkbenchMode, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchWorkspaceContextService } from '../../../../services/workspaces/common/workbenchWorkspaceContextService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING } from '../../common/sessionConfig.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../common/sessionWorkspaces.js';
import { ISessionsService } from '../sessionsService.js';
import { IInboxWorkspaceFilter, SessionsListFilters } from './sessionsListFilters.js';

/** The `.code-workspace` file an empty window was opened in Agents mode for, if it was opened for one. */
function getAgentsModeStartWorkspaceFile({ windowFolders, startScope }: IAgentsModeService): URI | undefined {
	return windowFolders.length === 0 && startScope && hasWorkspaceFileExtension(startScope) ? startScope : undefined;
}

/**
 * Where the bar starts when the window enters Agents mode: the window's first folder, also of a multi-root workspace,
 * else the folder or `.code-workspace` file an empty window was opened in the mode for, or All Workspaces. A workspace
 * file is labelled by `getWorkspaceName`, else by its file name.
 */
function getAgentsModeStartWorkspace(agentsModeService: IAgentsModeService, getWorkspaceName: (workspaceFile: URI) => string | undefined): IInboxWorkspaceFilter | undefined {
	const { windowFolders, startScope } = agentsModeService;
	// TEMPORARY: a multi-root workspace starts on its first folder, as the Agents window has no multi-root workspaces
	// to pick yet. Revisit once it has them; starting on All Workspaces for more than one folder is the alternative.
	const folder = windowFolders.at(0) ?? startScope;
	if (!folder) {
		return undefined;
	}
	const workspaceFile = getAgentsModeStartWorkspaceFile(agentsModeService);
	if (workspaceFile) {
		const name = getWorkspaceName(workspaceFile) ?? basename(workspaceFile).slice(0, -extname(workspaceFile).length);
		return SessionsListFilters.toLocalInboxWorkspaceRow(workspaceFile, name);
	}
	return SessionsListFilters.toLocalInboxWorkspace(folder);
}

/**
 * Decides which windows show the Inbox workspace bar, and scopes a window with folders of its own in Agents mode to its own
 * folder: it fixes the pick there, so the user cannot change it. A window has one Sessions view, which creates this. On
 * dispose, or once the pick no longer scopes the window, it scopes the window back, unless something else changed the scope
 * since. An empty window opened in Agents mode for a folder or a `.code-workspace` file treats it as its own: once, it starts
 * the pick on it and a new session in it.
 */
export class SessionsWindowScopeController extends Disposable {

	private static readonly AGENTS_MODE_START_SCOPE_PICKED_STORAGE_KEY = 'sessions.agentsModeStartScopePicked';

	/**
	 * Whether this window is one that offers the workspace bar: the Agents window and empty editor windows. Folder and
	 * multi-root editor windows keep their own folders as their scope, so they show no bar, except in Agents mode. The bar
	 * shows only in Inbox, and only while Inbox's own setting for it is on ({@link inboxBarEnabled}).
	 */
	readonly isScopeBarWindow: IObservable<boolean>;

	/** Whether Inbox's own setting enables its bar in this window. */
	readonly inboxBarEnabled: IObservable<boolean>;

	/**
	 * Whether the workspace pick scopes the window and the view's lists in every grouping: while a window with folders of its
	 * own, or opened for a folder, is in Agents mode, with AI features available.
	 */
	readonly scopesWindow: IObservable<boolean>;

	/**
	 * Whether the pick is fixed, which it is whenever it {@link scopesWindow scopes the window}: the user cannot change it.
	 * The Inbox bar, where it shows, shows it read-only, and Reset Filters keeps it.
	 */
	readonly scopePickFixed: IObservable<boolean>;

	/**
	 * The window's own folders while the pick {@link scopesWindow scopes the window}, which the bar offers also before they
	 * have sessions; empty otherwise.
	 */
	readonly windowWorkspaces: IObservable<readonly IInboxWorkspaceFilter[]>;

	private readonly scopeBarFilters = observableValue<SessionsListFilters | undefined>(this, undefined);
	private readonly scopeBarPickChanged = observableSignal(this);
	private readonly scopeBarFiltersListener = this._register(new MutableDisposable());
	/** The `.code-workspace` file an empty window was opened for, as read from the file while the workspaces service does not know it. */
	private readonly resolvedStartWorkspace = observableValue<IRecentSessionWorkspace | undefined>(this, undefined);

	constructor(
		@IWorkbenchWorkspaceContextService workspaceContextService: IWorkbenchWorkspaceContextService,
		@IConfigurationService configurationService: IConfigurationService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@IAgentsModeService private readonly agentsModeService: IAgentsModeService,
		@IStorageService private readonly storageService: IStorageService,
		@ISessionWorkspacesService private readonly sessionWorkspacesService: ISessionWorkspacesService,
		@ISessionsService private readonly sessionsService: ISessionsService,
	) {
		super();
		const startWorkspaceFile = getAgentsModeStartWorkspaceFile(this.agentsModeService);
		if (startWorkspaceFile && !sessionWorkspacesService.getWorkspace(startWorkspaceFile)) {
			sessionWorkspacesService.resolveWorkspaceFile(startWorkspaceFile).then(workspace => this.resolvedStartWorkspace.set(workspace, undefined), onUnexpectedError);
		}
		const chatEnabled = observableContextKey<boolean>(ChatContextKeys.enabled.key, contextKeyService);
		// One signal for every switch of the window, so its state is read live and consistently: switching delegates fires
		// several events, and state derived from each of them separately would be stale while the others are delivered.
		const windowChanged = observableSignalFromEvent(this, Event.any<unknown>(workspaceContextService.onDidChangeWorkbenchState, workspaceContextService.onDidChangeWorkbenchMode, agentsModeService.onDidChange));
		this.isScopeBarWindow = derived(this, reader => {
			windowChanged.read(reader);
			return workspaceContextService.getWorkbenchMode() === WorkbenchMode.Agents || workspaceContextService.getWorkbenchState() === WorkbenchState.EMPTY;
		});
		const inboxBarSetting = observableConfigValue<boolean>(SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING, false, configurationService);
		this.inboxBarEnabled = derived(this, reader => inboxBarSetting.read(reader) && this.isScopeBarWindow.read(reader));
		const aiAvailable = derived(this, reader => !!chatEnabled.read(reader) && !chatEntitlementService.sentimentObs.read(reader).hidden);
		const inFolderAgentsMode = derived(this, reader => {
			windowChanged.read(reader);
			return agentsModeService.isActive && (agentsModeService.windowFolders.length > 0 || !!agentsModeService.startScope);
		});
		this.scopesWindow = derived(this, reader => inFolderAgentsMode.read(reader) && aiAvailable.read(reader));
		this.scopePickFixed = this.scopesWindow;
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

		// A fixed pick stays on the window's own folder, also after a restore in the mode. Runs before the scope below, so the
		// window is not scoped to a stale pick first.
		// Not unfixed on dispose: the filters' list goes away with the view, and unfixing would update a list whose context key
		// service is already disposed. Replacing the filters unfixes the old ones, which then read their stored pick again
		let previousFilters: SessionsListFilters | undefined;
		this._register(autorun(reader => {
			const filters = this.scopeBarFilters.read(reader);
			if (previousFilters && previousFilters !== filters) {
				previousFilters.setInboxScopeFixed(false);
			}
			previousFilters = filters;
			if (!filters) {
				return;
			}
			if (this.scopePickFixed.read(reader)) {
				filters.setInboxScopeFixed(true);
				filters.pickInboxWorkspace(this.getAgentsModeStartWorkspace(reader));
			} else {
				filters.setInboxScopeFixed(false);
			}
		}));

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
			const workspace = filters.inboxScope.workspace;
			// A workspace file scopes the window to its default folder: the window's scope is a folder
			lastScope = workspace && workspace !== 'none'
				? workspace.workspaceRow ? this.readWorkspace(URI.parse(workspace.resource), reader)?.folders.at(0) : URI.parse(workspace.resource)
				: undefined;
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

	private getAgentsModeStartWorkspace(reader?: IReader): IInboxWorkspaceFilter | undefined {
		return getAgentsModeStartWorkspace(this.agentsModeService, workspaceFile => this.readWorkspace(workspaceFile, reader)?.name);
	}

	/**
	 * Starts a new session in the folder an empty window was opened in Agents mode for, or in the default folder of its
	 * `.code-workspace` file with that workspace selected. A workspace file the workspaces service does not know is opened
	 * in it first, as the new session's workspace picker only selects a workspace it knows. The bar's pick of such a file was
	 * seeded under the file's name before it was read, so while it is still picked, it is labelled by the workspace's name.
	 */
	private async openAgentsModeStartSession(startScope: URI, filters: SessionsListFilters): Promise<void> {
		const workspaceFile = getAgentsModeStartWorkspaceFile(this.agentsModeService);
		if (!workspaceFile) {
			await this.sessionsService.openNewSession({ folderUri: startScope, cancelRestore: true });
			return;
		}
		const workspace = this.sessionWorkspacesService.getWorkspace(workspaceFile) ?? await this.sessionWorkspacesService.openWorkspace(workspaceFile);
		const picked = filters.inboxScope.workspace;
		if (picked && picked !== 'none' && picked.workspaceRow && picked.label !== workspace.name && this.uriIdentityService.extUri.isEqual(URI.parse(picked.resource), workspaceFile)) {
			filters.pickInboxWorkspace(SessionsListFilters.toLocalInboxWorkspaceRow(workspaceFile, workspace.name));
		}
		const folderUri = workspace.folders.at(0);
		if (folderUri) {
			await this.sessionsService.openNewSession({ folderUri, workspaceConfig: { uri: workspace.uri, name: workspace.name, folders: workspace.folders }, cancelRestore: true });
		}
	}

	/** Sets the filters of the view's bar, whose workspace pick scopes the window while {@link scopesWindow}. */
	setScopeBarFilters(filters: SessionsListFilters): void {
		// An empty window opened in Agents mode for a folder or workspace file entered the mode before any view existed, so the
		// pick was not seeded as the window entered it: start it there, unless the window already has a pick of its own, and
		// start a new session there. Once per window, recorded in the window's storage: All Workspaces stores no pick, so a
		// view opened later would start it again
		const startScope = this.agentsModeService.startScope;
		if (this.agentsModeService.isActive && startScope
			&& !this.storageService.getBoolean(SessionsWindowScopeController.AGENTS_MODE_START_SCOPE_PICKED_STORAGE_KEY, StorageScope.WORKSPACE, false)) {
			this.storageService.store(SessionsWindowScopeController.AGENTS_MODE_START_SCOPE_PICKED_STORAGE_KEY, true, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			if (!filters.hasInboxScope) {
				filters.pickInboxWorkspace(this.getAgentsModeStartWorkspace());
			}
			this.openAgentsModeStartSession(startScope, filters).catch(onUnexpectedError);
		}
		this.scopeBarFiltersListener.value = filters.onDidChange(() => this.scopeBarPickChanged.trigger(undefined));
		this.scopeBarFilters.set(filters, undefined);
	}
}
