/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { Extensions as WorkbenchExtensions, IWorkbenchContribution, IWorkbenchContributionsRegistry } from '../../../../common/contributions.js';
import { ISessionsPartService, ISessionView } from '../../../../services/sessions/browser/sessionsPartService.js';
import { ISessionWorkspaceConfig, isSessionCreated } from '../../../../services/sessions/common/session.js';
import { WorkspaceSelectionOrigin } from '../../../../services/sessions/common/workspaceSelection.js';
import { getWorkspaceNewSessionTarget, IActiveSessionWorkspaceService, isSessionInWorkspace, isSessionWorkspaceDraft } from '../../common/activeSessionWorkspace.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsService } from '../sessionsService.js';

/** How long a new chat is given to take a workspace, such as while its view is created or a provider registers. */
const SELECTION_TIMEOUT_MS = 10_000;
const SELECTION_RETRY_MS = 100;

/**
 * Keeps a window that is switched to a workspace and what it shows together:
 *
 * - Its new chat is in the workspace, so the sessions started there work in its folders: as the window is switched to
 *   the workspace, the new chat takes it, and a new chat shown later starts in it unless the user chose its folder
 *   themselves.
 * - A session it is taken to that is not of the workspace, such as by going back or from a link, switches the window to
 *   where that session is listed: its own workspace, or Home, which lists the sessions of no workspace. So does a
 *   session it shows as the rail is turned on.
 * - A new chat at Home is in no workspace of the rail, whose sessions Home leaves out: one of the workspace the window
 *   leaves for Home takes that workspace's default folder alone, and so does one that starts in such a workspace by
 *   default, such as in the one used last.
 * - While a workspace is being added, the new chat stays as it is. A session the window is taken to ends adding it, which
 *   only a new chat offers.
 */
export class ActiveWorkspaceSessionController extends Disposable {

	private readonly selection = this._register(new MutableDisposable());
	/**
	 * The workspace the window is in with what it shows, a session or new chat of that workspace: at first the one the
	 * window opens in, so a new chat that is restored with the window keeps what it had. A new chat shown in a workspace
	 * the window is not yet in takes that workspace as the user's choice; one shown later takes it by default only.
	 */
	private settledWorkspace: URI | undefined;
	/**
	 * The workspace selection of each new chat as it took or kept its workspace (see `ISessionView.getWorkspaceSelectionId`):
	 * nothing is selected again until the chat's selection changes, also where its session does not tell its workspace.
	 */
	private readonly settledSelections = new WeakMap<ISessionView, number>();
	/** The session the window showed when it was last looked at, and whether that was sent; `null` before the first look. */
	private shownSession: string | undefined | null = null;
	/** Whether the window had restored what it shows when it was last looked at. */
	private restored = false;
	/** Whether the window offered switching between workspaces when it was last looked at. */
	private railEnabled: boolean;

	/**
	 * @param whenStartupProvidersRegistered Settles once the session providers that register during startup have. A
	 * workspace's provider is only asked for then, so that a provider that registers early does not take a folder of
	 * another's.
	 */
	constructor(
		private readonly whenStartupProvidersRegistered: Promise<unknown>,
		@IActiveSessionWorkspaceService activeSessionWorkspaceService: IActiveSessionWorkspaceService,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@ISessionsPartService private readonly sessionsPartService: ISessionsPartService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) {
		super();
		const extUri = this.uriIdentityService.extUri;
		this.settledWorkspace = activeSessionWorkspaceService.activeWorkspace.get()?.uri;
		this.railEnabled = activeSessionWorkspaceService.enabled.get();
		this._register(autorun(reader => {
			const workspace = activeSessionWorkspaceService.activeWorkspace.read(reader);
			const session = this.sessionsService.gridHost.session.read(reader);
			this.selection.clear();
			// A workspace that is being added has no folder for a new chat to take yet. The new chat stays as it is, and the
			// window in the workspace it was in, until the first folder the user chooses creates the workspace, which the
			// window is then switched to, or the user leaves it.
			if (isSessionWorkspaceDraft(workspace)) {
				return;
			}
			if (!workspace) {
				const left = this.settledWorkspace;
				this.settledWorkspace = undefined;
				// Home lists no session of a workspace the window can be switched to, so its new chat starts in none of them: one
				// that is in such a workspace takes that workspace's default folder alone, as the user would pick it. A new chat
				// of the workspace the window leaves for Home does so in any case. Any other does so by default only, such as
				// one that starts in the workspace used last: a workspace the user chose for it at Home stays, and its session
				// takes the window to that workspace. Not while the rail is off, which leaves the new chat as it is.
				const sessionWorkspace = activeSessionWorkspaceService.enabled.read(reader) && !isSessionCreated(session, reader) ? session?.workspace.read(reader) : undefined;
				const sessionWorkspaceFile = sessionWorkspace?.workspaceConfig?.uri;
				const folderUri = sessionWorkspaceFile && activeSessionWorkspaceService.getWorkspace(sessionWorkspaceFile, reader) ? sessionWorkspace.folders[0]?.root : undefined;
				if (folderUri) {
					const isDefault = !extUri.isEqual(sessionWorkspaceFile, left);
					this.start(token => this.select({ folderUri }, undefined, isDefault, WorkspaceSelectionOrigin.WindowContext, token));
				}
				return;
			}
			// A workspace whose file moved, such as by a rename, is the workspace the window is in
			if (workspace.previousUris?.some(previous => extUri.isEqual(previous, this.settledWorkspace))) {
				this.settledWorkspace = workspace.uri;
			}
			// A session or new chat of the workspace has nothing to take: the window is in the workspace with it
			if (isSessionInWorkspace(session, workspace, extUri, reader)) {
				this.settledWorkspace = workspace.uri;
				return;
			}
			// A session that was sent stays as it is
			if (isSessionCreated(session, reader)) {
				return;
			}
			// Switching to the workspace selects it as the user would. A new chat shown later starts in it by default only,
			// which keeps a folder the user chose for that chat.
			const switched = !extUri.isEqual(this.settledWorkspace, workspace.uri);
			const target = getWorkspaceNewSessionTarget(workspace);
			if (target) {
				this.start(token => this.select(target, workspace.uri, !switched, switched ? WorkspaceSelectionOrigin.User : WorkspaceSelectionOrigin.WindowContext, token));
			}
		}));

		// Reads the workspace the window is switched to without following it: switching the window does not take it back
		// to the session it still shows, which the switch replaces with a new chat. Turning the rail on does, as that
		// returns the window to the workspace it was in, which the session it shows by now need not be of.
		this._register(autorun(reader => {
			const session = this.sessionsService.gridHost.session.read(reader);
			const restored = this.sessionsService.initialRestoreComplete.read(reader);
			const railEnabled = activeSessionWorkspaceService.enabled.read(reader);
			const created = isSessionCreated(session, reader);
			const sessionWorkspace = created ? session?.workspace.read(reader) : undefined;
			// Where a session is listed is known with its workspace, which a session that is still loading has yet to tell
			if (created && !sessionWorkspace && !session?.isQuickChat?.read(reader)) {
				return;
			}
			const shown = session ? `${session.sessionId}:${created}` : undefined;
			const changed = shown !== this.shownSession || (railEnabled && !this.railEnabled);
			const wasRestored = this.restored;
			this.shownSession = shown;
			this.restored = restored;
			this.railEnabled = railEnabled;
			// The window restores what it showed where it was, which is not a session the user is taken to
			if (!changed || !created || !wasRestored) {
				return;
			}
			// Where the session is listed: in the workspace it was created in, which Home leaves out, else at Home
			const workspace = activeSessionWorkspaceService.activeWorkspace.read(undefined);
			const sessionWorkspaceFile = sessionWorkspace?.workspaceConfig?.uri;
			if (railEnabled && (workspace ? !isSessionInWorkspace(session, workspace, extUri) : !!sessionWorkspaceFile)) {
				activeSessionWorkspaceService.setActiveWorkspace(sessionWorkspaceFile);
			} else if (activeSessionWorkspaceService.isAddingWorkspace.read(undefined)) {
				// Only a new chat offers the folders of a workspace that is being added
				activeSessionWorkspaceService.stopAddingWorkspace();
			}
		}));
	}

	/** Runs `selection` for the new chat the window shows, until the window shows something else or is switched. */
	private start(selection: (token: CancellationToken) => Promise<void>): void {
		const source = new CancellationTokenSource();
		this.selection.value = toDisposable(() => source.dispose(true));
		selection(source.token).catch(error => {
			if (!isCancellationError(error)) {
				onUnexpectedError(error);
			}
		});
	}

	/**
	 * Selects `target` in the new chat of the main window, a workspace or a folder alone, waiting for the chat's view and
	 * the target's provider. The window is then in the workspace `settled`, or at Home without one.
	 */
	private async select(target: { readonly folderUri: URI; readonly workspaceConfig?: ISessionWorkspaceConfig }, settled: URI | undefined, isDefault: boolean, selectionOrigin: WorkspaceSelectionOrigin, token: CancellationToken): Promise<void> {
		await raceCancellationError(this.whenStartupProvidersRegistered, token);
		const deadline = Date.now() + SELECTION_TIMEOUT_MS;
		while (!token.isCancellationRequested && Date.now() < deadline) {
			const session = this.sessionsService.gridHost.session.get();
			if (isSessionCreated(session)) {
				return;
			}
			const view = this.sessionsPartService.getSessionView(session?.sessionId);
			const selectionId = view?.getWorkspaceSelectionId();
			if (view && isDefault && selectionId !== undefined && this.settledSelections.get(view) === selectionId) {
				return;
			}
			const resolved = this.sessionsManagementService.resolveWorkspace(target.folderUri);
			const result = resolved && view?.selectWorkspace(target.folderUri, {
				providerId: resolved.providerId,
				selectionOrigin,
				isDefault,
				...(target.workspaceConfig ? { workspaceConfig: target.workspaceConfig } : undefined),
			});
			if (view && (result === 'applied' || result === 'preserved')) {
				this.settledWorkspace = settled;
				const settledSelection = view.getWorkspaceSelectionId();
				if (settledSelection !== undefined) {
					this.settledSelections.set(view, settledSelection);
				}
				return;
			}
			await timeout(SELECTION_RETRY_MS, token);
		}
	}
}

/** Runs the {@link ActiveWorkspaceSessionController} of the window. */
export class ActiveWorkspaceNewSessionContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.activeWorkspaceNewSession';

	constructor(@IInstantiationService instantiationService: IInstantiationService) {
		super();
		// Session providers register in contributions that are created after the window is restored
		this._register(instantiationService.createInstance(ActiveWorkspaceSessionController, Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).whenRestored));
	}
}
