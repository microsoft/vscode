/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, ISettableObservable, observableSignal, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { observableConfigValue, observableContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { WORKSPACE_SUFFIX, WorkbenchMode, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { getAgentsModeWindowWorkspaceFile, IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchWorkspaceContextService } from '../../../../services/workspaces/common/workbenchWorkspaceContextService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { SESSIONS_LIST_INBOX_WORKSPACES_FILTER_SETTING } from '../../common/sessionConfig.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../services/sessions/common/sessionWorkspaces.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { ISessionsService } from '../sessionsService.js';
import { IInboxWorkspaceFilter, SessionsListFilters } from './sessionsListFilters.js';

/**
 * Decides which windows show the Inbox workspace bar, and scopes a window with folders of its own in Agents mode to its own
 * folder: it fixes the pick there, or on All Workspaces as the user switches to it, so the user cannot change it otherwise. A
 * window has one Sessions view, which creates this. On
 * dispose, or once the pick no longer scopes the window, it scopes the window back, unless something else changed the scope
 * since.
 */
export class SessionsWindowScopeController extends Disposable {

	private static readonly AGENTS_MODE_SHOW_ALL_WORKSPACES_STORAGE_KEY = 'sessions.agentsModeShowAllWorkspaces';

	/**
	 * Whether this window is one that offers the workspace bar: the Agents window and empty editor windows. Folder and
	 * multi-root editor windows keep their own folders as their scope, so they show no bar, except in Agents mode. The bar
	 * shows only in Inbox, and only while Inbox's own setting for it is on ({@link inboxBarEnabled}).
	 */
	readonly isScopeBarWindow: IObservable<boolean>;

	/** Whether Inbox's own setting enables its bar in this window. */
	readonly inboxBarEnabled: IObservable<boolean>;

	/**
	 * Whether the workspace pick scopes the window and the view's lists in every grouping, and is fixed on the window's own
	 * folder: while a window with folders of its own is in Agents mode, with AI features available. The user cannot change
	 * the pick: the Inbox bar, where it shows, shows it read-only, and Reset Filters keeps it.
	 */
	readonly scopePickFixed: IObservable<boolean>;

	/**
	 * The window's own workspace, its `.code-workspace` file or its folder, while the pick {@link scopePickFixed scopes the
	 * window}, which the bar offers also before it has sessions; empty otherwise.
	 */
	readonly windowWorkspaces: IObservable<readonly IInboxWorkspaceFilter[]>;

	/** Whether the window offers to switch its fixed pick between its own workspace and All Workspaces: while the pick is {@link scopePickFixed fixed}. */
	readonly offersWorkspaceToggle: IObservable<boolean>;

	/** Whether the {@link offersWorkspaceToggle workspace toggle} shows All Workspaces, rather than the window's own workspace; remembered per window. */
	readonly showAllWorkspaces: IObservable<boolean>;
	private readonly _showAllWorkspaces: ISettableObservable<boolean>;

	private readonly scopeBarFilters = observableValue<SessionsListFilters | undefined>(this, undefined);
	private readonly scopeBarPickChanged = observableSignal(this);
	private readonly scopeBarFiltersListener = this._register(new MutableDisposable());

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
			return agentsModeService.isActive && agentsModeService.windowFolders.length > 0;
		});
		this.scopePickFixed = derived(this, reader => inFolderAgentsMode.read(reader) && aiAvailable.read(reader));
		this._showAllWorkspaces = observableValue<boolean>(this, this.storageService.getBoolean(SessionsWindowScopeController.AGENTS_MODE_SHOW_ALL_WORKSPACES_STORAGE_KEY, StorageScope.WORKSPACE, false));
		this.showAllWorkspaces = this._showAllWorkspaces;
		this.offersWorkspaceToggle = this.scopePickFixed;
		this.windowWorkspaces = derived(this, reader => {
			if (!this.scopePickFixed.read(reader)) {
				return [];
			}
			const workspace = this.getWindowWorkspace(reader);
			return workspace ? [workspace] : [];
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
				const showAll = this._showAllWorkspaces.read(reader);
				filters.pickInboxWorkspace(showAll ? undefined : this.getWindowWorkspace(reader));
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
			if (!filters || !this.scopePickFixed.read(reader)) {
				reset();
				return;
			}
			this.scopeBarPickChanged.read(reader);
			// Each mode has its own scope, so the pick applies again to the mode the window switched to
			windowChanged.read(reader);
			const workspace = filters.inboxScope.workspace;
			// The window's own workspace file scopes the window to that file, as the scope of a workspace window is; another
			// workspace file, to its default folder
			lastScope = workspace && workspace !== 'none'
				? workspace.workspaceRow ? this.getWorkspaceScope(URI.parse(workspace.resource), reader) : URI.parse(workspace.resource)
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

	/**
	 * The window's own workspace as the pick shows it: its `.code-workspace` file, which has only the sessions recorded in
	 * it, or its folder, which has none of a workspace file.
	 */
	private getWindowWorkspace(reader: IReader): IInboxWorkspaceFilter | undefined {
		const workspaceFile = getAgentsModeWindowWorkspaceFile(this.agentsModeService);
		if (workspaceFile) {
			const fileName = basename(workspaceFile);
			const name = this.readWorkspace(workspaceFile, reader)?.name ?? (fileName.endsWith(WORKSPACE_SUFFIX) ? fileName.slice(0, -WORKSPACE_SUFFIX.length) : fileName);
			return SessionsListFilters.toLocalInboxWorkspaceFile(workspaceFile, name);
		}
		const folder = this.agentsModeService.windowFolders.at(0);
		return folder && SessionsListFilters.toLocalInboxWorkspace(folder);
	}

	/** The scope of a picked `.code-workspace` file: the window's own file, else its default folder as the workspaces service knows it. */
	private getWorkspaceScope(workspaceFile: URI, reader: IReader): URI | undefined {
		return this.uriIdentityService.extUri.isEqual(workspaceFile, getAgentsModeWindowWorkspaceFile(this.agentsModeService))
			? workspaceFile
			: this.readWorkspace(workspaceFile, reader)?.folders.at(0);
	}

	/** The workspace of a `.code-workspace` file as the workspaces service knows it. */
	private readWorkspace(workspaceFile: URI, reader: IReader | undefined): IRecentSessionWorkspace | undefined {
		this.sessionWorkspacesService.workspaces.read(reader);
		return this.sessionWorkspacesService.getWorkspace(workspaceFile);
	}

	/**
	 * Switches the {@link offersWorkspaceToggle workspace toggle} between All Workspaces and the window's own workspace. Going
	 * back to the window's own workspace while it shows `shownSession` of another workspace starts a new session in the
	 * window's folder instead, so that the window shows its own folder again.
	 */
	setShowAllWorkspaces(showAll: boolean, shownSession?: ISession): void {
		this.storageService.store(SessionsWindowScopeController.AGENTS_MODE_SHOW_ALL_WORKSPACES_STORAGE_KEY, showAll, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		// Picks the window's folder again at once, which the shown session is then matched against
		this._showAllWorkspaces.set(showAll, undefined);
		const filters = this.scopeBarFilters.get();
		const folderUri = this.agentsModeService.windowFolders.at(0);
		if (!showAll && shownSession && filters && folderUri && this.scopePickFixed.get() && !filters.matchesInboxScope(shownSession, undefined, this.sessionWorkspacesService)) {
			this.sessionsService.openNewSession({ folderUri, cancelRestore: true }).catch(onUnexpectedError);
		}
	}

	/** Sets the filters of the view's bar, whose workspace pick scopes the window while {@link scopePickFixed}. */
	setScopeBarFilters(filters: SessionsListFilters): void {
		this.scopeBarFiltersListener.value = filters.onDidChange(() => this.scopeBarPickChanged.trigger(undefined));
		this.scopeBarFilters.set(filters, undefined);
	}
}
